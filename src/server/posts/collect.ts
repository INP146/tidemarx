import type { AssignPostGroupResult, CollectVia, PostCollect, PostCollectBody, PostGapsProgress, PostRun } from "../../shared/collector";
import { type Collecting, CollectorError, DEFAULT_VIA, type KindCollector, type RunRow } from "../collecting";
import type { DB } from "../db";
import { PRIORITY } from "../poolQueue";
import { getProfile } from "../profiles";
import { DETAILS_BATCH, type TimelinePage, type TimelineResult, type WorkerClient, WorkerRejected, WorkerUnreachable } from "../worker/worker";
import { createPostGroups } from "./groups";
import { setMediaWanted } from "./media";
import { accountWithDueGaps, countGaps, dueGaps, hasPosts, pendingGaps, type PostSettings, saveDetails, savePage, waitingGaps } from "./store";

// 帖子这一类的自动同步：一页一页地拉，拉到就入库并记下游标；什么时候停；出错和限流时怎么接着来；补档。轮到谁在 groups.ts。
// 设计见 docs/posts.md「调度」「增量同步什么时候停」。
// 状态只在库里（post_runs、post_gaps），定时器每次从库里找要接着做的，所以重启不用特别恢复。

const KIND = "posts";

/** 第一次打开只拉最近几页（每页约 20 条），更早的由用户自己做全量扫描。 */
export const FIRST_PAGES = 5;
/** 网页时间线据说最多给到这么多条（docs/posts.md「增量同步什么时候停」），只用来估算全量扫描的进度。 */
const TIMELINE_LIMIT = 3200;
/** 连续出错几次以后隔几分钟再试；用完这次同步就算失败，等下次轮到它从头翻。 */
export const RETRY_MINUTES = [1, 5, 15, 30, 60] as const;
/** 游标放了这么久才用（或者服务重启过），就不能全信它，见 step。 */
const STALE_MS = 30 * 60_000;
/** 每隔这么久补一批（最多 DETAILS_BATCH 条）：全量扫描可能冒出上千条，每条都是一次请求，慢慢来。 */
export const GAPS_EVERY_MS = 5 * 60_000;

/** collect_runs 和 post_runs 合起来的一行。 */
type PostRunRow = RunRow & {
  stop_at: string | null;
  page_limit: number | null;
  cursor: string | null;
  pages: number;
  newest_id: string | null;
  next_at: string | null;
  failures: number;
  items_seen: number;
  items_new: number;
};

const newer = (a: string | null, b: string | null): string | null => (a === null ? b : b === null ? a : BigInt(a) > BigInt(b) ? a : b);

/**
 * 是不是已经接上了上次同步到的地方：一整页的条目都不比它新。
 * 看整页不看单条，会话模块会把旧帖放到前面；置顶的每页都有，不算。设置里不要的类型也算，否则关掉回复的账号会一直翻下去。
 */
export function reachedStop(page: TimelinePage, stopAt: string | null): boolean {
  const items = page.items.filter((i) => !i.pinned);
  return stopAt !== null && items.length > 0 && items.every((i) => BigInt(i.id) <= BigInt(stopAt));
}

/** 一个账号的帖子设置和进度。 */
interface Settings extends PostSettings {
  groupId: number | null;
  via: CollectVia;
  caughtUpTo: string | null;
}

const DEFAULTS: Settings = { originals: true, replies: true, reposts: true, media: true, groupId: null, via: DEFAULT_VIA, caughtUpTo: null };

