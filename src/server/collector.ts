import type { AccountSummary } from "../shared/api";
import { type AccountPreview, type AddLoginBody, type AutoCollect, type CollectorLogin, type CollectorOverview, type CollectRun, DATA_KINDS, type DataKind, type XCookies } from "../shared/collector";
import { accountExists, allAccounts, deleteAccountRow, isTracked, saveAccount, setStoppedAt } from "./accounts";
import { accountSummary } from "./accountSummary";
import { CollectorError, type CollectorOptions, createCollecting, fromWorker, type KindCollector, type RunRow, type SettingRow } from "./collecting";
import type { DB } from "./db";
import { createFollowCollector } from "./follows/collect";
import { currentHandle } from "./handles";
import { createPostCollector } from "./posts/collect";
import { getProfile, profileByHandle, saveProfiles } from "./profiles";
import { type UserByHandleResult, type WorkerClient, type WorkerLogin, WorkerRejected, WorkerUnreachable } from "./worker/worker";

// 采集的入口：采集账号的增删、按 handle 添加被追踪账号、定时器、任务中心，把各类数据的采集器拼到一起。
// 各类怎么采在各自的目录里，共用的开关、记录和排队在 collecting.ts。设计见 docs/modules.md、docs/architecture.md「以后的数据源」。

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

