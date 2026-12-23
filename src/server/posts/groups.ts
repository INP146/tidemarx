import { type CollectVia, DEFAULT_POST_GROUP, POST_GROUP_INTERVALS, type PostGroup } from "../../shared/collector";
import { type Collecting, CollectorError } from "../collecting";
import type { DB } from "../db";
import { nextRunAt } from "../schedule";

// 同步分组：组里的账号匀着轮流同步，这里决定现在轮到谁。设计见 docs/posts.md「同步分组」。
// 每个账号上次什么时候同步的从 collect_runs 得出，不另存；组里下一个什么时候开始存在 post_groups.next_run_at。

/** 两个账号之间的间隔上下随机浮动的百分比，免得成了固定的节拍。 */
const JITTER = 15;

const DEFAULT_INTERVAL: PostGroup["intervalHours"] = 6;
const asInterval = (h: number): PostGroup["intervalHours"] =>
  (POST_GROUP_INTERVALS as readonly number[]).includes(h) ? (h as PostGroup["intervalHours"]) : DEFAULT_INTERVAL;

interface GroupRow {
  group_id: number;
  name: string;
  interval_hours: number;
  next_run_at: string | null;
}

export function createPostGroups(db: DB, { now, random }: Pick<Collecting, "now" | "random">) {
  const find = (groupId: number) => db.prepare("SELECT * FROM post_groups WHERE group_id = ?").get(groupId) as GroupRow | undefined;
  const mustFind = (groupId: number): GroupRow => {
    const g = find(groupId);
    if (!g) throw new CollectorError(404, "no-such-group", "没有这个同步分组，可能已经删掉了");
    return g;
  };

  /** 现在开始一个的话，下一个什么时候开始：周期 ÷ 账号数。 */
  function nextStart(g: GroupRow): string {
    const members = db.prepare("SELECT COUNT(*) FROM post_settings WHERE group_id = ?").pluck().get(g.group_id) as number;
    return nextRunAt(now(), asInterval(g.interval_hours) / Math.max(1, members), JITTER, random);
  }

  const setNext = (groupId: number, at: string) => db.prepare("UPDATE post_groups SET next_run_at = ? WHERE group_id = ?").run(at, groupId);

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

  return {
    /** 没有这个分组时抛错。 */
    check(groupId: number): void {
      mustFind(groupId);
    },

    list: (): PostGroup[] =>
      (db.prepare("SELECT * FROM post_groups ORDER BY group_id <> ?, interval_hours, group_id").all(DEFAULT_POST_GROUP) as GroupRow[]).map((g) => ({
        id: g.group_id,
        name: g.name,
        intervalHours: asInterval(g.interval_hours),
      })),

    /**
     * 轮到谁了，并排好下一个；还没到时间、上一个没做完、或者组里没有能同步的，返回空。
     * 从没同步过的先来，不等间隔；其余取最久没同步的（手动的、失败的也算同步过，所以失败的不会卡在最前面）。
     */
    takeNext(groupId: number): { accountId: string; via: CollectVia } | null {
      const g = find(groupId);
      if (!g || busy(groupId)) return null;
      const next = db
        .prepare(
          `SELECT s.account_id AS accountId, s.via, (SELECT MAX(r.started_at) FROM collect_runs r WHERE r.account_id = s.account_id AND r.kind = 'posts') AS last
           FROM post_settings s
           WHERE s.group_id = ? AND NOT EXISTS (SELECT 1 FROM collect_runs r WHERE r.account_id = s.account_id AND r.kind = 'posts' AND r.finished_at IS NULL)
           ORDER BY last NULLS FIRST, s.account_id LIMIT 1`,
        )
        .get(groupId) as { accountId: string; via: CollectVia; last: string | null } | undefined;
      if (!next || (next.last !== null && g.next_run_at !== null && g.next_run_at > now())) return null;
      setNext(groupId, nextStart(g));
      return { accountId: next.accountId, via: next.via };
    },

    /** 组里多了账号，或者周期改短了：已经排好的下一个太晚时提前。 */
    membersChanged(groupId: number): void {
      const g = mustFind(groupId);
      const next = nextStart(g);
      if (g.next_run_at !== null && next < g.next_run_at) setNext(groupId, next);
    },
  };
}
