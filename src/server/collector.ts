import type { SnapshotChanges } from "../shared/api";
import {
  type AccountPreview,
  type AddLoginBody,
  type AutoCollect,
  type AutoCollectBody,
  COLLECT_INTERVALS,
  COLLECT_JITTERS,
  type CollectProgress,
  type CollectRun,
  type CollectVia,
  type CollectorLogin,
  type CollectorOverview,
  type TrialKind,
  type TrialResult,
  type TrialState,
  type XCookies,
} from "../shared/collector";
import { type Snapshot, snapshotSchema } from "../shared/snapshot";
import { TZDate } from "@date-fns/tz";
import type { DB } from "./db";
import { getProfile, profileByHandle, saveProfiles } from "./profiles";
import { getSettings } from "./settings";
import type { AccountSummary } from "../shared/api";
import { accountExists, addAccount, deleteEmptyAccount, ImportRejected, importSnapshot, listAccounts, previewSnapshot } from "./store";
import {
  type CollectResult,
  type UserByHandleResult,
  type WorkerClient,
  type WorkerLogin,
  WorkerRejected,
  WorkerUnreachable,
} from "./worker/worker";

// 自动采集：设置、试跑、确认、定时采集。设计见 docs/architecture.md「以后的数据源」。
// 比对和写入都交给 store（previewSnapshot / importSnapshot），这里不另算变化。

export const DEFAULT_VIA: CollectVia = "alt";
export const DEFAULT_INTERVAL: AutoCollect["intervalHours"] = 6;
export const DEFAULT_JITTER: AutoCollect["jitterPercent"] = 15;

/**
 * 列表看起来是否完整。资料里的人数（reported）通常比拉到的多几个：被封、停用、状态异常（刚解封、受限等）的号计数里还算着，列表里不返回
 * （实测公开账号差 1～7 个），所以不能要求两者相等。缺口本身不说明问题，缺口突然变大才说明列表被截断了：
 * - 有上一次写入的采集时，这次的缺口和上次的相差不超过容差；
 * - 没有时（第一次试跑），缺口本身不超过容差。
 * 容差：3 人，或资料人数的 0.5%，取大的（资料人数有缓存、会滞后）。
 */
export function looksComplete(fetched: number, reported: number, previousGap: number | null): boolean {
  const gap = reported - fetched;
  return Math.abs(gap - (previousGap ?? 0)) <= Math.max(3, Math.ceil(reported * 0.005));
}

/** 给 HTTP 层的错误：状态码 + 给用户看的中文。 */
export class CollectorError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 502 | 503,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "CollectorError";
  }
}

type Phase = "off" | "trial" | "on";
interface SettingRow {
  via: CollectVia;
  interval_hours: number;
  jitter_percent: number;
  align_to_day: 0 | 1;
  phase: Phase;
  next_run_at: string | null;
}
interface RunRow {
  run_id: number;
  account_id: string;
  purpose: "trial" | "scheduled";
  via: CollectVia;
  started_at: string;
  finished_at: string | null;
  outcome: "ok" | "failed" | "skipped" | null;
  message: string | null;
  result: string | null;
  snapshot: string | null;
  snapshot_id: number | null;
}

const toLogin = (l: WorkerLogin): CollectorLogin => ({
  userId: l.userId,
  username: l.username,
  displayName: l.displayName,
  role: l.pool === "self" ? { kind: "self", accountId: l.userId } : { kind: "alt" },
  proxy: l.proxy,
  status: l.status,
  limitedUntil: l.limitedUntil,
  lastUsedAt: l.lastUsedAt,
  addedAt: l.addedAt,
});

const asInterval = (h: number): AutoCollect["intervalHours"] =>
  (COLLECT_INTERVALS as readonly number[]).includes(h) ? (h as AutoCollect["intervalHours"]) : DEFAULT_INTERVAL;

