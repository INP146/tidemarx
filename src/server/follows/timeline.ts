import { type EventDirection, eventDirectionSchema, type EventType, eventTypeSchema, type FollowBaseline, type FollowEvent, type PersonEventPage } from "../../shared/api";
import type { RelationKind } from "../../shared/snapshot";
import type { DB } from "../db";

// 一个人在全站的关注、取关（详情页的事件时间线，docs/modules.md「事件时间线」）。
//
// follow_events 是按被追踪账号记的：两个账号都被追踪时，“A 关注 B”在 A 的正在关注里记一次，在 B 的关注者里
// 又记一次，两边采集的时间不同，区间也不同。这里在读取时合成一条，不改存下的事件：
// 每个账号的快照和人数仍要由它自己的事件算出来。

/** 换成“谁对谁”之后的一条记录。 */
export interface FollowRecord {
  seq: number;
  /** 是哪个被追踪账号的列表里看到的。 */
  accountId: string;
  from: string;
  to: string;
  type: "follow" | "unfollow";
  /** 空 = 基线，不知道多早。 */
  notBefore: string | null;
  notAfter: string;
}

/** 合并后的一次关注或取关，带上看到它的账号。 */
export interface MergedFollow extends FollowEvent {
  seenBy: string[];
  seq: number;
}

// 时间都是带毫秒的 UTC 字符串，字符串顺序就是时间顺序；空字符串比谁都早，正好当“不知道多早”。
const start = (r: { notBefore: string | null }) => r.notBefore ?? "";
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** 从早到晚。同一次快照里的按写下的先后。 */
const byTime = (a: Timed, b: Timed) => compare(a.notAfter, b.notAfter) || compare(start(a), start(b)) || a.seq - b.seq;
type Timed = Pick<FollowRecord, "notBefore" | "notAfter" | "seq">;

/** 事情发生在 (notBefore, notAfter] 里；精确到时刻的事件（以后的 webhook）两者相同。 */
function overlaps(a: FollowRecord, b: FollowRecord): boolean {
  const from = start(a) > start(b) ? start(a) : start(b);
  const until = a.notAfter < b.notAfter ? a.notAfter : b.notAfter;
  return from < until || (from === until && (a.notBefore === a.notAfter || b.notBefore === b.notAfter));
}

function toMerged(r: FollowRecord, other?: FollowRecord): MergedFollow {
  const notBefore = other && start(other) > start(r) ? other.notBefore : r.notBefore;
  const notAfter = other && other.notAfter < r.notAfter ? other.notAfter : r.notAfter;
  return {
    kind: "follow",
    type: r.type,
    from: r.from,
    to: r.to,
    notBefore,
    notAfter,
    again: false,
    seenBy: other ? [r.accountId, other.accountId] : [r.accountId],
    seq: Math.max(r.seq, other?.seq ?? 0),
  };
}

/**
 * 两边（from 的正在关注、to 的关注者）看到的同一种动作配成对：区间有重叠的算同一件事，一条最多配一条，
 * 有几条可选时取最晚的。同一边的区间互不重叠（一次快照接着一次快照），所以从最晚的开始两边对着走就行：
 * 没有重叠时，较晚的那条和另一边更早的也不会重叠，它只有这一边看到。
 */
function pair(a: FollowRecord[], b: FollowRecord[]): MergedFollow[] {
  const left = a.toSorted(byTime);
  const right = b.toSorted(byTime);
  const out: MergedFollow[] = [];
  while (left.length > 0 && right.length > 0) {
    const [l, r] = [left.at(-1)!, right.at(-1)!];
    if (overlaps(l, r)) out.push(toMerged(left.pop()!, right.pop()!));
    else out.push(toMerged((byTime(l, r) > 0 ? left : right).pop()!));
  }
  for (const r of [...left, ...right]) out.push(toMerged(r));
  return out;
}

/** 合并两边的记录，从新到旧。 */
export function mergeFollows(records: readonly FollowRecord[]): MergedFollow[] {
  const edges = new Map<string, FollowRecord[]>();
  for (const r of records) {
    const key = `${r.from}/${r.to}`;
    const edge = edges.get(key);
    if (edge) edge.push(r);
    else edges.set(key, [r]);
  }
  const merged: MergedFollow[] = [];
  for (const edge of edges.values()) {
    const events = (["follow", "unfollow"] as const)
      .flatMap((type) => {
        const same = edge.filter((r) => r.type === type);
        return pair(same.filter((r) => r.accountId === r.from), same.filter((r) => r.accountId !== r.from));
      })
      .sort(byTime);
    let unfollowed = false;
    for (const e of events) {
      if (e.type === "unfollow") unfollowed = true;
      else e.again = unfollowed;
    }
    merged.push(...events);
  }
  return merged.sort((a, b) => byTime(b, a));
}

interface EventRow {
  seq: number;
  account_id: string;
  kind: RelationKind;
  user_id: string;
  type: "follow" | "unfollow";
  not_before: string | null;
  not_after: string;
}