export function createPostCollector(db: DB, worker: WorkerClient, base: Collecting) {
  const { now } = base;
  const groups = createPostGroups(db, base);
  const later = (ms: number) => new Date(Date.parse(now()) + ms).toISOString();
  /** 正在推进的同步。 */
  const active = new Set<number>();
  /** 每次同步最近一次拿到游标的时间。只在内存里：重启后没有，就当作放了很久。 */
  const cursorAt = new Map<number, number>();
  /** 在排小号池的队、还没轮到的。 */
  const queued = new Set<number>();
  let gapsBusy = false;
  let gapsAt = 0;

  const settings = (accountId: string): Settings => {
    const r = db.prepare("SELECT * FROM post_settings WHERE account_id = ?").get(accountId) as
      | { originals: 0 | 1; replies: 0 | 1; reposts: 0 | 1; media: 0 | 1; group_id: number | null; via: CollectVia; caught_up_to: string | null }
      | undefined;
    if (!r) return DEFAULTS;
    return { originals: r.originals === 1, replies: r.replies === 1, reposts: r.reposts === 1, media: r.media === 1, groupId: r.group_id, via: r.via, caughtUpTo: r.caught_up_to };
  };

  const RUNS = "SELECT * FROM collect_runs JOIN post_runs USING (run_id)";
  const getRun = (runId: number) => db.prepare(`${RUNS} WHERE run_id = ?`).get(runId) as PostRunRow;
  const latestRun = (accountId: string, where: string) =>
    db.prepare(`${RUNS} WHERE account_id = ? AND ${where} ORDER BY run_id DESC LIMIT 1`).get(accountId) as PostRunRow | undefined;

  function startRun(accountId: string, purpose: "scheduled" | "manual" | "full", via: CollectVia): void {
    const { caughtUpTo } = settings(accountId);
    const full = purpose === "full";
    const runId = db.transaction(() => {
      const id = base.insertRun(accountId, KIND, purpose, via);
      db.prepare("INSERT INTO post_runs (run_id, stop_at, page_limit) VALUES (?, ?, ?)").run(id, full ? null : caughtUpTo, full || caughtUpTo ? null : FIRST_PAGES);
      return id;
    })();
    drive(runId);
  }

  /** 接着做一次同步，直到跑完、失败，或者要等（限流、出错重试），等的由 tick 到点再叫。 */
  function drive(runId: number): void {
    if (active.has(runId)) return;
    active.add(runId);
    base.track(
      (async () => {
        try {
          while (await step(runId));
        } catch (e) {
          // 我们自己的错（数据对不上等）：重试也一样，记为失败。
          console.error("同步帖子失败", e);
          finish(runId, "failed", `同步失败：${e instanceof Error ? e.message : String(e)}`);
        } finally {
          active.delete(runId);
        }
      })(),
    );
  }

  /** 拉一页。返回要不要马上接着拉下一页。 */
  async function step(runId: number): Promise<boolean> {
    const run = getRun(runId);
    if (run.finished_at !== null) return false;
    const stale = run.cursor !== null && Date.parse(now()) - (cursorAt.get(runId) ?? 0) > STALE_MS;
    const call = () => worker.timeline(run.account_id, run.via, run.cursor);
    const priority = run.purpose === "manual" ? PRIORITY.user : run.purpose === "full" ? PRIORITY.full : PRIORITY.scheduled;
    let r: TimelineResult;
    try {
      if (run.via === "alt") {
        queued.add(runId);
        r = await base.inAltQueue(priority, () => {
          queued.delete(runId);
          return call();
        });
      } else r = await call();
    } catch (e) {
      if (!(e instanceof WorkerRejected || e instanceof WorkerUnreachable)) throw e;
      return onError(run, e, stale);
    }
    // 等的时候被关掉了：不再往库里写。
    if (getRun(runId).finished_at !== null) return false;
    if (r.retryAt !== null) {
      wait(runId, Date.parse(r.retryAt) > Date.parse(now()) ? r.retryAt : later(60_000));
      return false;
    }
    // 放久了的游标什么都没拿到，分不清是真的翻到头了，还是 X 不认它了：从头翻一遍，已经存下的不受影响。
    if (r.page === null && stale) return restart(runId);

    const page = r.page ?? { items: [], posts: [], profiles: [], missing: [] };
    const pages = run.pages + 1;
    const regular = page.items.filter((i) => !i.pinned);
    const done = r.cursor === null || reachedStop(page, run.stop_at) || (run.page_limit !== null && pages >= run.page_limit);
    // 内容、没拿到的、游标在同一个事务里：中断在哪里都不丢，也不会记着没存下的页。
    db.transaction(() => {
      const { added } = savePage(db, run.account_id, page, settings(run.account_id), now());
      const newest = regular.reduce<string | null>((m, i) => newer(m, i.id), run.newest_id);
      db.prepare(
        `UPDATE post_runs SET cursor = ?, pages = ?, newest_id = ?, next_at = NULL, failures = 0, items_seen = items_seen + ?, items_new = items_new + ? WHERE run_id = ?`,
      ).run(r.cursor, pages, newest, regular.length, added, runId);
      if (done) {
        const upTo = newer(settings(run.account_id).caughtUpTo, newest);
        db.prepare("UPDATE post_settings SET caught_up_to = ? WHERE account_id = ?").run(upTo, run.account_id);
        const gaps = countGaps(db, run.account_id, run.started_at);
        finish(runId, gaps > 0 ? "partial" : "ok", gaps > 0 ? `还有 ${gaps} 条没拿到内容，之后慢慢补` : undefined);
      }
    })();
    cursorAt.set(runId, Date.parse(now()));
    return !done;
  }

  function onError(run: PostRunRow, e: WorkerRejected | WorkerUnreachable, stale: boolean): boolean {
    if (getRun(run.run_id).finished_at !== null) return false;
    if (e instanceof WorkerRejected && e.code === "protected") {
      finish(run.run_id, "skipped", `${e.message}要同步它，改成用它自己的 cookie。`);
      return false;
    }
    // 4xx 是要用户处理的（cookie 失效、没有小号、账号没了），重试没用。
    if (e instanceof WorkerRejected && e.status < 500) {
      finish(run.run_id, "failed", e.message);
      return false;
    }
    if (stale && e instanceof WorkerRejected) return restart(run.run_id);
    const minutes = RETRY_MINUTES[run.failures];
    if (minutes === undefined) {
      finish(run.run_id, "failed", e.message);
      return false;
    }
    db.prepare("UPDATE post_runs SET failures = failures + 1 WHERE run_id = ?").run(run.run_id);
    wait(run.run_id, later(minutes * 60_000));
    return false;
  }

  const wait = (runId: number, until: string) => db.prepare("UPDATE post_runs SET next_at = ? WHERE run_id = ?").run(new Date(until).toISOString(), runId);

  function restart(runId: number): true {
    db.prepare("UPDATE post_runs SET cursor = NULL, pages = 0, next_at = NULL WHERE run_id = ?").run(runId);
    return true;
  }

  function finish(runId: number, outcome: NonNullable<RunRow["outcome"]>, message?: string): void {
    base.finishRun(runId, outcome, message);
    db.prepare("UPDATE post_runs SET cursor = NULL, next_at = NULL WHERE run_id = ?").run(runId);
    cursorAt.delete(runId);
  }

  /** 补一批时间线没给内容的帖子。 */
  function fillGaps(): void {
    if (gapsBusy || Date.parse(now()) - gapsAt < GAPS_EVERY_MS) return;
    const next = accountWithDueGaps(db, now());
    if (!next) return;
    gapsBusy = true;
    gapsAt = Date.parse(now());
    const { accountId, via } = next;
    base.track(
      (async () => {
        try {
          const ids = dueGaps(db, accountId, now(), DETAILS_BATCH);
          const call = () => worker.postDetails(accountId, via, ids);
          const r = await (via === "alt" ? base.inAltQueue(PRIORITY.gaps, call) : call());
          saveDetails(db, accountId, ids, r, settings(accountId), now());
        } catch (e) {
          // 整批没查成（worker 没运行、cookie 失效等）：不算在这些帖子头上，下一轮再来。
          if (!(e instanceof WorkerRejected || e instanceof WorkerUnreachable)) console.error("补帖子失败", e);
        } finally {
          gapsBusy = false;
        }
      })(),
    );
  }

  /** 开始轮到的那个账号，没有轮到谁就什么都不做。 */
  function rotate(groupId: number): void {
    const next = groups.takeNext(groupId);
    if (next) startRun(next.accountId, "scheduled", next.via);
  }

  /** 移出分组，不再同步：没跑完的也停下，已经存下的留着。 */
  function turnOff(accountId: string): void {
    db.prepare("UPDATE post_settings SET group_id = NULL WHERE account_id = ?").run(accountId);
    const running = latestRun(accountId, "finished_at IS NULL");
    if (running) finish(running.run_id, "skipped", "同步关掉了，这次没有跑完");
  }

  function state(accountId: string): PostCollect {
    const { caughtUpTo: _, ...own } = settings(accountId);
    const running = latestRun(accountId, "finished_at IS NULL");
    const last = latestRun(accountId, "finished_at IS NOT NULL");
    return {
      accountId,
      ...own,
      running: running
        ? { startedAt: running.started_at, full: running.purpose === "full", pages: running.pages, itemsNew: running.items_new, waitingUntil: running.next_at }
        : null,
      lastRun: last ? { at: last.finished_at!, status: last.outcome ?? "failed", message: last.message, itemsNew: last.items_new } : null,
      pendingGaps: pendingGaps(db, accountId),
    };
  }

  return {
    // 没跑完的不用收尾：游标在库里，tick 接着拉。
    recover() {},
    tick() {
      const waiting = db
        .prepare(`SELECT run_id FROM collect_runs JOIN post_runs USING (run_id) WHERE finished_at IS NULL AND (next_at IS NULL OR next_at <= ?) ORDER BY run_id`)
        .pluck()
        .all(now()) as number[];
      waiting.forEach(drive);
      groups.ids().forEach(rotate);
      fillGaps();
    },
    turnOff,
    via: (accountId: string) => settings(accountId).via,
    groups,

    /** 还有多少等着补的。 */
    gaps: (): PostGapsProgress => ({ ...waitingGaps(db, now()), everyMinutes: GAPS_EVERY_MS / 60_000, batch: DETAILS_BATCH }),

    /** 任务中心里的一次同步。 */
    run(r: RunRow): PostRun {
      const p = getRun(r.run_id);
      const posted = r.purpose === "full" ? getProfile(db, r.account_id)?.postsCount : null;
      return {
        kind: KIND,
        purpose: r.purpose === "full" || r.purpose === "manual" ? r.purpose : "scheduled",
        pages: p.pages,
        itemsSeen: p.items_seen,
        itemsNew: p.items_new,
        pageLimit: p.page_limit,
        itemsExpected: posted ? Math.min(posted, TIMELINE_LIMIT) : null,
        state:
          r.finished_at === null
            ? { status: "running", queued: queued.has(r.run_id), waitingUntil: p.next_at, failures: p.failures }
            : { status: r.outcome ?? "failed", finishedAt: r.finished_at, message: r.message },
      };
    },

    hasData: (accountId: string) => hasPosts(db, accountId),
    state,

    /** 在哪个分组里（空 = 不同步）、用哪个池、存哪几类。加入分组时，从没同步过的马上开始，不等 tick。 */
    async set(accountId: string, body: PostCollectBody): Promise<PostCollect> {
      base.requireAccount(accountId);
      const before = settings(accountId);
      if (body.groupId !== null) {
        base.requireTracked(accountId);
        groups.check(body.groupId);
        if (before.groupId === null || body.via !== before.via) await base.requireSource(accountId, body.via);
      }
      db.prepare(
        `INSERT INTO post_settings (account_id, originals, replies, reposts, media, group_id, via) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (account_id) DO UPDATE SET originals = excluded.originals, replies = excluded.replies, reposts = excluded.reposts, media = excluded.media,
           group_id = excluded.group_id, via = excluded.via`,
      ).run(accountId, ...[body.originals, body.replies, body.reposts, body.media].map(Number), body.groupId, body.via);
      if (body.media !== before.media) setMediaWanted(db, accountId, body.media);
      if (body.groupId === null) turnOff(accountId);
      else if (body.groupId !== before.groupId) {
        groups.reschedule(body.groupId);
        rotate(body.groupId);
      }
      return state(accountId);
    },

    /**
     * 把一批账号放进一个分组，空是移出、不再同步。逐个检查，各自成败。存哪几类、用哪个池不变，没设过的用默认的。
     * 最多马上开始一个，其余的由 tick 陆续轮到。
     */
    async assign(accountIds: readonly string[], groupId: number | null): Promise<AssignPostGroupResult> {
      if (groupId !== null) groups.check(groupId);
      const failed: AssignPostGroupResult["failed"] = [];
      let altReady: Promise<void> | undefined;
      const put = db.prepare(
        `INSERT INTO post_settings (account_id, originals, replies, reposts, media, group_id, via) VALUES (?, 1, 1, 1, 1, ?, '${DEFAULT_VIA}')
         ON CONFLICT (account_id) DO UPDATE SET group_id = excluded.group_id`,
      );
      for (const accountId of new Set(accountIds)) {
        try {
          base.requireAccount(accountId);
          const before = settings(accountId);
          if (groupId === before.groupId) continue;
          if (groupId === null) {
            turnOff(accountId);
            continue;
          }
          base.requireTracked(accountId);
          // 原来就在别的分组里的只是换个组，不用再检查。小号池对谁都一样，只查一次。
          if (before.groupId === null) await (before.via === "alt" ? (altReady ??= base.requireSource(accountId, "alt")) : base.requireSource(accountId, "self"));
          put.run(accountId, groupId);
        } catch (e) {
          if (!(e instanceof CollectorError)) throw e;
          failed.push({ accountId, message: e.message });
        }
      }
      if (groupId !== null) {
        groups.reschedule(groupId);
        rotate(groupId);
      }
      return { failed };
    },

    /** 现在就同步一次；full 是全量扫描，翻到 X 不再给为止。 */
    sync(accountId: string, full: boolean): PostCollect {
      base.requireAccount(accountId);
      const s = settings(accountId);
      if (s.groupId === null) throw new CollectorError(409, "off", "先把这个账号放进一个帖子同步分组");
      if (base.running(accountId, KIND)) throw new CollectorError(409, "busy", "这个账号正在同步，等它结束");
      startRun(accountId, full ? "full" : "manual", s.via);
      return state(accountId);
    },
  } satisfies KindCollector & Record<string, unknown>;
}
