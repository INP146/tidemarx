import { type AutoCollect, COLLECT_INTERVALS, COLLECT_JITTERS, type CollectVia } from "../shared/collector";
import { accountExists, isTracked } from "./accounts";
import type { DB } from "./db";
import { createPoolQueue } from "./poolQueue";
import { alignedRunAt, nextRunAt } from "./schedule";
import { getSettings } from "./settings";
import { type WorkerClient, type WorkerLogin, WorkerRejected, WorkerUnreachable } from "./worker/worker";

// 各类数据的自动采集共用的部分：开关和间隔（auto_collect）、采集记录（collect_runs）、小号池的排队。
// 不知道任何一类的内容；某一类怎么采、怎么写入在它自己的目录里（follows/collect.ts），由 collector.ts 拼起来。

/** 有哪几类数据（docs/modules.md）。加一类就加在这里，collector.ts 会要求给出它的采集器。 */
export const DATA_KINDS = ["follows", "posts"] as const;
export type DataKind = (typeof DATA_KINDS)[number];

export const DEFAULT_VIA: CollectVia = "alt";
export const DEFAULT_INTERVAL: AutoCollect["intervalHours"] = 6;
export const DEFAULT_JITTER: AutoCollect["jitterPercent"] = 15;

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

/** worker 的错误换成给 HTTP 层的错误。 */
export function fromWorker(e: unknown): never {
  if (e instanceof WorkerUnreachable) throw new CollectorError(503, "worker-unreachable", e.message);
  if (e instanceof WorkerRejected) throw new CollectorError(e.status >= 500 ? 502 : 400, "worker-rejected", e.message);
  throw e;
}

export interface SettingRow {
  via: CollectVia;
  interval_hours: number;
  jitter_percent: number;
  align_to_day: 0 | 1;
  phase: "off" | "trial" | "on";
  next_run_at: string | null;
}

/** collect_runs 的一行。 */
export interface RunRow {
  run_id: number;
  account_id: string;
  kind: DataKind;
  purpose: "trial" | "scheduled" | "manual" | "full";
  via: CollectVia;
  started_at: string;
  finished_at: string | null;
  outcome: "ok" | "partial" | "failed" | "skipped" | null;
  message: string | null;
}

export const asInterval = (h: number): AutoCollect["intervalHours"] =>
  (COLLECT_INTERVALS as readonly number[]).includes(h) ? (h as AutoCollect["intervalHours"]) : DEFAULT_INTERVAL;

export const asJitter = (p: number): AutoCollect["jitterPercent"] =>
  (COLLECT_JITTERS as readonly number[]).includes(p) ? (p as AutoCollect["jitterPercent"]) : DEFAULT_JITTER;

export interface CollectorOptions {
  now?: () => Date;
  /** 下次采集时间的随机浮动用，返回 [0, 1)；默认 Math.random。 */
  random?: () => number;
}

