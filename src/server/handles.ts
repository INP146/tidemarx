import type { HandleObservation } from "../shared/api";
import type { DB } from "./db";

// 谁在什么时候被看到用哪个 handle（设计见 docs/architecture.md「handle 是观察记录」）。
// handle 不是身份：一个人会改名，放弃的 handle 会被别人拿走。所以现在的 handle 也从这里得出，别处不另存。
// 每行是连续看到同一个 handle 的一段，只记第一次和最后一次看到的时间；改名发生在前一段的最后和后一段的第一次之间。

interface Row {
  username: string;
  first_seen_at: string;
  last_seen_at: string;
}

/** SQL 表达式：某个用户最近一次被看到时用的 handle。一个人的各段不重叠，所以最晚开始的就是最近的。 */
export const currentHandle = (userIdExpr: string) =>
  `(SELECT ho.username FROM handle_observations ho WHERE ho.user_id = ${userIdExpr} ORDER BY ho.first_seen_at DESC LIMIT 1)`;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * 记下 at 时看到某个用户用 username。可以乱序：以后导入更旧的归档时，补进当时的位置，不影响现在的 handle。
 * 只改了大小写算同一个 handle，写法以最近看到的为准。返回的函数在一个事务里反复调用。
 */
export function handleObserver(db: DB): (userId: string, username: string, at: string) => void {
  const select = db.prepare("SELECT username, first_seen_at, last_seen_at FROM handle_observations WHERE user_id = ? ORDER BY first_seen_at");
  const insert = db.prepare("INSERT INTO handle_observations (user_id, username, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?)");
  const extend = db.prepare("UPDATE handle_observations SET username = ?, last_seen_at = ? WHERE user_id = ? AND first_seen_at = ?");
  const startEarlier = db.prepare("UPDATE handle_observations SET first_seen_at = ? WHERE user_id = ? AND first_seen_at = ?");
  return (userId, username, at) => {
    const rows = select.all(userId) as Row[];
    const before = rows.findLast((r) => r.first_seen_at <= at);
    const after = rows.find((r) => r.first_seen_at > at);
    if (before && at <= before.last_seen_at) {
      // 落在一段中间。同一个 handle 就没有新信息；正好在两端却不同，是同一时刻的两种说法，留着先记下的。
      if (same(before.username, username) || at === before.first_seen_at || at === before.last_seen_at) return;
      // 中间其实改过名又改回来了：只有两端确实看到过，拆成三段。
      extend.run(before.username, before.first_seen_at, userId, before.first_seen_at);
      insert.run(userId, username, at, at);
      insert.run(userId, before.username, before.last_seen_at, before.last_seen_at);
    } else if (before && same(before.username, username)) extend.run(username, at, userId, before.first_seen_at);
    else if (after && same(after.username, username)) startEarlier.run(at, userId, after.first_seen_at);
    else insert.run(userId, username, at, at);
  };
}

/** 一个人被看到用过的 handle，从新到旧。 */
export function handleHistory(db: DB, userId: string): HandleObservation[] {
  return db
    .prepare(
      `SELECT username, first_seen_at AS firstSeenAt, last_seen_at AS lastSeenAt
       FROM handle_observations WHERE user_id = ? ORDER BY first_seen_at DESC`,
    )
    .all(userId) as HandleObservation[];
}

/** 被看到用过这个 handle 的人，不管是不是还在用。 */
export const everUsedHandle = (db: DB, handle: string): string[] =>
  db.prepare("SELECT DISTINCT user_id FROM handle_observations WHERE username = ? COLLATE NOCASE").pluck().all(handle) as string[];

/** 我们记着的他现在的 handle，后来又被看到在别人那里：他多半已经改名，只是还没再看到他。 */
export function handleTakenOver(db: DB, userId: string): boolean {
  const current = handleHistory(db, userId)[0];
  if (!current) return false;
  return (
    db
      .prepare("SELECT 1 FROM handle_observations WHERE username = ? COLLATE NOCASE AND user_id <> ? AND last_seen_at > ? LIMIT 1")
      .get(current.username, userId, current.lastSeenAt) !== undefined
  );
}

/**
 * 这个 handle 现在是谁的（不区分大小写，和 X 一样）：最近一次看到用它的那个人，并且他之后没有改名。
 * 他改了名就是不知道，不退回更早用过它的人：那个人更早就不用了。
 */
export function handleOwner(db: DB, handle: string): string | undefined {
  const last = db
    .prepare("SELECT user_id, username FROM handle_observations WHERE username = ? COLLATE NOCASE ORDER BY last_seen_at DESC LIMIT 1")
    .get(handle) as { user_id: string; username: string } | undefined;
  if (!last) return undefined;
  const now = handleHistory(db, last.user_id)[0]!;
  return same(now.username, last.username) ? last.user_id : undefined;
}
