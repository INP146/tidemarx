import type { BioLink, PeopleSearchPage, ProfilesResponse, UserProfile } from "../shared/api";
import { normalizeHandle } from "../shared/collector";
import type { DB } from "./db";
import { currentHandle, handleObserver, handleOwner } from "./handles";
import { LOOKUP_BATCH, type WorkerClient, type WorkerProfile, WorkerRejected, WorkerUnreachable } from "./worker/worker";

// 用户的资料（名字、头像、简介）。设计见 docs/architecture.md「名字、头像等资料」。
// - 采集时列表接口顺带返回每个人的资料，collector 拿到就存（saveProfiles）。
// - 页面上缺资料的 ID：前端来要，这里去重、排队，一批 LOOKUP_BATCH 个交给 worker 的小号池逐个查。
//   同一时间只有一批在查；这次没查成的（被限流、没有小号、worker 没运行）一段时间内不再排队，
//   翻页再快也不会变成连串请求。
// - 只存最近看到的一份，不参与比对，也不记历史（见 docs/TODO.md）；handle 例外，它的历史在 handles.ts。

/** 资料多久以后算旧了，有人来要时重查一次。采集到的资料每次采集都会刷新，这条主要管只靠归档的账号和取关了的人。 */
export const REFRESH_MS = 30 * 24 * 3600_000;
/** 没查成的 ID 多久以后才再排队。 */
export const RETRY_MS = 10 * 60_000;

interface ProfileRow {
  user_id: string;
  username: string | null;
  display_name: string | null;
  avatar_url: string | null;
  protected: number;
  description: string | null;
  description_links: string | null;
  verified: UserProfile["verified"];
  status: "ok" | "unavailable";
  seen_at: string | null;
  checked_at: string;
  banner_url: string | null;
  location: string | null;
  joined_at: string | null;
  followers_count: number | null;
  following_count: number | null;
  posts_count: number | null;
}

const toProfile = (r: ProfileRow): UserProfile => ({
  userId: r.user_id,
  username: r.username,
  displayName: r.display_name,
  avatarUrl: r.avatar_url,
  protected: r.protected === 1,
  description: r.description,
  descriptionLinks: r.description_links ? (JSON.parse(r.description_links) as BioLink[]) : [],
  verified: r.verified,
  bannerUrl: r.banner_url,
  location: r.location,
  joinedAt: r.joined_at,
  followersCount: r.followers_count,
  followingCount: r.following_count,
  postsCount: r.posts_count,
  status: r.status,
  seenAt: r.seen_at,
  checkedAt: r.checked_at,
});

/** 读资料的 SELECT：handle 从 handle_observations 来。 */
const SELECT = `SELECT p.*, ${currentHandle("p.user_id")} AS username FROM profiles p`;

/**
 * 存一批 at 时看到的完整资料：整份换掉，但不盖掉更晚看到的。handle 不管先后都记进观察记录。
 * 之后又查过、X 上已经没有这个人时，补上资料但仍是“查不到”。
 */
export function saveProfiles(db: DB, profiles: readonly WorkerProfile[], at: string) {
  const seenAt = new Date(at).toISOString();
  const observe = handleObserver(db);
  const upsert = db.prepare(
    `INSERT INTO profiles (user_id, display_name, avatar_url, protected, description, description_links, verified, status, seen_at, checked_at,
       banner_url, location, joined_at, followers_count, following_count, posts_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'ok', ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name,
       avatar_url = excluded.avatar_url, protected = excluded.protected, description = excluded.description,
       description_links = excluded.description_links, verified = excluded.verified,
       status = CASE WHEN status = 'unavailable' AND checked_at > excluded.checked_at THEN status ELSE 'ok' END,
       seen_at = excluded.seen_at, checked_at = MAX(checked_at, excluded.checked_at),
       banner_url = excluded.banner_url, location = excluded.location, joined_at = excluded.joined_at,
       followers_count = excluded.followers_count, following_count = excluded.following_count, posts_count = excluded.posts_count
     WHERE seen_at IS NULL OR seen_at <= excluded.seen_at`,
  );
  db.transaction(() => {
    for (const p of profiles) {
      upsert.run(
        p.id, p.displayName, p.avatarUrl, p.protected ? 1 : 0, p.description, JSON.stringify(p.descriptionLinks), p.verified, seenAt, seenAt,
        p.bannerUrl, p.location, p.joinedAt && new Date(p.joinedAt).toISOString(), p.followersCount, p.followingCount, p.postsCount,
      );
      observe(p.id, p.username, seenAt);
    }
  })();
}

