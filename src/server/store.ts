import type { ImportResult, SnapshotSource } from "../shared/api";
import type { RelationKind, Snapshot } from "../shared/snapshot";
import type { DB } from "./db";
import { diffLists, type ListDiff } from "./diff";

/** 当前列表：每个人最近一条事件是 follow 的那些，越靠前越晚关注。 */
export function currentList(db: DB, accountId: string, kind: RelationKind): string[] {
  const rows = db
    .prepare(
      `SELECT user_id FROM (
         SELECT user_id, type, seq,
                ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY seq DESC) AS rn
         FROM events WHERE account_id = ? AND kind = ?
       ) WHERE rn = 1 AND type = 'follow'
       ORDER BY seq DESC`,
    )
    .pluck()
    .all(accountId, kind) as string[];
  return rows;
}

export class ImportRejected extends Error {
  constructor(
    readonly code: "not-newer",
    message: string,
  ) {
    super(message);
    this.name = "ImportRejected";
  }
}

const KINDS: readonly RelationKind[] = ["follower", "following"];
const iso = (t: string) => new Date(t).toISOString();
const listOf = (s: Snapshot, kind: RelationKind) => (kind === "follower" ? s.followers : s.following);

/**
 * 导入一次完整快照：和当前列表比对，把变化写成事件。整个过程在一个事务里。
 * 写完后用事件重新算出当前列表，必须和快照逐个、按顺序一致，否则回滚。
 */
export function importSnapshot(db: DB, snapshot: Snapshot, source: SnapshotSource): ImportResult {
  const accountId = snapshot.account.id;
  const takenAt = iso(snapshot.takenAt);

  return db.transaction((): ImportResult => {
    const previousTakenAt =
      (db
        .prepare("SELECT MAX(taken_at) FROM snapshots WHERE account_id = ?")
        .pluck()
        .get(accountId) as string | null) ?? null;
    if (previousTakenAt !== null && takenAt <= previousTakenAt) {
      throw new ImportRejected(
        "not-newer",
        takenAt === previousTakenAt
          ? `这份快照（${takenAt}）已经导入过了`
          : `这份快照（${takenAt}）比已导入的最新快照（${previousTakenAt}）更早，暂不支持补导历史`,
      );
    }

    const diffs = {} as Record<RelationKind, ListDiff>;
    for (const kind of KINDS) diffs[kind] = diffLists(currentList(db, accountId, kind), listOf(snapshot, kind));

    db.prepare(
      `INSERT INTO accounts (account_id, username, display_name) VALUES (?, ?, ?)
       ON CONFLICT (account_id) DO UPDATE SET username = excluded.username, display_name = excluded.display_name`,
    ).run(accountId, snapshot.account.username, snapshot.account.displayName);

    const snapshotId = Number(
      db
        .prepare("INSERT INTO snapshots (account_id, source, taken_at, imported_at) VALUES (?, ?, ?, ?)")
        .run(accountId, source, takenAt, new Date().toISOString()).lastInsertRowid,
    );

    const insertEvent = db.prepare(
      `INSERT INTO events (account_id, kind, user_id, type, not_before, not_after, snapshot_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const result = { snapshotId, baseline: previousTakenAt === null, previousTakenAt } as ImportResult;
    for (const kind of KINDS) {
      const diff = diffs[kind];
      // 先写取关（含“取关后又关注”的那一半），再按从早到晚写关注，seq 随之增大。
      for (const id of [...diff.unfollowed, ...diff.refollowed]) {
        insertEvent.run(accountId, kind, id, "unfollow", previousTakenAt, takenAt, snapshotId);
      }
      for (const id of diff.followed) {
        insertEvent.run(accountId, kind, id, "follow", previousTakenAt, takenAt, snapshotId);
      }

      const expected = listOf(snapshot, kind);
      const actual = currentList(db, accountId, kind);
      if (actual.length !== expected.length || actual.some((id, i) => id !== expected[i])) {
        throw new Error(`内部错误：写入 ${kind} 事件后算出的列表和快照不一致，已回滚`);
      }
      result[kind] = {
        followed: diff.followed.length - diff.refollowed.length,
        unfollowed: diff.unfollowed.length,
        refollowed: diff.refollowed.length,
        total: expected.length,
      };
    }
    return result;
  })();
}
