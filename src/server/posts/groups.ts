import { type CollectVia, DEFAULT_POST_GROUP, POST_GROUP_INTERVALS, type PostGroup, type PostGroupBody, type PostGroupProgress, type RoundMember } from "../../shared/collector";
import { type Collecting, CollectorError } from "../collecting";
import type { DB } from "../db";
import { currentHandle } from "../handles";
import { nextRunAt } from "../schedule";

// 同步分组：组里的账号匀着轮流同步，这里决定现在轮到谁。设计见 docs/posts.md「同步分组」。
// 每个账号上次什么时候同步的从 collect_runs 得出，不另存；组里下一个什么时候开始存在 post_groups.next_run_at。

/** 两个账号之间的间隔上下随机浮动的百分比，免得成了固定的节拍。 */
const JITTER = 15;

/** 等得最久的账号超过周期的这么多倍，才算忙不过来（留出随机浮动的余量）。 */
const OVERDUE = 1.25;

const DEFAULT_INTERVAL: PostGroup["intervalHours"] = 6;
const asInterval = (h: number): PostGroup["intervalHours"] =>
  (POST_GROUP_INTERVALS as readonly number[]).includes(h) ? (h as PostGroup["intervalHours"]) : DEFAULT_INTERVAL;

interface GroupRow {
  group_id: number;
  name: string;
  interval_hours: number;
  next_run_at: string | null;
}

/** 组里的一个账号和它最近一次同步（什么目的的都算）；从没同步过的，后几项为空。 */
interface Member {
  accountId: string;
  username: string;
  via: CollectVia;
  last: string | null;
  finished: string | null;
  outcome: "ok" | "partial" | "failed" | "skipped" | null;
}
/** 最近一次还没做完：在拉、在排队，或者在等限流和重试。同一个账号同时只有一次。 */
const isRunning = (m: Member) => m.last !== null && m.finished === null;

