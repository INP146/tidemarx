import type {
  AccountSummary,
  FollowNotice,
  ImportResult,
  KindChanges,
  KindCheck,
  RelationEntry,
  RelationState,
  SiteStats,
  SnapshotChanges,
  SnapshotCheck,
  SnapshotSource,
} from "../../shared/api";
import type { RelationKind, Snapshot } from "../../shared/snapshot";
import { saveAccount, setStoppedAt } from "../accounts";
import type { DB } from "../db";
import { observePerson } from "../profiles";
import { diffLists, type ListDiff } from "./diff";

/**
 * 当前列表，带上每个人最近一次关注的时间区间。越靠前越晚关注。
 * 给了 until 时是那一刻的列表：只重放那时及以前的快照写下的事件（不属于快照的事件按 not_after 算）。
 */
export function currentEntries(db: DB, accountId: string, kind: RelationKind, until?: string): RelationEntry[] {
  const rows = db
    .prepare(
      `SELECT user_id, not_before, not_after FROM (
         SELECT user_id, type, seq, not_before, not_after,
                ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY seq DESC) AS rn
         FROM follow_events
         WHERE account_id = @account AND kind = @kind AND (
           @until IS NULL
           OR snapshot_id IN (SELECT snapshot_id FROM follow_snapshots WHERE account_id = @account AND taken_at <= @until)
           OR (snapshot_id IS NULL AND not_after <= @until)
         )
       ) WHERE rn = 1 AND type = 'follow'
       ORDER BY seq DESC`,
    )
    .all({ account: accountId, kind, until: until ?? null }) as { user_id: string; not_before: string | null; not_after: string }[];
  return rows.map((r) => ({ userId: r.user_id, notBefore: r.not_before, notAfter: r.not_after }));
}

/**
 * 互关：当前同时在 follower 和 following 里的人。时间区间取两边较晚的那次关注（成为互关的时候），
 * 越晚成为互关越靠前；同一次快照里两边都关注的，按 follower 列表的顺序。
 */
export function mutualEntries(db: DB, accountId: string): RelationEntry[] {
  const following = new Map(currentEntries(db, accountId, "following").map((e) => [e.userId, e]));
  const rows: RelationEntry[] = [];
  for (const f of currentEntries(db, accountId, "follower")) {
    const g = following.get(f.userId);
    if (g) rows.push(Date.parse(g.notAfter) > Date.parse(f.notAfter) ? g : f);
  }
  // sort 是稳定的：notAfter 相同的保持 follower 的顺序。
  return rows.sort((a, b) => Date.parse(b.notAfter) - Date.parse(a.notAfter));
}

/**
 * 出现过的人：在 follower 或 following 里出现过的所有人（包括后来已经不在的），时间区间取第一次出现
 * （两种关系里最早的一条事件），越晚第一次出现越靠前；同一次快照里的按事件的先后（即列表顺序）。
 */
export function seenEntries(db: DB, accountId: string): RelationEntry[] {
  const rows = db
    .prepare(
      `SELECT user_id, not_before, not_after FROM (
         SELECT user_id, seq, not_before, not_after,
                ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY seq) AS rn
         FROM follow_events WHERE account_id = ?
       ) WHERE rn = 1
       ORDER BY seq DESC`,
    )
    .all(accountId) as { user_id: string; not_before: string | null; not_after: string }[];
  return rows.map((r) => ({ userId: r.user_id, notBefore: r.not_before, notAfter: r.not_after }));
}

/** 出现过的人的关系状态：过去有过的（每次快照之后看一次，含现在）和现在的。 */
export interface SeenState {
  past: Set<RelationState>;
  now: RelationState;
}

const stateOf = (s: Record<RelationKind, boolean>): RelationState =>
  s.follower && s.following ? "mutual" : s.follower ? "follower" : s.following ? "following" : "none";

/**
 * 按 seq 重放全部事件，算出每个出现过的人有过哪些关系状态。同一次快照里的事件一起算完再看状态
 * （基线先写 follower 再写 following，逐条看会把互关的人误记成“只关注我”）；不属于快照的事件逐条看。
 */
