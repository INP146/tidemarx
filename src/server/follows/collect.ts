import type { SnapshotChanges } from "../../shared/api";
import { type AutoCollect, type AutoCollectBody, COLLECT_INTERVALS, COLLECT_JITTERS, type CollectProgress, type CollectVia, type FollowRun, type FollowSchedule, type TrialKind, type TrialResult, type TrialState } from "../../shared/collector";
import { type Snapshot, snapshotSchema } from "../../shared/snapshot";
import { type Collecting, CollectorError, DEFAULT_VIA, type KindCollector, type RunRow } from "../collecting";
import type { DB } from "../db";
import { currentHandle } from "../handles";
import { PRIORITY } from "../poolQueue";
import { saveProfiles } from "../profiles";
import { alignedRunAt, nextRunAt } from "../schedule";
import { getSettings } from "../settings";
import { type CollectResult, type WorkerClient, WorkerRejected, WorkerUnreachable } from "../worker/worker";
import { hasSnapshots, ImportRejected, importSnapshot, previewSnapshot } from "./store";

// 关注这一类的自动采集：试跑、确认、定时采集。设计见 docs/architecture.md「以后的数据源」。
// 比对和写入都交给 store（previewSnapshot / importSnapshot），这里不另算变化；记录、排队在 ../collecting.ts。

const KIND = "follows";

const DEFAULT_INTERVAL: AutoCollect["intervalHours"] = 6;
const DEFAULT_JITTER: AutoCollect["jitterPercent"] = 15;

/** follow_settings 的一行。 */
interface SettingRow {
  via: CollectVia;
  interval_hours: number;
  jitter_percent: number;
  align_to_day: 0 | 1;
  phase: "off" | "trial" | "on";
  next_run_at: string | null;
}

const asInterval = (h: number): AutoCollect["intervalHours"] =>
  (COLLECT_INTERVALS as readonly number[]).includes(h) ? (h as AutoCollect["intervalHours"]) : DEFAULT_INTERVAL;

const asJitter = (p: number): AutoCollect["jitterPercent"] =>
  (COLLECT_JITTERS as readonly number[]).includes(p) ? (p as AutoCollect["jitterPercent"]) : DEFAULT_JITTER;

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

/** collect_runs 和 follow_runs 合起来的一行。 */
type FollowRunRow = RunRow & { result: string | null; snapshot: string | null; snapshot_id: number | null };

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

/** 关注没有“部分完成”：列表不全就整次不写入。 */
const outcomeOf = (r: RunRow) => (r.outcome === "ok" || r.outcome === "skipped" ? r.outcome : "failed");

const isComplete = (t: TrialResult) => t.follower.complete && t.following.complete;