/**
 * 记下 at 时看到的不完整的资料：只有 handle 和名字（归档里的账号自己；以后有帖子里提到的人）。
 * 不算拿到过资料（seen_at 不动），有人要看时照样去查；已有的项目只在它更新时才换，不会被空的盖掉。
 */
export function observePerson(db: DB, person: { id: string; username: string; displayName: string }, at: string): void {
  const seenAt = new Date(at).toISOString();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO profiles (user_id, display_name, status, checked_at) VALUES (?, NULLIF(?, ''), 'ok', ?)
       ON CONFLICT (user_id) DO UPDATE SET
         display_name = COALESCE(CASE WHEN excluded.checked_at > COALESCE(seen_at, checked_at) THEN excluded.display_name END, display_name, excluded.display_name),
         checked_at = CASE WHEN seen_at IS NULL AND status = 'ok' THEN MAX(checked_at, excluded.checked_at) ELSE checked_at END`,
    ).run(person.id, person.displayName, seenAt);
    handleObserver(db)(person.id, person.username, seenAt);
  })();
}

/** 一个人的资料；从没见过为空。 */
export function getProfile(db: DB, userId: string): UserProfile | undefined {
  const row = db.prepare(`${SELECT} WHERE p.user_id = ?`).get(userId) as ProfileRow | undefined;
  return row && toProfile(row);
}

/**
 * 按 handle 找本地的资料：现在用这个 handle 的人（规则见 handleOwner），并且拿到过他的资料、X 上还在。
 * 资料是看到时候的，调用方要把时间告诉用户。
 */
export function profileByHandle(db: DB, handle: string): UserProfile | undefined {
  const id = handleOwner(db, handle);
  const profile = id === undefined ? undefined : getProfile(db, id);
  return profile?.status === "ok" && profile.seenAt !== null ? profile : undefined;
}

/**
 * 按 handle、名字、简介或用户 ID 搜本地的人（字母不分大小写）。越像在找这个人的越靠前：handle 或 ID 完全一样、
 * 曾用的 handle 完全一样、handle 开头一样、名字开头一样、handle 或名字里有、曾用的 handle 里有、只有简介里有；
 * 同一档里被追踪的账号在前，再按 handle。靠曾用的 handle 找到的，说出是哪一个。
 */
export function searchPeople(db: DB, input: string, offset: number, limit: number): Omit<PeopleSearchPage, "offset"> {
  const text = input.trim();
  // 认得粘贴来的主页链接；普通文字不能过 normalizeHandle，它会截掉 /、? 后面的部分。
  const q = /^(https?:\/\/)?(www\.)?(x|twitter)\.com\//i.test(text) ? normalizeHandle(text) : text.replace(/^@/, "");
  if (!q) return { total: 0, items: [] };
  const escaped = q.replace(/[!%_]/g, "!$&");
  const rows = db
    .prepare(
      `WITH people AS (
         SELECT p.user_id AS id, ${currentHandle("p.user_id")} AS username, p.display_name AS name, p.description, a.account_id IS NOT NULL AS tracked
         FROM profiles p LEFT JOIN accounts a ON a.account_id = p.user_id
       ), former AS (
         SELECT o.user_id, o.username, MIN(CASE WHEN o.username = @q COLLATE NOCASE THEN 1 ELSE 5 END) AS rank
         FROM handle_observations o
         WHERE o.username LIKE @any ESCAPE '!' AND o.username <> ${currentHandle("o.user_id")} COLLATE NOCASE
         GROUP BY o.user_id
       ), ranked AS (
         SELECT people.id, people.username, tracked, former.username AS former, COALESCE(former.rank, 9) AS formerRank,
                CASE WHEN id = @q OR people.username = @q COLLATE NOCASE THEN 0
                     WHEN people.username LIKE @prefix ESCAPE '!' THEN 2
                     WHEN name LIKE @prefix ESCAPE '!' THEN 3
                     WHEN people.username LIKE @any ESCAPE '!' OR name LIKE @any ESCAPE '!' THEN 4
                     WHEN description LIKE @any ESCAPE '!' THEN 6 ELSE 9 END AS ownRank
         FROM people LEFT JOIN former ON former.user_id = people.id
       )
       SELECT id, CASE WHEN formerRank < ownRank THEN former END AS formerHandle, COUNT(*) OVER () AS total
       FROM ranked WHERE MIN(ownRank, formerRank) < 9
       ORDER BY MIN(ownRank, formerRank), tracked DESC, username COLLATE NOCASE, id LIMIT @limit OFFSET @offset`,
    )
    .all({ q, prefix: `${escaped}%`, any: `%${escaped}%`, offset, limit }) as { id: string; formerHandle: string | null; total: number }[];
  return { total: rows[0]?.total ?? 0, items: rows.map((r) => ({ userId: r.id, formerHandle: r.formerHandle })) };
}

/** 存了多少人的资料，其中多少 X 上已经查不到（统计页）。只知道 handle 和名字的不算。 */
export function profileStats(db: DB): { total: number; unavailable: number } {
  return db.prepare("SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE status = 'unavailable') AS unavailable FROM profiles WHERE seen_at IS NOT NULL OR status = 'unavailable'").get() as {
    total: number;
    unavailable: number;
  };
}

/** X 上查不到这些人：记下状态和查询时间，保留上次看到的资料。 */
function markUnavailable(db: DB, ids: readonly string[], at: string) {
  const upsert = db.prepare(
    `INSERT INTO profiles (user_id, status, checked_at) VALUES (?, 'unavailable', ?)
     ON CONFLICT (user_id) DO UPDATE SET status = 'unavailable', checked_at = excluded.checked_at`,
  );
  db.transaction(() => {
    for (const id of ids) upsert.run(id, at);
  })();
}

function readProfiles(db: DB, ids: readonly string[]): Map<string, ProfileRow> {
  const rows: ProfileRow[] = [];
  const stmt = (n: number) => db.prepare(`${SELECT} WHERE p.user_id IN (${Array(n).fill("?").join(",")})`);
  // SQLite 的参数个数有上限，分段查。
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    rows.push(...(stmt(part.length).all(...part) as ProfileRow[]));
  }
  return new Map(rows.map((r) => [r.user_id, r]));
}

export interface ProfilesOptions {
  now?: () => Date;
}

export function createProfiles(db: DB, worker: WorkerClient, options: ProfilesOptions = {}) {
  const now = () => (options.now ?? (() => new Date()))();
  const queue = new Set<string>();
  /** 没查成的 ID → 什么时候以后才能再排队（毫秒时间戳）。 */
  const retryAt = new Map<string, number>();
  let running: Promise<void> | null = null;

  /** 只知道 handle 和名字的算没有。details：详情页要的项目缺了也算要查。X 上查不到的人不会因此补上，所以只看还在的，免得每次打开都查。 */
  const needsLookup = (row: ProfileRow | undefined, t: number, details: boolean) =>
    !row || t - Date.parse(row.checked_at) > REFRESH_MS || (row.status === "ok" && (row.seen_at === null || (details && row.followers_count === null)));

  function defer(ids: Iterable<string>, t: number) {
    for (const id of ids) {
      queue.delete(id);
      retryAt.set(id, t + RETRY_MS);
    }
  }

  async function drain() {
    while (queue.size > 0) {
      const batch = [...queue].slice(0, LOOKUP_BATCH);
      let result;
      try {
        result = await worker.lookupUsers(batch);
      } catch (e) {
        if (!(e instanceof WorkerUnreachable || e instanceof WorkerRejected)) throw e;
        // worker 没运行或出错：整个队列都先放着，过一阵有人来要时再排。
        defer([...queue], now().getTime());
        return;
      }
      const at = now().toISOString();
      saveProfiles(db, result.users, at);
      markUnavailable(db, result.missing, at);
      for (const id of [...result.users.map((u) => u.id), ...result.missing]) {
        queue.delete(id);
        retryAt.delete(id);
      }
      if (result.deferred.length > 0) {
        // 所有小号都被限流或失效了（或者根本没有）：剩下的这一轮都不查了。
        defer([...queue], now().getTime());
        return;
      }
      // 防御：worker 漏回了某个 ID，别让它一直占着队列。
      defer(batch.filter((id) => queue.has(id)), now().getTime());
    }
  }

  function kick() {
    if (running || queue.size === 0) return;
    running = drain()
      .catch((e: unknown) => console.error("查资料失败", e))
      .finally(() => {
        running = null;
      });
  }

  return {
    /** 要这些人的资料：返回库里有的，缺的（或旧了的）排队去查。details 见 profilesBodySchema。 */
    get(ids: readonly string[], details = false): ProfilesResponse {
      const unique = [...new Set(ids)];
      const rows = readProfiles(db, unique);
      const t = now().getTime();
      for (const id of unique) {
        if (!needsLookup(rows.get(id), t, details) || queue.has(id)) continue;
        if ((retryAt.get(id) ?? 0) > t) continue;
        retryAt.delete(id);
        queue.add(id);
      }
      kick();
      const profiles: Record<string, UserProfile> = {};
      for (const [id, row] of rows) profiles[id] = toProfile(row);
      return { profiles, pending: unique.filter((id) => queue.has(id)) };
    },

    /** 等正在进行的查询结束（测试用）。 */
    async settled() {
      while (running) await running;
    },
  };
}

export type Profiles = ReturnType<typeof createProfiles>;