export function seenStates(db: DB, accountId: string): Map<string, SeenState> {
  const events = db
    .prepare("SELECT snapshot_id, kind, user_id, type FROM follow_events WHERE account_id = ? ORDER BY seq")
    .all(accountId) as { snapshot_id: number | null; kind: RelationKind; user_id: string; type: "follow" | "unfollow" }[];
  const current = new Map<string, Record<RelationKind, boolean>>();
  const result = new Map<string, SeenState>();
  let group: number | null = null;
  const touched = new Set<string>();
  const flush = () => {
    for (const id of touched) {
      const now = stateOf(current.get(id)!);
      const seen = result.get(id);
      if (seen) {
        seen.past.add(now);
        seen.now = now;
      } else result.set(id, { past: new Set([now]), now });
    }
    touched.clear();
  };
  for (const e of events) {
    if (e.snapshot_id === null || e.snapshot_id !== group) flush();
    group = e.snapshot_id;
    const state = current.get(e.user_id) ?? { follower: false, following: false };
    current.set(e.user_id, state);
    state[e.kind] = e.type === "follow";
    touched.add(e.user_id);
  }
  flush();
  return result;
}

/** 当前列表（给了 until 时是那一刻的）：每个人最近一条事件是 follow 的那些，越靠前越晚关注。 */
export function currentList(db: DB, accountId: string, kind: RelationKind, until?: string): string[] {
  return currentEntries(db, accountId, kind, until).map((e) => e.userId);
}