export function createFollowCollector(db: DB, worker: WorkerClient, base: Collecting) {
  const { now, random } = base;
  const nextRun = (from: string, s: Pick<SettingRow, "interval_hours" | "jitter_percent" | "align_to_day">) =>
    s.align_to_day
      ? alignedRunAt(from, s.interval_hours, s.jitter_percent, random, getSettings(db).timeZone)
      : nextRunAt(from, s.interval_hours, s.jitter_percent, random);
  const getSetting = (accountId: string): SettingRow =>
    (db
      .prepare("SELECT via, interval_hours, jitter_percent, align_to_day, phase, next_run_at FROM follow_settings WHERE account_id = ?")
      .get(accountId) as SettingRow | undefined) ?? {
      via: DEFAULT_VIA,
      interval_hours: DEFAULT_INTERVAL,
      jitter_percent: DEFAULT_JITTER,
      align_to_day: 0,
      phase: "off",
      next_run_at: null,
    };
  const putSetting = (accountId: string, s: SettingRow): void => {
    db.prepare(
      `INSERT INTO follow_settings (account_id, via, interval_hours, jitter_percent, align_to_day, phase, next_run_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (account_id) DO UPDATE SET via = excluded.via, interval_hours = excluded.interval_hours, jitter_percent = excluded.jitter_percent,
         align_to_day = excluded.align_to_day, phase = excluded.phase, next_run_at = excluded.next_run_at`,
    ).run(accountId, s.via, s.interval_hours, s.jitter_percent, s.align_to_day, s.phase, s.next_run_at);
  };
  /** 进行中的采集的最新进度（runId → 进度）。只在内存里：进度是给人看的，不入库。 */
  const progress = new Map<number, CollectProgress>();
  /** 还在排小号池的队、没交给 worker 的 runId。 */
  const queued = new Set<number>();
  const inQueue = <T>(runId: number, purpose: RunRow["purpose"], fn: () => Promise<T>): Promise<T> => {
    queued.add(runId);
    return base.inAltQueue(purpose === "trial" ? PRIORITY.user : PRIORITY.scheduled, () => {
      queued.delete(runId);
      return fn();
    });
  };

  const latestRun = (accountId: string, where = "1"): FollowRunRow | undefined =>
    db
      .prepare(`SELECT * FROM collect_runs JOIN follow_runs USING (run_id) WHERE account_id = ? AND kind = '${KIND}' AND ${where} ORDER BY run_id DESC LIMIT 1`)
      .get(accountId) as FollowRunRow | undefined;

  /** 上一次写入了快照的采集的比对结果（缺口和它比）。 */
  const lastWrittenResult = (accountId: string): TrialResult | null => {
    const run = latestRun(accountId, "snapshot_id IS NOT NULL AND result IS NOT NULL");
    return run ? (JSON.parse(run.result!) as TrialResult) : null;
  };

  /** 作废还没确认的试跑快照：整份列表不留在库里。 */
  const dropTrialSnapshots = (accountId: string) =>
    db
      .prepare("UPDATE follow_runs SET snapshot = NULL WHERE snapshot IS NOT NULL AND run_id IN (SELECT run_id FROM collect_runs WHERE account_id = ?)")
      .run(accountId);

  const finish = db.transaction(
    (runId: number, fields: { outcome: "ok" | "failed" | "skipped"; message?: string; result?: TrialResult; snapshot?: Snapshot; snapshotId?: number }) => {
      base.finishRun(runId, fields.outcome, fields.message);
      db.prepare("UPDATE follow_runs SET result = ?, snapshot = ?, snapshot_id = ? WHERE run_id = ?").run(
        fields.result ? JSON.stringify(fields.result) : null,
        fields.snapshot ? JSON.stringify(fields.snapshot) : null,
        fields.snapshotId ?? null,
        runId,
      );
    },
  );

  /**
   * 向 worker 要一次列表（后台进行）。试跑只比对不写入；定时采集人数对得上才写入。
   * 走小号池时对方锁推了（worker 报 code=protected）：这次记为跳过，不算失败，排期照旧。
   */
  function startRun(accountId: string, purpose: "trial" | "scheduled", via: CollectVia) {
    const runId = db.transaction(() => {
      const id = base.insertRun(accountId, KIND, purpose, via);
      db.prepare("INSERT INTO follow_runs (run_id) VALUES (?)").run(id);
      return id;
    })();
    const collect = () => worker.collect(accountId, via, (p) => progress.set(runId, p));
    const job = (async () => {
      try {
        const fetched = await (via === "alt" ? inQueue(runId, purpose, collect) : collect());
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
    base.track(job.finally(() => progress.delete(runId)));
  }

  /** 开始一次定时采集，并排好下一次。 */
  function runScheduled(accountId: string, s: SettingRow): void {
    putSetting(accountId, { ...s, next_run_at: nextRun(now(), s) });
    startRun(accountId, "scheduled", s.via);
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
      running: base.running(accountId, KIND),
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
      lastRun: last ? { at: last.finished_at!, status: outcomeOf(last), message: last.message } : null,
    };
  }

  return {
    // 列表要完整才能比对，拉到一半的续不上（游标会过期，列表也在变），重启后只能记为中断。
    recover: () => base.failUnfinished(KIND, "服务重启，这次采集中断了"),
    /** 到点的账号各采一次，先到点的先开始。 */
    tick() {
      const due = db
        .prepare("SELECT * FROM follow_settings WHERE phase = 'on' AND (next_run_at IS NULL OR next_run_at <= ?) ORDER BY next_run_at, account_id")
        .all(now()) as (SettingRow & { account_id: string })[];
      for (const d of due) if (!base.running(d.account_id, KIND)) runScheduled(d.account_id, d);
    },
    via: (accountId: string) => getSetting(accountId).via,
    turnOff(accountId: string) {
      putSetting(accountId, { ...getSetting(accountId), phase: "off", next_run_at: null });
      dropTrialSnapshots(accountId);
    },
    hasData: (accountId: string) => hasSnapshots(db, accountId),

    autoCollect,

    /** 定时采集中的账号，最先到点的几个。 */
    schedule(limit: number): FollowSchedule {
      const rows = db
        .prepare(
          `SELECT account_id AS accountId, ${currentHandle("account_id")} AS username, COALESCE(next_run_at, @now) AS at, COUNT(*) OVER () AS accounts
           FROM follow_settings WHERE phase = 'on' ORDER BY at, account_id LIMIT @limit`,
        )
        .all({ now: now(), limit }) as (FollowSchedule["upcoming"][number] & { accounts: number })[];
      return { accounts: rows[0]?.accounts ?? 0, upcoming: rows.map(({ accounts: _, ...r }) => r) };
    },

    /** 任务中心里的一次采集。 */
    run(run: RunRow): FollowRun {
      const about = { kind: KIND, purpose: run.purpose === "trial" ? "trial" : "scheduled" } as const;
      if (run.finished_at === null) return { ...about, state: { status: "running", queued: queued.has(run.run_id), progress: progress.get(run.run_id) ?? null } };
      const own = db.prepare("SELECT result, snapshot IS NOT NULL AS awaiting, snapshot_id FROM follow_runs WHERE run_id = ?").get(run.run_id) as {
        result: string | null;
        awaiting: 0 | 1;
        snapshot_id: number | null;
      };
      return {
        ...about,
        state: {
          status: outcomeOf(run),
          finishedAt: run.finished_at,
          message: run.message,
          result: own.result ? (JSON.parse(own.result) as TrialResult) : null,
          written: own.snapshot_id !== null,
          awaitingConfirm: own.awaiting === 1,
        },
      };
    },

    /** 开关、用哪个池和间隔。从关到开时先试跑（只比对不写入），确认后才开始定时采集；开着时换池，下次采集起生效。 */
    async setAuto(accountId: string, body: AutoCollectBody): Promise<AutoCollect> {
      base.requireAccount(accountId);
      const s = getSetting(accountId);
      const schedule = { via: body.via, interval_hours: body.intervalHours, jitter_percent: body.jitterPercent, align_to_day: body.alignToDay ? 1 : 0 } as const;
      if (body.enabled) base.requireTracked(accountId);
      if (body.enabled && (s.phase === "off" || body.via !== s.via)) await base.requireSource(accountId, body.via);
      if (!body.enabled) {
        putSetting(accountId, { ...schedule, phase: "off", next_run_at: null });
        dropTrialSnapshots(accountId);
      } else if (s.phase === "off") {
        if (base.running(accountId, KIND)) throw new CollectorError(409, "busy", "这个账号正在采集，等它结束再打开");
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

    /** 不等到点，现在就采集一次：就是把下一次定时采集提前，之后的排期从现在算。 */
    collectNow(accountId: string): AutoCollect {
      base.requireAccount(accountId);
      const s = getSetting(accountId);
      if (s.phase !== "on") throw new CollectorError(409, "off", "先打开这个账号的关注采集，并确认试跑的结果");
      if (base.running(accountId, KIND)) throw new CollectorError(409, "busy", "这个账号正在采集，等它结束");
      runScheduled(accountId, s);
      return autoCollect(accountId);
    },

    /** 重新试跑。 */
    retrial(accountId: string): AutoCollect {
      base.requireAccount(accountId);
      if (getSetting(accountId).phase !== "trial") throw new CollectorError(409, "not-in-trial", "自动采集没有打开，或者已经确认过了");
      if (base.running(accountId, KIND)) throw new CollectorError(409, "busy", "正在试跑，等它结束");
      dropTrialSnapshots(accountId);
      startRun(accountId, "trial", getSetting(accountId).via);
      return autoCollect(accountId);
    },

    /** 确认试跑结果：把试跑拉到的快照原样写入，开始定时采集。人数核对没通过也可以确认（用户看过比对结果自己判断），之后的缺口和这次比。 */
    confirmTrial(accountId: string): AutoCollect {
      base.requireAccount(accountId);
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
      db.prepare("UPDATE follow_runs SET snapshot = NULL, snapshot_id = ? WHERE run_id = ?").run(snapshotId, run.run_id);
      putSetting(accountId, { ...s, phase: "on", next_run_at: nextRun(snapshot.takenAt, s) });
      return autoCollect(accountId);
    },
  } satisfies KindCollector & Record<string, unknown>;
}