const asJitter = (p: number): AutoCollect["jitterPercent"] =>
  (COLLECT_JITTERS as readonly number[]).includes(p) ? (p as AutoCollect["jitterPercent"]) : DEFAULT_JITTER;

const addHours = (iso: string, h: number) => new Date(Date.parse(iso) + h * 3600_000).toISOString();

/** 下次采集时间：from + 间隔 ×（1 ± 浮动百分比）。random 返回 [0, 1)。 */
export const nextRunAt = (from: string, hours: number, jitterPercent: number, random: () => number) =>
  addHours(from, hours * (1 + (jitterPercent / 100) * (2 * random() - 1)));

/**
 * 对齐到整点的下次采集时间：时区 zone 里 0 点起每隔 hours 小时的整点（间隔都能整除 24），取 from 过了半个间隔之后的第一个，
 * 再往后浮动 0～浮动百分比个间隔（只往后，不提前，免得落到前一天）。整点按墙上时间算，夏令时那天由 TZDate 处理。
 * 这样每天的第一次采集总在 0 点刚过，跨 0 点的那个区间基本就是前一天的。见 docs/architecture.md「时区」。
 */
export function alignedRunAt(from: string, hours: number, jitterPercent: number, random: () => number, zone: string): string {
  const earliest = Date.parse(from) + (hours * 3600_000) / 2;
  const day = new TZDate(earliest, zone);
  let slot = new TZDate(day.getFullYear(), day.getMonth(), day.getDate(), 0, zone);
  for (let k = 1; slot.getTime() < earliest; k++) slot = new TZDate(day.getFullYear(), day.getMonth(), day.getDate(), k * hours, zone);
  return new Date(slot.getTime() + hours * 3600_000 * (jitterPercent / 100) * random()).toISOString();
}

/** worker 的错误换成给 HTTP 层的错误。 */
function fromWorker(e: unknown): never {
  if (e instanceof WorkerUnreachable) throw new CollectorError(503, "worker-unreachable", e.message);
  if (e instanceof WorkerRejected) throw new CollectorError(e.status >= 500 ? 502 : 400, "worker-rejected", e.message);
  throw e;
}

/** worker 拉到的结果 → 快照。列表格式不对（重复 ID 等）时抛错，这次采集记为失败。 */
function toSnapshot(r: CollectResult): Snapshot {
  const parsed = snapshotSchema.safeParse({
    account: { id: r.account.id, username: r.account.username, displayName: r.account.displayName },
    takenAt: r.takenAt,
    followers: r.followers,
    following: r.following,
  });
  if (!parsed.success) throw new Error(`采集服务返回的列表不对：${parsed.error.issues.map((i) => i.message).join("；")}`);
  return parsed.data;
}

/** previous：上一次写入的采集的比对结果，缺口和它比；没有为空。 */
function trialResult(changes: SnapshotChanges, r: CollectResult, previous: TrialResult | null): TrialResult {
  const kind = (k: "follower" | "following", reported: number): TrialKind => {
    const c = changes[k];
    const before = previous?.[k];
    const previousGap = before ? before.reported - before.fetched : null;
    return {
      fetched: c.total,
      reported,
      previousGap,
      complete: looksComplete(c.total, reported, previousGap),
      followed: c.followed.length,
      unfollowed: c.unfollowed.length,
      refollowed: c.refollowed.length,
    };
  };
  return {
    takenAt: changes.takenAt,
    previousTakenAt: changes.previousTakenAt,
    follower: kind("follower", r.account.followersCount),
    following: kind("following", r.account.friendsCount),
  };
}

const isComplete = (t: TrialResult) => t.follower.complete && t.following.complete;

export interface CollectorOptions {
  now?: () => Date;
  /** 下次采集时间的随机浮动用，返回 [0, 1)；默认 Math.random。 */
  random?: () => number;
}