/**
 * 和这个人有关的关注、取关，从新到旧。给了 other 时只要这两个人之间的（两边的记录都算，不只是其中一个的）。
 *
 * 这个人自己被追踪时，他的第一次快照合成一条 follow-baseline，不逐个列出那时已有的人；只看两个人之间时照常列出。
 */
export function followTimeline(db: DB, userId: string, other?: string): (FollowEvent | FollowBaseline)[] {
  const columns = "seq, account_id, kind, user_id, type, not_before, not_after";
  const rows = (
    other === undefined
      ? // 自己的基线可能有几万人，只取可能要合并的：对方也被追踪。
        db
          .prepare(
            `SELECT ${columns} FROM follow_events
             WHERE account_id = @me AND (not_before IS NOT NULL OR user_id IN (SELECT account_id FROM accounts))
             UNION SELECT ${columns} FROM follow_events WHERE user_id = @me`,
          )
          .all({ me: userId })
      : db
          .prepare(
            `SELECT ${columns} FROM follow_events
             WHERE (account_id = @me AND user_id = @other) OR (account_id = @other AND user_id = @me)`,
          )
          .all({ me: userId, other })
  ) as EventRow[];
  const merged = mergeFollows(
    rows.map((r) => ({
      seq: r.seq,
      accountId: r.account_id,
      from: r.kind === "follower" ? r.user_id : r.account_id,
      to: r.kind === "follower" ? r.account_id : r.user_id,
      type: r.type,
      notBefore: r.not_before,
      notAfter: r.not_after,
    })),
  );
  // 合并后仍不知道多早的，如果他自己的第一次快照里就有，已经算在那一条里了。
  const folded = (e: MergedFollow) => other === undefined && e.notBefore === null && e.seenBy.includes(userId);
  const events: (FollowEvent | FollowBaseline)[] = merged.filter((e) => !folded(e)).map(({ seenBy: _, seq: __, ...e }) => e);
  const baseline = other === undefined ? readBaseline(db, userId) : undefined;
  if (baseline) {
    const at = events.findIndex((e) => timeOf(e) < baseline.takenAt);
    events.splice(at === -1 ? events.length : at, 0, baseline);
  }
  return events;
}

const typeOf = (e: FollowEvent | FollowBaseline): EventType =>
  e.kind === "follow-baseline" ? "baseline" : e.type === "unfollow" ? "unfollowed" : e.notBefore === null ? "baseline" : e.again ? "refollowed" : "followed";

/** 按方向和类型筛选一个人的事件（不给 = 不限），并数出筛选菜单上每个选项的条数（含义见 PersonEventPage）。 */
export function filterTimeline<E extends FollowEvent | FollowBaseline>(
  events: readonly E[],
  userId: string,
  filter: { direction?: readonly EventDirection[]; type?: readonly EventType[] },
): { items: E[]; counts: PersonEventPage["counts"] } {
  const directions = filter.direction ?? eventDirectionSchema.options;
  const types = filter.type ?? eventTypeSchema.options;
  const counts: PersonEventPage["counts"] = { all: events.length, direction: { out: 0, in: 0 }, type: { followed: 0, unfollowed: 0, refollowed: 0, baseline: 0 } };
  const items = events.filter((e) => {
    const type = typeOf(e);
    const own: readonly EventDirection[] = e.kind === "follow-baseline" ? ["out", "in"] : [e.from === userId ? "out" : "in"];
    const directionOk = own.some((d) => directions.includes(d));
    const typeOk = types.includes(type);
    if (typeOk) for (const d of own) counts.direction[d]++;
    if (directionOk) counts.type[type]++;
    return directionOk && typeOk;
  });
  return { items, counts };
}

const timeOf = (e: FollowEvent | FollowBaseline) => (e.kind === "follow" ? e.notAfter : e.takenAt);

/** 一个账号的第一次快照：当时两份名单各有多少人。没有快照为空。 */
function readBaseline(db: DB, accountId: string): FollowBaseline | undefined {
  const row = db
    .prepare(
      `SELECT s.taken_at AS takenAt,
              COUNT(*) FILTER (WHERE e.kind = 'follower') AS followers,
              COUNT(*) FILTER (WHERE e.kind = 'following') AS following
       FROM (SELECT snapshot_id, taken_at FROM follow_snapshots WHERE account_id = @id ORDER BY taken_at LIMIT 1) s
       LEFT JOIN follow_events e ON e.account_id = @id AND e.snapshot_id = s.snapshot_id
       GROUP BY s.snapshot_id`,
    )
    .get({ id: accountId }) as Omit<FollowBaseline, "kind" | "accountId"> | undefined;
  return row && { kind: "follow-baseline", accountId, ...row };
}

/** 有没有和这个人有关的关注记录（含基线）。 */
export function hasFollowEvents(db: DB, userId: string): boolean {
  return db.prepare("SELECT EXISTS (SELECT 1 FROM follow_events WHERE user_id = @id) OR EXISTS (SELECT 1 FROM follow_snapshots WHERE account_id = @id)").pluck().get({ id: userId }) === 1;
}