export class ImportRejected extends Error {
  constructor(
    /** not-newer：时间不比最新快照晚（导入）；duplicate：同一时刻已经有快照；before-first：比第一次快照还早，没法核对。 */
    readonly code: "not-newer" | "duplicate" | "before-first",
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
 * 导入一次完整快照：和当前列表比对（只看谁在谁不在，见 diff.ts），把变化写成事件。整个过程在一个事务里。
 * 写完后用事件重新算出当前列表，必须和快照的人一致，否则回滚。顺序不核对：没变过的人留在原来的位置，
 * 新关注的按快照里的先后排在最上面，和 X 的顺序大体一致，但不保证逐个相同。
 */
export function importSnapshot(db: DB, snapshot: Snapshot, source: SnapshotSource): SnapshotChanges {
  const accountId = snapshot.account.id;
  const takenAt = iso(snapshot.takenAt);

  return db.transaction((): SnapshotChanges => {
    const previousTakenAt =
      (db
        .prepare("SELECT MAX(taken_at) FROM follow_snapshots WHERE account_id = ?")
        .pluck()
        .get(accountId) as string | null) ?? null;
    if (previousTakenAt !== null && takenAt <= previousTakenAt) {
      throw takenAt === previousTakenAt
        ? new ImportRejected("duplicate", `这份快照（${takenAt}）已经导入过了`)
        : new ImportRejected("not-newer", `这份快照（${takenAt}）比已导入的最新快照（${previousTakenAt}）更早`);
    }

    const diffs = {} as Record<RelationKind, ListDiff>;
    for (const kind of KINDS) diffs[kind] = diffLists(currentList(db, accountId, kind), listOf(snapshot, kind));

    const importedAt = new Date().toISOString();
    saveAccount(db, accountId, importedAt);
    observePerson(db, snapshot.account, takenAt);

    const snapshotId = Number(
      db
        .prepare("INSERT INTO follow_snapshots (account_id, source, taken_at, imported_at) VALUES (?, ?, ?, ?)")
        .run(accountId, source, takenAt, importedAt).lastInsertRowid,
    );

    const insertEvent = db.prepare(
      `INSERT INTO follow_events (account_id, kind, user_id, type, not_before, not_after, snapshot_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const kind of KINDS) {
      const diff = diffs[kind];
      // 先写取关，再按从早到晚写关注，seq 随之增大。
      for (const id of diff.unfollowed) {
        insertEvent.run(accountId, kind, id, "unfollow", previousTakenAt, takenAt, snapshotId);
      }
      for (const id of diff.followed) {
        insertEvent.run(accountId, kind, id, "follow", previousTakenAt, takenAt, snapshotId);
      }

      const expected = new Set(listOf(snapshot, kind));
      const actual = currentList(db, accountId, kind);
      if (actual.length !== expected.size || actual.some((id) => !expected.has(id))) {
        throw new Error(`内部错误：写入 ${kind} 事件后算出的列表和快照不一致，已回滚`);
      }
    }
    // 返回值和时间线用同一个函数从事件算出，不用 diff 的结果另算一份。
    return snapshotChanges(db, accountId, snapshotId)!;
  })();
}

/**
 * 浏览器上传的归档：比最新快照新就照常导入；更早的（开了频繁采集后，归档下载下来时总比最新的采集早）
 * 只拿来核对，不写事件，但记下账号当时的 handle。停止追踪的账号导入了新归档，就是又开始追踪。
 * 见 docs/architecture.md「多个数据源混用」。
 */
export function importOrCheck(db: DB, snapshot: Snapshot, source: SnapshotSource): ImportResult {
  const accountId = snapshot.account.id;
  const takenAt = iso(snapshot.takenAt);
  const latest = db.prepare("SELECT MAX(taken_at) FROM follow_snapshots WHERE account_id = ?").pluck().get(accountId) as string | null;
  return db.transaction((): ImportResult => {
    if (latest === null || takenAt > latest) {
      const changes = importSnapshot(db, snapshot, source);
      setStoppedAt(db, accountId, null);
      return { outcome: "imported", changes };
    }
    const check = checkSnapshot(db, snapshot);
    observePerson(db, snapshot.account, takenAt);
    return { outcome: "checked", check };
  })();
}

/**
 * 核对一份比最新快照更早的快照，不写任何东西。取它前后两次快照时的列表（重放事件得出）：
 * 两次之间关系没变过的人，这份快照里必须都有；变过的人（后一次快照写下了事件的）
 * 在不在都说得通，只要求他出现在前后至少一份列表里。
 */
export function checkSnapshot(db: DB, snapshot: Snapshot): SnapshotCheck {
  const accountId = snapshot.account.id;
  const takenAt = iso(snapshot.takenAt);
  const at = (op: "<" | ">" | "=") =>
    db
      .prepare(
        `SELECT snapshot_id AS id, taken_at AS takenAt FROM follow_snapshots WHERE account_id = ? AND taken_at ${op} ?
         ORDER BY taken_at ${op === ">" ? "ASC" : "DESC"} LIMIT 1`,
      )
      .get(accountId, takenAt) as { id: number; takenAt: string } | undefined;
  if (at("=")) throw new ImportRejected("duplicate", `这份快照（${takenAt}）已经导入过了`);
  const previous = at("<");
  const next = at(">");
  if (!next) throw new Error("内部错误：核对的快照不比最新快照早");
  if (!previous) {
    throw new ImportRejected("before-first", `这份快照（${takenAt}）比这个账号的第一次快照（${next.takenAt}）还早，没有更早的记录可以核对`);
  }

  const changedRows = db
    .prepare("SELECT DISTINCT kind, user_id FROM follow_events WHERE snapshot_id = ?")
    .all(next.id) as { kind: RelationKind; user_id: string }[];
  const check = (kind: RelationKind): KindCheck => {
    const changed = new Set(changedRows.filter((r) => r.kind === kind).map((r) => r.user_id));
    const before = new Set(currentList(db, accountId, kind, previous.takenAt));
    const after = currentList(db, accountId, kind, next.takenAt);
    const afterSet = new Set(after);
    const got = listOf(snapshot, kind);
    const gotSet = new Set(got);
    // 没变过的人在前后两份列表里一样。
    const steady = after.filter((id) => !changed.has(id));
    return {
      total: got.length,
      compared: steady.length,
      changed: changed.size,
      missing: steady.filter((id) => !gotSet.has(id)),
      extra: got.filter((id) => !before.has(id) && !afterSet.has(id)),
    };
  };
  const follower = check("follower");
  const following = check("following");
  const ok = (c: KindCheck) => c.missing.length === 0 && c.extra.length === 0;
  return {
    takenAt,
    previousTakenAt: previous.takenAt,
    nextTakenAt: next.takenAt,
    consistent: ok(follower) && ok(following),
    follower,
    following,
  };
}

class Rollback extends Error {}

/**
 * 只比对不写入（试跑用）：在事务里照常导入，算出变化后整体回滚。
 * 和 importSnapshot 走同一条代码路径，比对结果不另算一份。
 */
export function previewSnapshot(db: DB, snapshot: Snapshot, source: SnapshotSource): SnapshotChanges {
  let changes: SnapshotChanges | undefined;
  try {
    db.transaction(() => {
      changes = importSnapshot(db, snapshot, source);
      throw new Rollback();
    })();
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return changes!;
}

// ---- 只读查询 ----

interface SnapshotRow {
  snapshot_id: number;
  source: string;
  taken_at: string;
  previous_taken_at: string | null;
  follower_total: number;
  following_total: number;
}

/**
 * 账号的全部快照，从新到旧，带上每次快照之后的人数（按快照顺序累加事件的净变化）。
 * 现在的事件都来自快照；以后有不属于任何快照的事件（webhook）时，人数的算法要重新考虑。
 */
function snapshotRows(db: DB, accountId: string): SnapshotRow[] {
  return db
    .prepare(
      `WITH net AS (
         SELECT snapshot_id,
                SUM(IIF(kind = 'follower', IIF(type = 'follow', 1, -1), 0)) AS follower_net,
                SUM(IIF(kind = 'following', IIF(type = 'follow', 1, -1), 0)) AS following_net
         FROM follow_events WHERE account_id = @account AND snapshot_id IS NOT NULL
         GROUP BY snapshot_id
       )
       SELECT s.snapshot_id, s.source, s.taken_at,
              LAG(s.taken_at) OVER (ORDER BY s.taken_at) AS previous_taken_at,
              SUM(COALESCE(n.follower_net, 0)) OVER w AS follower_total,
              SUM(COALESCE(n.following_net, 0)) OVER w AS following_total
       FROM follow_snapshots s LEFT JOIN net n USING (snapshot_id)
       WHERE s.account_id = @account
       WINDOW w AS (ORDER BY s.taken_at ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
       ORDER BY s.taken_at DESC`,
    )
    .all({ account: accountId }) as SnapshotRow[];
}

const emptyChanges = (total: number): KindChanges => ({ total, followed: [], unfollowed: [], refollowed: [], mutual: [] });

/** 把快照行和它们写下的事件拼成 SnapshotChanges。基线不列出 ID（就是整个列表）。 */
function withChanges(db: DB, accountId: string, rows: SnapshotRow[]): SnapshotChanges[] {
  const result = rows.map(
    (r): SnapshotChanges => ({
      snapshotId: r.snapshot_id,
      source: r.source,
      takenAt: r.taken_at,
      previousTakenAt: r.previous_taken_at,
      baseline: r.previous_taken_at === null,
      follower: emptyChanges(r.follower_total),
      following: emptyChanges(r.following_total),
    }),
  );
  const byId = new Map(result.filter((s) => !s.baseline).map((s) => [s.snapshotId, s]));
  if (byId.size === 0) return result;

  // 一条 follow 之前这种关系里已经有过这个人的事件（关注只在他不在列表里时写，所以之前一定取关过），
  // 就是“取关后又关注”；否则是新关注。
  const events = db
    .prepare(
      `SELECT e.snapshot_id, e.kind, e.user_id, e.type,
              EXISTS (SELECT 1 FROM follow_events p
                      WHERE p.account_id = e.account_id AND p.kind = e.kind AND p.user_id = e.user_id AND p.seq < e.seq) AS seen
       FROM follow_events e
       WHERE e.account_id = ? AND e.snapshot_id IN (SELECT value FROM json_each(?))
       ORDER BY e.seq`,
    )
    .all(accountId, JSON.stringify([...byId.keys()])) as {
    snapshot_id: number;
    kind: RelationKind;
    user_id: string;
    type: "follow" | "unfollow";
    seen: 0 | 1;
  }[];

  for (const e of events) {
    const c = byId.get(e.snapshot_id)![e.kind];
    // 按 seq 从小到大遍历，unshift 后越靠前越晚关注。
    if (e.type === "unfollow") c.unfollowed.push(e.user_id);
    else if (e.seen) c.refollowed.unshift(e.user_id);
    else c.followed.unshift(e.user_id);
  }
  markMutual(db, accountId, byId);
  return result;
}

const OTHER: Record<RelationKind, RelationKind> = { follower: "following", following: "follower" };

/**
 * 填上每次快照的 mutual：把变化涉及的人的全部事件按 seq 重放一遍，记下每次快照之前和之后两种关系各在不在。
 * 快照只能按时间顺序导入，每次快照写下的事件 seq 都比更早的快照大，所以 seq 的顺序就是时间顺序。
 */
function markMutual(db: DB, accountId: string, byId: Map<number, SnapshotChanges>) {
  const events = db
    .prepare(
      `SELECT snapshot_id, kind, user_id, type FROM follow_events
       WHERE account_id = @account AND user_id IN (
         SELECT user_id FROM follow_events WHERE account_id = @account AND snapshot_id IN (SELECT value FROM json_each(@ids))
       )
       ORDER BY seq`,
    )
    .all({ account: accountId, ids: JSON.stringify([...byId.keys()]) }) as {
    snapshot_id: number | null;
    kind: RelationKind;
    user_id: string;
    type: "follow" | "unfollow";
  }[];

  type State = Record<RelationKind, boolean>;
  const current = new Map<string, State>();
  const before = new Map<string, State>();
  const after = new Map<string, State>();
  for (const e of events) {
    const state = current.get(e.user_id) ?? { follower: false, following: false };
    current.set(e.user_id, state);
    const key = `${e.snapshot_id}/${e.user_id}`;
    const tracked = e.snapshot_id !== null && byId.has(e.snapshot_id);
    if (tracked && !before.has(key)) before.set(key, { ...state });
    state[e.kind] = e.type === "follow";
    if (tracked) after.set(key, { ...state });
  }

  for (const s of byId.values()) {
    for (const kind of KINDS) {
      const c = s[kind];
      const other = OTHER[kind];
      const was = (id: string) => before.get(`${s.snapshotId}/${id}`)![other];
      const is = (id: string) => after.get(`${s.snapshotId}/${id}`)![other];
      c.mutual = [...c.followed.filter(is), ...c.refollowed.filter(is), ...c.unfollowed.filter(was)];
    }
  }
}

/** 账号的全部快照及其变化，从新到旧。 */
export function listSnapshots(db: DB, accountId: string): SnapshotChanges[] {
  return withChanges(db, accountId, snapshotRows(db, accountId));
}

/** 某一次快照的变化；不存在时为 undefined。 */
export function snapshotChanges(db: DB, accountId: string, snapshotId: number): SnapshotChanges | undefined {
  const rows = snapshotRows(db, accountId).filter((r) => r.snapshot_id === snapshotId);
  return withChanges(db, accountId, rows)[0];
}

/** 账号的关注概况：几次快照、最近一次的时间和人数。还没有快照时是 0 次。 */
export function followSummary(db: DB, accountId: string): Pick<AccountSummary, "snapshots" | "lastTakenAt" | "followers" | "following"> {
  const rows = snapshotRows(db, accountId);
  const latest = rows[0];
  return { snapshots: rows.length, lastTakenAt: latest?.taken_at ?? null, followers: latest?.follower_total ?? 0, following: latest?.following_total ?? 0 };
}

export function hasSnapshots(db: DB, accountId: string): boolean {
  return db.prepare("SELECT 1 FROM follow_snapshots WHERE account_id = ? LIMIT 1").get(accountId) !== undefined;
}

/** 全部账号一共有几次快照（/api/health 用）。 */
export const countSnapshots = (db: DB) => db.prepare("SELECT COUNT(*) FROM follow_snapshots").pluck().get() as number;

/** 全站的关注数据有多少（统计页）。变化不含基线；两个被追踪账号各记了一次的算两条，和各账号的变化页对得上。 */
export function followStats(db: DB): SiteStats["follows"] {
  return db
    .prepare(
      `SELECT (SELECT COUNT(DISTINCT account_id) FROM follow_snapshots) AS accounts,
              (SELECT COUNT(*) FROM follow_snapshots) AS snapshots,
              (SELECT COUNT(DISTINCT user_id) FROM follow_events) AS people,
              COUNT(*) FILTER (WHERE type = 'follow') AS followed,
              COUNT(*) FILTER (WHERE type = 'unfollow') AS unfollowed
       FROM follow_events WHERE not_before IS NOT NULL`,
    )
    .get() as SiteStats["follows"];
}

/**
 * 全站有变化的快照，从新到旧，每次一条，只给人数（通知页）。基线不算；人数取自事件，和变化页同一份数据。
 */
export function followNotices(db: DB): FollowNotice[] {
  const count = (kind: RelationKind, type: "follow" | "unfollow") => `COUNT(*) FILTER (WHERE e.kind = '${kind}' AND e.type = '${type}')`;
  const rows = db
    .prepare(
      `SELECT s.account_id AS accountId, s.snapshot_id AS snapshotId, s.previousSnapshotId, s.taken_at AS takenAt, s.previousTakenAt,
              ${count("follower", "follow")} AS followerUp, ${count("follower", "unfollow")} AS followerDown,
              ${count("following", "follow")} AS followingUp, ${count("following", "unfollow")} AS followingDown
       FROM follow_events e JOIN (
         SELECT snapshot_id, account_id, taken_at,
                LAG(snapshot_id) OVER w AS previousSnapshotId, LAG(taken_at) OVER w AS previousTakenAt
         FROM follow_snapshots WINDOW w AS (PARTITION BY account_id ORDER BY taken_at)
       ) s ON s.snapshot_id = e.snapshot_id
       WHERE e.not_before IS NOT NULL AND s.previousSnapshotId IS NOT NULL
       GROUP BY s.snapshot_id ORDER BY s.taken_at DESC, s.snapshot_id DESC`,
    )
    .all() as (Omit<FollowNotice, "kind" | "follower" | "following"> & Record<"followerUp" | "followerDown" | "followingUp" | "followingDown", number>)[];
  return rows.map(({ followerUp, followerDown, followingUp, followingDown, ...r }) => ({
    kind: "follow-changes",
    ...r,
    follower: { gained: followerUp, lost: followerDown },
    following: { gained: followingUp, lost: followingDown },
  }));
}