export function createCollector(db: DB, worker: WorkerClient, options: CollectorOptions = {}) {
  const base = createCollecting(db, worker, options);
  const { now } = base;
  const follows = createFollowCollector(db, worker, base);
  const posts = createPostCollector(db, worker, base);
  const kinds: Record<DataKind, KindCollector> = { follows, posts };

  /** 开始一次定时采集，并排好下一次。 */
  function runScheduled(s: SettingRow & { account_id: string; kind: DataKind }) {
    db.prepare("UPDATE auto_collect SET next_run_at = ? WHERE account_id = ? AND kind = ?").run(base.nextRun(now(), s), s.account_id, s.kind);
    kinds[s.kind].startScheduled(s.account_id, s.via);
  }

  /** 任务中心的筛选。只看失败的：不含跳过的。 */
  const runWhere = "(@kind IS NULL OR r.kind = @kind) AND (@failed = 0 OR r.outcome = 'failed')";
  const runParams = (f: RunFilter) => ({ kind: f.kind ?? null, failed: f.failed ? 1 : 0 });

  return {
    /** 服务启动时调用：上次没跑完的采集由各类自己处理。 */
    recoverInterrupted() {
      for (const kind of DATA_KINDS) kinds[kind].recover();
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
      const accounts = allAccounts(db);
      return { worker: worker_, logins, autoCollect: accounts.map((a) => follows.autoCollect(a.id)), posts: accounts.map((a) => posts.state(a.id)) };
    },

    /**
     * 按 handle 找一个人，给用户确认是不是要追踪的号。先看本地的资料；本地没有、或者 fromX 时才用小号查 X，
     * 查到的存进资料（顺带刷新这个人在别处显示的名字、头像），确认时就用它。
     */
    async previewAccount(username: string, fromX = false): Promise<AccountPreview> {
      const local = fromX ? undefined : profileByHandle(db, username);
      if (local) return { profile: local, source: "local", followersCount: null, friendsCount: null, tracked: isTracked(db, local.userId) };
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
        tracked: isTracked(db, found.profile.id),
      };
    },

    /** 确认追踪：本地已经有他的资料，只记下账号（还没有快照），不再请求 X。之后打开自动采集，第一次采集作为基线。停止追踪了的，恢复追踪。 */
    addAccount(userId: string): AccountSummary {
      const profile = getProfile(db, userId);
      if (!profile?.username || profile.status !== "ok") throw new CollectorError(409, "not-looked-up", "先查一下这个账号");
      if (isTracked(db, userId)) throw new CollectorError(409, "exists", `@${profile.username} 已经在追踪了`);
      saveAccount(db, userId, now());
      setStoppedAt(db, userId, null);
      return accountSummary(db, userId)!;
    },

    /** 停止追踪一个哪一类数据都还没有的账号（加错了 handle 时用）。已经有数据的账号不能在这里删，免得误删。 */
    deleteAccount(accountId: string): void {
      base.requireAccount(accountId);
      if (follows.hasData(accountId)) throw new CollectorError(409, "has-snapshots", "这个账号已经有快照了，不能在这里删");
      if (DATA_KINDS.some((kind) => kinds[kind].hasData(accountId))) throw new CollectorError(409, "has-data", "这个账号已经有存下来的数据了，不能在这里删");
      if (base.running(accountId)) throw new CollectorError(409, "busy", "这个账号正在采集，等它结束再删");
      db.transaction(() => {
        // 各类专用的记录和设置（follow_runs、post_runs、post_settings 等）随外键一起删。
        db.prepare("DELETE FROM collect_runs WHERE account_id = ?").run(accountId);
        db.prepare("DELETE FROM auto_collect WHERE account_id = ?").run(accountId);
        deleteAccountRow(db, accountId);
      })();
    },

    /**
     * 停止追踪，或者恢复。停止时各类的自动采集都关掉，数据留着；恢复后自动采集仍是关的，要用户自己打开。
     * 正在进行的那次采集不打断，它的结果照样写入。
     */
    setTracking(accountId: string, tracking: boolean): AccountSummary {
      base.requireAccount(accountId);
      if (tracking !== isTracked(db, accountId)) {
        db.transaction(() => {
          setStoppedAt(db, accountId, tracking ? null : now());
          if (!tracking) for (const kind of DATA_KINDS) kinds[kind].turnOff(accountId);
        })();
      }
      return accountSummary(db, accountId)!;
    },

    async addLogin(body: AddLoginBody): Promise<CollectorLogin> {
      if (body.kind === "self") base.requireAccount(body.accountId);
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

    /** 删除采集账号。删的是某个被追踪账号自己的登录、而它正用这个登录采集时，用到它的自动采集一起关掉。 */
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
      if (login.pool !== "self") return;
      for (const kind of DATA_KINDS) {
        if (base.getSetting(userId, kind).via === "self") kinds[kind].turnOff(userId);
      }
    },

    /** 关注的开关、重新试跑、确认。 */
    setAuto: follows.setAuto,

    /** 不等到点，现在就采集一次关注：就是把下一次定时采集提前，之后的排期从现在算。 */
    collectNow(accountId: string): AutoCollect {
      base.requireAccount(accountId);
      const s = base.getSetting(accountId, "follows");
      if (s.phase !== "on") throw new CollectorError(409, "off", "先打开这个账号的关注采集，并确认试跑的结果");
      if (base.running(accountId, "follows")) throw new CollectorError(409, "busy", "这个账号正在采集，等它结束");
      runScheduled({ ...s, account_id: accountId, kind: "follows" });
      return follows.autoCollect(accountId);
    },
    retrial: follows.retrial,
    confirmTrial: follows.confirmTrial,

    /** 帖子的设置、立即同步。 */
    setPosts: posts.set,
    syncPosts: posts.sync,

    /** 任务中心：每次采集，从新到旧。 */
    runs(limit: number, offset = 0, filter: RunFilter = {}): CollectRun[] {
      const rows = db
        .prepare(
          `SELECT r.*, ${currentHandle("r.account_id")} AS username,
             NOT EXISTS (SELECT 1 FROM collect_runs l WHERE l.account_id = r.account_id AND l.kind = r.kind AND l.run_id > r.run_id) AS latest
           FROM collect_runs r WHERE ${runWhere} ORDER BY r.run_id DESC LIMIT @limit OFFSET @offset`,
        )
        .all({ ...runParams(filter), limit, offset }) as (RunRow & { username: string; latest: 0 | 1 })[];
      return rows.map((r) => ({
        runId: r.run_id,
        accountId: r.account_id,
        username: r.username,
        via: r.via,
        startedAt: r.started_at,
        latest: r.latest === 1,
        ...(r.kind === "posts" ? posts.run(r) : follows.run(r)),
      }));
    },
    countRuns: (filter: RunFilter = {}) => db.prepare(`SELECT COUNT(*) FROM collect_runs r WHERE ${runWhere}`).pluck().get(runParams(filter)) as number,

    /** 定时器每次调用：到点的各采集一次，不分是哪一类，先到点的先开始（同一个账号的同一类同时只有一次）。 */
    tick() {
      const due = db
        .prepare("SELECT * FROM auto_collect WHERE phase = 'on' AND (next_run_at IS NULL OR next_run_at <= ?) ORDER BY next_run_at, account_id, kind")
        .all(now()) as (SettingRow & { account_id: string; kind: DataKind })[];
      for (const d of due) {
        if (base.running(d.account_id, d.kind)) continue;
        runScheduled(d);
      }
      for (const kind of DATA_KINDS) kinds[kind].tick?.();
    },

    /** 等后台的采集都结束（测试和退出时用）。 */
    settled: base.settled,
  };
}

export interface RunFilter {
  kind?: DataKind;
  failed?: boolean;
}

export type Collector = ReturnType<typeof createCollector>;