export function createCollector(db: DB, worker: WorkerClient, options: CollectorOptions = {}) {
  const now = () => (options.now ?? (() => new Date()))().toISOString();
  const random = options.random ?? Math.random;
  const nextRun = (from: string, s: Pick<SettingRow, "interval_hours" | "jitter_percent" | "align_to_day">) =>
    s.align_to_day
      ? alignedRunAt(from, s.interval_hours, s.jitter_percent, random, getSettings(db).timeZone)
      : nextRunAt(from, s.interval_hours, s.jitter_percent, random);
  const pending = new Set<Promise<void>>();
  /** 进行中的采集的最新进度（runId → 进度）。只在内存里：进度是给人看的，不入库。 */
  const progress = new Map<number, CollectProgress>();
  /**
   * 走小号池的采集排队，一次一个：池里的号翻页时被 twscrape 锁着，同时采两个账号，后一个只能干等，
   * 等久了会被误报成限流（worker 也会拒绝第二个）。queued 是还在排队、没交给 worker 的 runId。
   */
  let altTail: Promise<void> = Promise.resolve();
  const queued = new Set<number>();
  const inAltQueue = async <T>(runId: number, fn: () => Promise<T>): Promise<T> => {
    const before = altTail;
    let done!: () => void;
    altTail = new Promise<void>((r) => (done = r));
    queued.add(runId);
    try {
      await before;
      queued.delete(runId);
      return await fn();
    } finally {
      queued.delete(runId);
      done();
    }
  };

  const getSetting = (accountId: string): SettingRow =>
    (db.prepare("SELECT via, interval_hours, jitter_percent, align_to_day, phase, next_run_at FROM auto_collect WHERE account_id = ?").get(accountId) as SettingRow | undefined) ?? {
      via: DEFAULT_VIA,
      interval_hours: DEFAULT_INTERVAL,
      jitter_percent: DEFAULT_JITTER,
      align_to_day: 0,
      phase: "off",
      next_run_at: null,
    };

  const putSetting = (accountId: string, s: SettingRow) =>
    db
      .prepare(
        `INSERT INTO auto_collect (account_id, via, interval_hours, jitter_percent, align_to_day, phase, next_run_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (account_id) DO UPDATE SET via = excluded.via, interval_hours = excluded.interval_hours, jitter_percent = excluded.jitter_percent,
           align_to_day = excluded.align_to_day, phase = excluded.phase, next_run_at = excluded.next_run_at`,
      )
      .run(accountId, s.via, s.interval_hours, s.jitter_percent, s.align_to_day, s.phase, s.next_run_at);

  const latestRun = (accountId: string, where = "1"): RunRow | undefined =>
    db.prepare(`SELECT * FROM collect_runs WHERE account_id = ? AND ${where} ORDER BY run_id DESC LIMIT 1`).get(accountId) as RunRow | undefined;

  const running = (accountId: string) => latestRun(accountId, "finished_at IS NULL") !== undefined;

  /** 上一次写入了快照的采集的比对结果（缺口和它比）。 */
  const lastWrittenResult = (accountId: string): TrialResult | null => {
    const run = latestRun(accountId, "snapshot_id IS NOT NULL AND result IS NOT NULL");
    return run ? (JSON.parse(run.result!) as TrialResult) : null;
  };

  /** 作废还没确认的试跑快照：整份列表不留在库里。 */
  const dropTrialSnapshots = (accountId: string) =>
    db.prepare("UPDATE collect_runs SET snapshot = NULL WHERE account_id = ? AND snapshot IS NOT NULL").run(accountId);

  const finish = (runId: number, fields: { outcome: "ok" | "failed" | "skipped"; message?: string; result?: TrialResult; snapshot?: Snapshot; snapshotId?: number }) =>
    db
      .prepare("UPDATE collect_runs SET finished_at = ?, outcome = ?, message = ?, result = ?, snapshot = ?, snapshot_id = ? WHERE run_id = ?")
      .run(
        now(),
        fields.outcome,
        fields.message ?? null,
        fields.result ? JSON.stringify(fields.result) : null,
        fields.snapshot ? JSON.stringify(fields.snapshot) : null,
        fields.snapshotId ?? null,
        runId,
      );

  /**
   * 向 worker 要一次列表（后台进行）。试跑只比对不写入；定时采集人数对得上才写入。
   * 走小号池时对方锁推了（worker 报 code=protected）：这次记为跳过，不算失败，排期照旧。
   */
  function startRun(accountId: string, purpose: RunRow["purpose"], via: CollectVia) {
    const runId = Number(
      db.prepare("INSERT INTO collect_runs (account_id, purpose, via, started_at) VALUES (?, ?, ?, ?)").run(accountId, purpose, via, now()).lastInsertRowid,
    );
    const collect = () => worker.collect(accountId, via, (p) => progress.set(runId, p));
    const job = (async () => {
      try {
        const fetched = await (via === "alt" ? inAltQueue(runId, collect) : collect());
        if (fetched.account.id !== accountId) throw new Error(`采集服务拉到的是 ${fetched.account.id} 的列表，不是 ${accountId}`);
        // 资料不参与比对：拉到就存，即使这次的列表因为人数对不上不写入。
        saveProfiles(db, fetched.profiles, fetched.takenAt);
        const snapshot = toSnapshot(fetched);
        const result = trialResult(previewSnapshot(db, snapshot, "graphql"), fetched, lastWrittenResult(accountId));
        if (purpose === "trial") {
          // 试跑期间被关掉或重新试跑了：结果照记，但不保留快照。
          const keep = getSetting(accountId).phase === "trial";
          finish(runId, { outcome: "ok", result, ...(keep ? { snapshot } : {}) });
          return;
        }
        if (!isComplete(result)) {
          finish(runId, { outcome: "failed", result, message: "这次拉到的人数和资料里的人数差得比上次多，列表可能不全，这次没有写入" });
          return;
        }
        const changes = importSnapshot(db, snapshot, "graphql");
        finish(runId, { outcome: "ok", result, snapshotId: changes.snapshotId });
      } catch (e) {
        if (e instanceof WorkerRejected && e.code === "protected") {
          finish(runId, { outcome: "skipped", message: `${e.message}要采集它，改成用它自己的 cookie。` });
          return;
        }
        const message =
          e instanceof ImportRejected ? e.message : e instanceof WorkerUnreachable || e instanceof WorkerRejected ? e.message : `采集失败：${e instanceof Error ? e.message : String(e)}`;
        finish(runId, { outcome: "failed", message });
      }
    })();
    pending.add(job);
    void job.finally(() => {
      pending.delete(job);
      progress.delete(runId);
    });
  }

  function trialState(accountId: string): TrialState {
    const run = latestRun(accountId, "purpose = 'trial'");
    if (!run || run.finished_at === null) return { status: "running", startedAt: run?.started_at ?? now() };
    if (run.outcome === "ok" && run.result && run.snapshot) return { status: "ready", result: JSON.parse(run.result) as TrialResult };
    return { status: "failed", at: run.finished_at, message: run.message ?? (run.outcome === "ok" ? "试跑结果已作废，请重新试跑" : "试跑失败") };
  }

  function autoCollect(accountId: string): AutoCollect {
    const s = getSetting(accountId);
    // 上次采集：定时采集，或者已确认写入的试跑。
    const last = latestRun(accountId, "finished_at IS NOT NULL AND (purpose = 'scheduled' OR snapshot_id IS NOT NULL)");
    return {
      accountId,
      via: s.via,
      intervalHours: asInterval(s.interval_hours),
      jitterPercent: asJitter(s.jitter_percent),
      alignToDay: s.align_to_day === 1,
      phase:
        s.phase === "trial"
          ? { kind: "trial", trial: trialState(accountId) }
          : s.phase === "on"
            ? { kind: "on", nextRunAt: s.next_run_at ?? now() }
            : { kind: "off" },
      lastRun: last ? { at: last.finished_at!, status: last.outcome ?? "failed", message: last.message } : null,
    };
  }

  function requireAccount(accountId: string) {
    if (!accountExists(db, accountId)) throw new CollectorError(404, "not-found", `没有这个账号：${accountId}`);
  }

  /** 打开自动采集、或者换池之前：这个池现在能不能用来采这个账号。 */
  async function requireSource(accountId: string, via: CollectVia) {
    let logins: WorkerLogin[] = [];
    try {
      logins = await worker.listLogins();
    } catch (e) {
      fromWorker(e);
    }
    if (via === "self") {
      const login = logins.find((l) => l.pool === "self" && l.userId === accountId);
      if (!login) throw new CollectorError(409, "no-login", "还没有添加这个账号自己的采集账号");
      if (login.status === "invalid") throw new CollectorError(409, "login-invalid", "这个账号的采集 cookie 失效了，先更新");
    } else {
      const alts = logins.filter((l) => l.pool === "alt");
      if (alts.length === 0) throw new CollectorError(409, "no-alt", "还没有小号，先添加一个");
      if (alts.every((l) => l.status === "invalid")) throw new CollectorError(409, "alt-invalid", "小号的 cookie 都失效了，先更新");
    }
  }

  return {
    /** 服务启动时调用：上次没跑完的采集记为中断。 */
    recoverInterrupted() {
      db.prepare("UPDATE collect_runs SET finished_at = ?, outcome = 'failed', message = ? WHERE finished_at IS NULL").run(
        now(),
        "服务重启，这次采集中断了",
      );
    },

    async overview(): Promise<CollectorOverview> {
      let worker_: CollectorOverview["worker"];
      let logins: CollectorLogin[] = [];
      try {
        const [health, list] = await Promise.all([worker.health(), worker.listLogins()]);
        worker_ = { status: "ok", twscrapeVersion: health.twscrapeVersion };
        logins = list.map(toLogin);
      } catch (e) {
        if (!(e instanceof WorkerUnreachable || e instanceof WorkerRejected)) throw e;
        worker_ = { status: "unreachable", message: e.message };
      }
      return { worker: worker_, logins, autoCollect: listAccounts(db).map((a) => autoCollect(a.id)) };
    },

    /**
     * 按 handle 找一个人，给用户确认是不是要追踪的号。先看本地的资料；本地没有、或者 fromX 时才用小号查 X，
     * 查到的存进资料（顺带刷新这个人在别处显示的名字、头像），确认时就用它。
     */
    async previewAccount(username: string, fromX = false): Promise<AccountPreview> {
      const local = fromX ? undefined : profileByHandle(db, username);
      if (local) return { profile: local, source: "local", followersCount: null, friendsCount: null, tracked: accountExists(db, local.userId) };
      let found: UserByHandleResult;
      try {
        found = await worker.userByHandle(username);
      } catch (e) {
        if (e instanceof WorkerRejected && e.status === 404) throw new CollectorError(404, "no-such-user", e.message);
        return fromWorker(e);
      }
      saveProfiles(db, [found.profile], now());
      return {
        profile: getProfile(db, found.profile.id)!,
        source: "x",
        followersCount: found.followersCount,
        friendsCount: found.friendsCount,
        tracked: accountExists(db, found.profile.id),
      };
    },

    /** 确认追踪：用本地存着的资料记下账号（还没有快照），不再请求 X。之后打开自动采集，第一次采集作为基线。 */
    addAccount(userId: string): AccountSummary {
      const profile = getProfile(db, userId);
      if (!profile?.username || profile.status !== "ok") throw new CollectorError(409, "not-looked-up", "先查一下这个账号");
      if (accountExists(db, userId)) throw new CollectorError(409, "exists", `@${profile.username} 已经在追踪了`);
      addAccount(db, { id: userId, username: profile.username, displayName: profile.displayName ?? "" });
      return listAccounts(db).find((a) => a.id === userId)!;
    },

    /** 不再追踪一个还没有快照的账号（加错了 handle 时用）。已经有快照的账号不能在这里删，免得误删数据。 */
    deleteAccount(accountId: string): void {
      requireAccount(accountId);
      if (listAccounts(db).find((a) => a.id === accountId)!.snapshots > 0)
        throw new CollectorError(409, "has-snapshots", "这个账号已经有快照了，不能在这里删");
      if (running(accountId)) throw new CollectorError(409, "busy", "这个账号正在采集，等它结束再删");
      db.transaction(() => {
        db.prepare("DELETE FROM collect_runs WHERE account_id = ?").run(accountId);
        db.prepare("DELETE FROM auto_collect WHERE account_id = ?").run(accountId);
        deleteEmptyAccount(db, accountId);
      })();
    },

    async addLogin(body: AddLoginBody): Promise<CollectorLogin> {
      if (body.kind === "self") requireAccount(body.accountId);
      try {
        const login = await worker.addLogin(
          body.kind === "self"
            ? { pool: "self", cookies: body.cookies, userId: body.accountId, proxy: body.proxy ?? null }
            : { pool: "alt", cookies: body.cookies, username: body.username, proxy: body.proxy ?? null },
        );
        return toLogin(login);
      } catch (e) {
        return fromWorker(e);
      }
    },

    async replaceCookies(userId: string, cookies: XCookies): Promise<CollectorLogin> {
      try {
        return toLogin(await worker.replaceCookies(userId, cookies));
      } catch (e) {
        return fromWorker(e);
      }
    },

    /** 换代理或清掉。worker 会先经新代理请求一次，通了才保存。 */
    async setProxy(userId: string, proxy: string | null): Promise<CollectorLogin> {
      try {
        return toLogin(await worker.setProxy(userId, proxy));
      } catch (e) {
        return fromWorker(e);
      }
    },

    /** 删除采集账号。删的是某个被追踪账号自己的登录、而它正用这个登录采集时，它的自动采集一起关掉。 */
    async deleteLogin(userId: string): Promise<void> {
      let login: WorkerLogin | undefined;
      try {
        login = (await worker.listLogins()).find((l) => l.userId === userId);
        if (!login) throw new CollectorError(404, "not-found", "采集服务里没有这个账号");
        await worker.deleteLogin(userId);
      } catch (e) {
        if (e instanceof CollectorError) throw e;
        fromWorker(e);
      }
      if (login.pool === "self" && accountExists(db, userId) && getSetting(userId).via === "self") {
        putSetting(userId, { ...getSetting(userId), phase: "off", next_run_at: null });
        dropTrialSnapshots(userId);
      }
    },

    /** 开关、用哪个池和间隔。从关到开时先试跑（只比对不写入），确认后才开始定时采集；开着时换池，下次采集起生效。 */
    async setAuto(accountId: string, body: AutoCollectBody): Promise<AutoCollect> {
      requireAccount(accountId);
      const s = getSetting(accountId);
      const schedule = { via: body.via, interval_hours: body.intervalHours, jitter_percent: body.jitterPercent, align_to_day: body.alignToDay ? 1 : 0 } as const;
      if (body.enabled && (s.phase === "off" || body.via !== s.via)) await requireSource(accountId, body.via);
      if (!body.enabled) {
        putSetting(accountId, { ...schedule, phase: "off", next_run_at: null });
        dropTrialSnapshots(accountId);
      } else if (s.phase === "off") {
        if (running(accountId)) throw new CollectorError(409, "busy", "这个账号正在采集，等它结束再打开");
        putSetting(accountId, { ...schedule, phase: "trial", next_run_at: null });
        startRun(accountId, "trial", body.via);
      } else if (s.phase === "on") {
        // 改间隔、浮动或对齐：从上次采集开始重新算，已经过了就尽快采一次。
        const last = latestRun(accountId)?.started_at ?? now();
        const next = nextRun(last, { ...s, ...schedule });
        putSetting(accountId, { ...schedule, phase: "on", next_run_at: next < now() ? now() : next });
      } else {
        putSetting(accountId, { ...s, ...schedule });
      }
      return autoCollect(accountId);
    },

    /** 重新试跑。 */
    retrial(accountId: string): AutoCollect {
      requireAccount(accountId);
      if (getSetting(accountId).phase !== "trial") throw new CollectorError(409, "not-in-trial", "自动采集没有打开，或者已经确认过了");
      if (running(accountId)) throw new CollectorError(409, "busy", "正在试跑，等它结束");
      dropTrialSnapshots(accountId);
      startRun(accountId, "trial", getSetting(accountId).via);
      return autoCollect(accountId);
    },

    /** 确认试跑结果：把试跑拉到的快照原样写入，开始定时采集。人数核对没通过也可以确认（用户看过比对结果自己判断），之后的缺口和这次比。 */
    confirmTrial(accountId: string): AutoCollect {
      requireAccount(accountId);
      const s = getSetting(accountId);
      if (s.phase !== "trial") throw new CollectorError(409, "not-in-trial", "自动采集没有打开，或者已经确认过了");
      const run = latestRun(accountId, "purpose = 'trial'");
      if (!run || run.outcome !== "ok" || !run.result || !run.snapshot) throw new CollectorError(409, "no-trial", "没有可以确认的试跑结果");
      const snapshot = JSON.parse(run.snapshot) as Snapshot;
      let snapshotId: number;
      try {
        snapshotId = importSnapshot(db, snapshot, "graphql").snapshotId;
      } catch (e) {
        if (e instanceof ImportRejected) throw new CollectorError(409, "stale-trial", "试跑之后又导入了更新的快照，请重新试跑");
        throw e;
      }
      db.prepare("UPDATE collect_runs SET snapshot = NULL, snapshot_id = ? WHERE run_id = ?").run(snapshotId, run.run_id);
      putSetting(accountId, { ...s, phase: "on", next_run_at: nextRun(snapshot.takenAt, s) });
      return autoCollect(accountId);
    },

    /** 任务中心：最近的采集，从新到旧。 */
    runs(limit: number): CollectRun[] {
      const rows = db
        .prepare(
          `SELECT r.*, a.username FROM collect_runs r JOIN accounts a ON a.account_id = r.account_id
           ORDER BY r.run_id DESC LIMIT ?`,
        )
        .all(limit) as (RunRow & { username: string })[];
      return rows.map((r) => ({
        runId: r.run_id,
        accountId: r.account_id,
        username: r.username,
        purpose: r.purpose,
        via: r.via,
        startedAt: r.started_at,
        state:
          r.finished_at === null
            ? { status: "running", queued: queued.has(r.run_id), progress: progress.get(r.run_id) ?? null }
            : {
                status: r.outcome ?? "failed",
                finishedAt: r.finished_at,
                message: r.message,
                result: r.result ? (JSON.parse(r.result) as TrialResult) : null,
                written: r.snapshot_id !== null,
                awaitingConfirm: r.snapshot !== null,
              },
      }));
    },

    /** 定时器每次调用：到点的账号各采集一次（同一个账号同时只有一次）。 */
    tick() {
      const due = db
        .prepare("SELECT * FROM auto_collect WHERE phase = 'on' AND (next_run_at IS NULL OR next_run_at <= ?)")
        .all(now()) as (SettingRow & { account_id: string })[];
      for (const d of due) {
        if (running(d.account_id)) continue;
        db.prepare("UPDATE auto_collect SET next_run_at = ? WHERE account_id = ?").run(nextRun(now(), d), d.account_id);
        startRun(d.account_id, "scheduled", d.via);
      }
    },

    /** 等后台的采集都结束（测试和退出时用）。 */
    async settled() {
      while (pending.size > 0) await Promise.all([...pending]);
    },
  };
}

export type Collector = ReturnType<typeof createCollector>;