export function createCollecting(db: DB, worker: WorkerClient, options: CollectorOptions = {}) {
  const now = () => (options.now ?? (() => new Date()))().toISOString();
  const random = options.random ?? Math.random;
  const pending = new Set<Promise<void>>();

  return {
    now,
    /** 走小号池的都在这里排队，各类数据共用一个。 */
    inAltQueue: createPoolQueue(),

    nextRun: (from: string, s: Pick<SettingRow, "interval_hours" | "jitter_percent" | "align_to_day">) =>
      s.align_to_day
        ? alignedRunAt(from, s.interval_hours, s.jitter_percent, random, getSettings(db).timeZone)
        : nextRunAt(from, s.interval_hours, s.jitter_percent, random),

    getSetting: (accountId: string, kind: DataKind): SettingRow =>
      (db
        .prepare("SELECT via, interval_hours, jitter_percent, align_to_day, phase, next_run_at FROM auto_collect WHERE account_id = ? AND kind = ?")
        .get(accountId, kind) as SettingRow | undefined) ?? {
        via: DEFAULT_VIA,
        interval_hours: DEFAULT_INTERVAL,
        jitter_percent: DEFAULT_JITTER,
        align_to_day: 0,
        phase: "off",
        next_run_at: null,
      },

    putSetting(accountId: string, kind: DataKind, s: SettingRow): void {
      db.prepare(
        `INSERT INTO auto_collect (account_id, kind, via, interval_hours, jitter_percent, align_to_day, phase, next_run_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (account_id, kind) DO UPDATE SET via = excluded.via, interval_hours = excluded.interval_hours, jitter_percent = excluded.jitter_percent,
           align_to_day = excluded.align_to_day, phase = excluded.phase, next_run_at = excluded.next_run_at`,
      ).run(accountId, kind, s.via, s.interval_hours, s.jitter_percent, s.align_to_day, s.phase, s.next_run_at);
    },

    /** 记下一次采集开始。某一类专用的那张表由它自己在同一个事务里写。 */
    insertRun: (accountId: string, kind: DataKind, purpose: RunRow["purpose"], via: CollectVia): number =>
      Number(
        db.prepare("INSERT INTO collect_runs (account_id, kind, purpose, via, started_at) VALUES (?, ?, ?, ?, ?)").run(accountId, kind, purpose, via, now())
          .lastInsertRowid,
      ),

    finishRun(runId: number, outcome: NonNullable<RunRow["outcome"]>, message?: string): void {
      db.prepare("UPDATE collect_runs SET finished_at = ?, outcome = ?, message = ? WHERE run_id = ?").run(now(), outcome, message ?? null, runId);
    },

    /** 把这一类没跑完的采集都记为失败（重启后接不上的那些类用）。 */
    failUnfinished(kind: DataKind, message: string): void {
      db.prepare("UPDATE collect_runs SET finished_at = ?, outcome = 'failed', message = ? WHERE kind = ? AND finished_at IS NULL").run(now(), message, kind);
    },

    /** 这个账号有没有正在进行（或在排队）的采集；不给 kind 时看所有类。 */
    running: (accountId: string, kind?: DataKind): boolean =>
      db
        .prepare("SELECT 1 FROM collect_runs WHERE account_id = @accountId AND finished_at IS NULL AND (@kind IS NULL OR kind = @kind) LIMIT 1")
        .get({ accountId, kind: kind ?? null }) !== undefined,

    requireAccount(accountId: string): void {
      if (!accountExists(db, accountId)) throw new CollectorError(404, "not-found", `没有这个账号：${accountId}`);
    },

    /** 停止追踪的账号不能打开自动采集。 */
    requireTracked(accountId: string): void {
      if (!isTracked(db, accountId)) throw new CollectorError(409, "stopped", "这个账号已经停止追踪了，先恢复追踪");
    },

    /** 打开自动采集、或者换池之前：这个池现在能不能用来采这个账号。 */
    async requireSource(accountId: string, via: CollectVia): Promise<void> {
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
    },

    /** 登记一件后台进行的事，settled 等它结束。 */
    track(job: Promise<void>): void {
      pending.add(job);
      void job.finally(() => pending.delete(job));
    },

    async settled(): Promise<void> {
      while (pending.size > 0) await Promise.all([...pending]);
    },
  };
}

export type Collecting = ReturnType<typeof createCollecting>;

/** 每一类数据的采集器要给 collector.ts 的东西。这一类自己的操作（关注的试跑、确认）不在这里。 */
export interface KindCollector {
  /** 服务启动时：上次没跑完的怎么办。 */
  recover(): void;
  /** 到点了，采集一次。排期和“同时只有一次”由 collector.ts 管。 */
  startScheduled(accountId: string, via: CollectVia): void;
  /** 定时器每次调用，在到点的采集开始之后：接着做没做完的（帖子等限流的同步、补档）。 */
  tick?(): void;
  /** 关掉自动采集（停止追踪，或者它用的登录被删了）。 */
  turnOff(accountId: string): void;
  /** 有没有这一类的数据：有就不能直接删账号。 */
  hasData(accountId: string): boolean;
}