export function createPostGroups(db: DB, { now, random }: Pick<Collecting, "now" | "random">) {
  const find = (groupId: number) => db.prepare("SELECT * FROM post_groups WHERE group_id = ?").get(groupId) as GroupRow | undefined;
  const mustFind = (groupId: number): GroupRow => {
    const g = find(groupId);
    if (!g) throw new CollectorError(404, "no-such-group", "没有这个同步分组，可能已经删掉了");
    return g;
  };

  /** 组里的账号，按轮到的先后：从没同步过的最先，其余最久没同步的在前。轮到谁、进度里的“接下来”都照它。 */
  const members = (groupId: number) =>
    db
      .prepare(
        `SELECT s.account_id AS accountId, ${currentHandle("s.account_id")} AS username, s.via, r.started_at AS last, r.finished_at AS finished, r.outcome
         FROM post_settings s LEFT JOIN collect_runs r ON r.run_id = (SELECT MAX(run_id) FROM collect_runs WHERE account_id = s.account_id AND kind = 'posts')
         WHERE s.group_id = ? ORDER BY last NULLS FIRST, s.account_id`,
      )
      .all(groupId) as Member[];

  function toGroup(g: GroupRow, accounts = members(g.group_id)): PostGroup {
    const oldest = accounts.find((m) => m.last !== null)?.last;
    const intervalHours = asInterval(g.interval_hours);
    const waited = oldest ? (Date.parse(now()) - Date.parse(oldest)) / 3600_000 : 0;
    return {
      id: g.group_id,
      name: g.name,
      intervalHours,
      accounts: accounts.length,
      neverSynced: accounts.filter((m) => m.last === null).length,
      overdueHours: waited > intervalHours * OVERDUE ? Math.round(waited) : null,
    };
  }

  /** 各组这一轮什么时候开始的，和看到哪一次采集为止。只是省得每次从头算，丢了重算就有。 */
  const rounds = new Map<number, { start: string | null; seen: number }>();

  /**
   * 这一轮什么时候开始的，从采集记录得出，不另存。总是最久没同步的先轮到，所以定时轮到了一个这一轮已经同步过的账号，
   * 就说明别的都轮过了，新的一轮从它开始。手动的不算开始新的一轮：它不按先后。
   */
  function roundStart(groupId: number): string | null {
    const round = rounds.get(groupId) ?? { start: null, seen: 0 };
    rounds.set(groupId, round);
    const runs = db
      .prepare(
        `SELECT r.run_id AS id, r.started_at AS at, r.purpose = 'scheduled' AS scheduled,
           (SELECT b.started_at FROM collect_runs b WHERE b.account_id = r.account_id AND b.kind = 'posts' AND b.run_id < r.run_id ORDER BY b.run_id DESC LIMIT 1) AS before
         FROM collect_runs r JOIN post_settings s USING (account_id)
         WHERE s.group_id = ? AND r.kind = 'posts' AND r.run_id > ? ORDER BY r.run_id`,
      )
      .all(groupId, round.seen) as { id: number; at: string; scheduled: 0 | 1; before: string | null }[];
    for (const r of runs) {
      if (round.start === null || (r.scheduled && r.before !== null && r.before >= round.start)) round.start = r.at;
      round.seen = r.id;
    }
    return round.start;
  }

  function toProgress(g: GroupRow): PostGroupProgress {
    const accounts = members(g.group_id);
    const startedAt = roundStart(g.group_id);
    // 预计的时间照 takeNext：从没同步过的每分钟（一次 tick）一个，其余的隔 周期 ÷ 账号数；浮动不算。
    const waiting = accounts.filter((m) => !isRunning(m));
    const fresh = waiting.filter((m) => m.last === null).length;
    const at = Date.parse(now());
    const gap = (asInterval(g.interval_hours) * 3600_000) / Math.max(1, accounts.length);
    const first = fresh > 0 ? at + (fresh - 1) * 60_000 + gap : Math.max(at, g.next_run_at === null ? 0 : Date.parse(g.next_run_at));
    const due = (i: number) => new Date(i < fresh ? at + i * 60_000 : first + (i - fresh) * gap).toISOString();

    const about = ({ accountId, username }: Member) => ({ accountId, username });
    // 轮到的先后就是上次同步的先后，所以还没轮到的都在前面，这一轮轮过的都在后面。
    const inRound = (m: Member) => m.last !== null && startedAt !== null && m.last >= startedAt;
    const remaining = waiting.filter((m) => !inRound(m)).map((m, i): RoundMember => ({ ...about(m), state: "remaining", at: due(i) }));
    const done = waiting.filter(inRound).map((m): RoundMember => ({ ...about(m), state: m.outcome === "partial" ? "ok" : (m.outcome ?? "failed"), at: m.last! }));
    const running = accounts.filter(isRunning).map((m): RoundMember => ({ ...about(m), state: "running", at: m.last! }));
    return {
      ...toGroup(g, accounts),
      round: { startedAt, endsAt: remaining.at(-1)?.at ?? null },
      members: [...done, ...running, ...remaining],
      next: waiting[0] ? { ...about(waiting[0]), at: due(0) } : null,
      waitingForPrevious: busy(g.group_id),
    };
  }

  const checkName = (name: string, except: number | null) => {
    if (db.prepare("SELECT 1 FROM post_groups WHERE name = ? AND group_id IS NOT ?").get(name, except)) throw new CollectorError(409, "name-taken", `已经有叫“${name}”的分组了`);
  };

  /** 现在开始一个的话，下一个什么时候开始：周期 ÷ 账号数。 */
  function nextStart(g: GroupRow): string {
    const members = db.prepare("SELECT COUNT(*) FROM post_settings WHERE group_id = ?").pluck().get(g.group_id) as number;
    return nextRunAt(now(), asInterval(g.interval_hours) / Math.max(1, members), JITTER, random);
  }

  const setNext = (groupId: number, at: string) => db.prepare("UPDATE post_groups SET next_run_at = ? WHERE group_id = ?").run(at, groupId);

  /** 组里多了账号，或者周期改短了：已经排好的下一个太晚时提前。 */
  function reschedule(groupId: number): void {
    const g = mustFind(groupId);
    const next = nextStart(g);
    if (g.next_run_at !== null && next < g.next_run_at) setNext(groupId, next);
  }

  /**
   * 上一个还没做完。只看走小号池、没有出过错的定时同步（在等限流的也算：换一个账号一样要等）；
   * 出错后等着重试的、用自己的号的不挡别人。
   */
  const busy = (groupId: number): boolean =>
    db
      .prepare(
        `SELECT 1 FROM collect_runs r JOIN post_runs p USING (run_id) JOIN post_settings s USING (account_id)
         WHERE r.finished_at IS NULL AND r.purpose = 'scheduled' AND r.via = 'alt' AND p.failures = 0 AND s.group_id = ? LIMIT 1`,
      )
      .get(groupId) !== undefined;

  /** 默认分组在最前，其余周期短的在前。 */
  const rows = () => db.prepare("SELECT * FROM post_groups ORDER BY group_id <> ?, interval_hours, group_id").all(DEFAULT_POST_GROUP) as GroupRow[];

  return {
    /** 没有这个分组时抛错。 */
    check(groupId: number): void {
      mustFind(groupId);
    },

    list: (): PostGroup[] => rows().map((g) => toGroup(g)),
    /** 各组这一轮进行到哪了、接下来轮到谁。 */
    progress: (): PostGroupProgress[] => rows().map(toProgress),
    ids: () => db.prepare("SELECT group_id FROM post_groups ORDER BY group_id").pluck().all() as number[],

    create({ name, intervalHours }: PostGroupBody): PostGroup {
      checkName(name, null);
      const { lastInsertRowid } = db.prepare("INSERT INTO post_groups (name, interval_hours) VALUES (?, ?)").run(name, intervalHours);
      return toGroup(mustFind(Number(lastInsertRowid)));
    },

    update(groupId: number, { name, intervalHours }: PostGroupBody): PostGroup {
      mustFind(groupId);
      checkName(name, groupId);
      db.prepare("UPDATE post_groups SET name = ?, interval_hours = ? WHERE group_id = ?").run(name, intervalHours, groupId);
      reschedule(groupId);
      return toGroup(mustFind(groupId));
    },

    /** 删掉分组，里面的账号回到默认分组。 */
    remove(groupId: number): void {
      mustFind(groupId);
      if (groupId === DEFAULT_POST_GROUP) throw new CollectorError(409, "default-group", "默认分组不能删");
      db.transaction(() => {
        db.prepare("UPDATE post_settings SET group_id = ? WHERE group_id = ?").run(DEFAULT_POST_GROUP, groupId);
        db.prepare("DELETE FROM post_groups WHERE group_id = ?").run(groupId);
        reschedule(DEFAULT_POST_GROUP);
      })();
      // 编号以后可能给新的分组用。
      rounds.delete(groupId);
    },

    /**
     * 轮到谁了，并排好下一个；还没到时间、上一个没做完、或者组里没有能同步的，返回空。
     * 从没同步过的先来，不等间隔；其余取最久没同步的（手动的、失败的也算同步过，所以失败的不会卡在最前面）。
     */
    takeNext(groupId: number): { accountId: string; via: CollectVia } | null {
      const g = find(groupId);
      if (!g || busy(groupId)) return null;
      const next = members(groupId).find((m) => !isRunning(m));
      if (!next || (next.last !== null && g.next_run_at !== null && g.next_run_at > now())) return null;
      setNext(groupId, nextStart(g));
      return { accountId: next.accountId, via: next.via };
    },

    reschedule,
  };
}
