// 数据夹具：用某个版本的代码、走真实的代码路径写出的一份 data/（规则见 docs/data-versioning.md“兜底检查”）。
//
// 每个已发布版本在它的 tag 上由 post-release 生成一份，放在 fixtures/<版本>/，之后不再改：
//   tidemarx.sqlite      网页的库（这里的 writeFixture 写）
//   facts.json           用当时的代码读出来的几项读数（readFacts）
//   worker/              worker.db 和 twscrape 的账号库（collector/tests/test_fixture.py 写，假 cookie）
//   worker-logins.json   当时登记的采集账号
// fixtures.test.ts 把每个夹具迁移到当前版本，核对结构和按当前表结构新建的一致、现行代码读出来的和 facts.json 一样。
//
// 数据是合成的，ID 一眼能看出是编的；覆盖每一张表，以后的迁移步骤才能在真实形状的数据上跑到。
import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { listAccounts } from "../../accountSummary";
import { createApi } from "../../app";
import { createAuth, hashPassword } from "../../auth";
import { createCollector } from "../../collector";
import { DEFAULT_POST_GROUP } from "../../../shared/collector";
import { compareDataVersions } from "../chain";
import { type DB, openDatabase } from "../../db";
import { currentList, importSnapshot, listSnapshots } from "../../follows/store";
import { createProfiles, getProfile, saveProfiles } from "../../profiles";
import { getSettings, setTimeZone } from "../../settings";
import { altLogin, FakeWorker } from "../../worker/testing/fakeWorker";
import type { CollectResult, WorkerPost, WorkerProfile } from "../../worker/worker";

export const FIXTURES_DIR = path.join(import.meta.dirname, "..", "fixtures");
export const FIXTURE_DB = "tidemarx.sqlite";
export const FACTS_FILE = "facts.json";
export const WORKER_DIR = "worker";
export const WORKER_LOGINS_FILE = "worker-logins.json";
/** 夹具里网页的登录密码。哈希用小参数，测试里验证得快（参数写在哈希里）。 */
export const FIXTURE_PASSWORD = "fixture-password";

const ME = "1800000000000000001";
const PUBLIC = "1800000000000000002";
const ALT = "1800000000000000900";
const u = (n: number) => `18000000000000${String(n).padStart(5, "0")}`;

/** 一个 data/ 目录里的文件位置（和 paths.ts 的布局一致）。 */
export function dataFiles(dataDir: string) {
  return { db: path.join(dataDir, FIXTURE_DB), workerDb: path.join(dataDir, WORKER_DIR, "worker.db"), backups: path.join(dataDir, "backups") };
}

const profile = (id: string, username: string, extra: Partial<WorkerProfile> = {}): WorkerProfile => ({
  id,
  username,
  displayName: username.replace(/_/g, " "),
  avatarUrl: `https://pbs.twimg.com/profile_images/${id}/a_normal.jpg`,
  protected: false,
  description: "",
  descriptionLinks: [],
  verified: null,
  bannerUrl: `https://pbs.twimg.com/profile_banners/${id}/1700000000`,
  location: "Fixture City",
  joinedAt: "2020-01-02T00:00:00Z",
  followersCount: 12,
  followingCount: 34,
  postsCount: 56,
  ...extra,
});

/** 用这份代码在 dataDir 里写出网页的库和 facts.json。 */
export async function writeFixture(dataDir: string): Promise<void> {
  fs.mkdirSync(dataDir, { recursive: true });
  let clock = new Date("2026-03-01T00:00:00.000Z");
  const now = () => clock;
  const db = openDatabase(dataFiles(dataDir), { now });
  try {
    const worker = new FakeWorker();
    const collector = createCollector(db, worker, { now, random: () => 0.5 });
    const profiles = createProfiles(db, worker);
    const auth = createAuth(db, { secureCookie: "never", now });

    setTimeZone(db, "Asia/Tokyo");
    auth.setPasswordHash(await hashPassword(FIXTURE_PASSWORD, { N: 2 ** 10, r: 8, p: 1 }));
    const api = new Hono().route("/api", createApi(db, collector, profiles, auth));
    const login = await api.request("/api/auth/login", {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin", "content-type": "application/json" },
      body: JSON.stringify({ password: FIXTURE_PASSWORD }),
    });
    if (login.status !== 200) throw new Error(`夹具登录失败：${login.status}`);

    // 导入归档的账号：基线、有新关注和取关、取关后又关注。
    const me = { id: ME, username: "fixture_me", displayName: "Fixture Me" };
    importSnapshot(db, { account: me, takenAt: "2026-01-01T00:00:00.000Z", followers: [u(104), u(103), u(102), u(101)], following: [u(202), u(201)] }, "archive");
    importSnapshot(db, { account: me, takenAt: "2026-02-01T00:00:00.000Z", followers: [u(105), u(104), u(102), u(101)], following: [u(203), u(202), u(201)] }, "archive");
    // 103 上一次取关、这次又出现：取关后又关注；102 取关；101 挪到了最前面，只是位置变了，不算变化。
    importSnapshot(db, { account: me, takenAt: "2026-02-15T00:00:00.000Z", followers: [u(101), u(103), u(105), u(104)], following: [u(203), u(201)] }, "archive");

    // 按 handle 添加、用小号池定时采集的公开账号：试跑、确认、一次成功和一次失败的定时采集。
    saveProfiles(
      db,
      [
        profile(PUBLIC, "fixture_public", {
          description: "简介里有链接 https://t.co/fixture",
          descriptionLinks: [{ shortUrl: "https://t.co/fixture", url: "https://example.com/fixture", display: "example.com/fixture" }],
          verified: "blue",
        }),
        profile(u(301), "fixture_follower", { protected: true }),
        profile(u(101), "fixture_old_friend"),
      ],
      clock.toISOString(),
    );
    collector.addAccount(PUBLIC);
    worker.logins = [altLogin(ALT, "fixture_alt")];
    const fetched = (takenAt: string, followers: string[], following: string[]): CollectResult => ({
      takenAt,
      account: { id: PUBLIC, username: "fixture_public", displayName: "fixture public", followersCount: followers.length, friendsCount: following.length },
      followers,
      following,
      profiles: [profile(PUBLIC, "fixture_public")],
    });
    worker.collectFor.set(PUBLIC, fetched("2026-03-01T00:00:00.000Z", [u(302), u(301)], [u(401)]));
    await collector.setAuto(PUBLIC, { enabled: true, via: "alt", intervalHours: 6, jitterPercent: 15, alignToDay: true });
    await collector.settled();
    clock = new Date("2026-03-01T00:05:00.000Z");
    collector.confirmTrial(PUBLIC);
    worker.collectFor.set(PUBLIC, fetched("2026-03-01T15:00:00.000Z", [u(303), u(301)], [u(401)]));
    clock = new Date("2026-03-01T15:00:00.000Z");
    collector.tick();
    await collector.settled();
    worker.collectFor.set(PUBLIC, () => {
      throw new Error("fixture: 采集失败");
    });
    clock = new Date("2026-03-02T00:00:00.000Z");
    collector.tick();
    await collector.settled();

    // 帖子：一次跑完的同步（帖子、引用、转发、图片，还有一条没拿到内容的）。
    const post = (n: number, extra: Partial<WorkerPost> = {}): WorkerPost => ({
      id: u(n), authorId: PUBLIC, replyToId: null, replyToUserId: null, quotedId: null, text: `fixture post ${n}`, links: [],
      postedAt: "2026-03-01T12:00:00Z", media: [], direct: true, payload: JSON.stringify({ id_str: u(n) }), ...extra,
    });
    const item = (n: number, kind: "post" | "repost", postId = n) => ({ id: u(n), kind, postId: u(postId), at: "2026-03-01T12:00:00Z", pinned: false });
    worker.timelineFor.set(PUBLIC, () => ({
      page: {
        items: [item(703, "post"), item(702, "repost", 602), item(701, "post")],
        posts: [
          post(703, { quotedId: u(601), links: [{ shortUrl: "https://t.co/fixture", url: "https://example.com/fixture", display: "example.com/fixture" }] }),
          post(701, { replyToId: u(603), replyToUserId: u(301), media: [{ xMediaId: u(801), kind: "photo", url: "https://pbs.twimg.com/media/fixture.jpg", altText: "fixture", width: 4, height: 3 }] }),
          post(601, { authorId: u(301), direct: false }),
          post(602, { authorId: u(301), direct: false }),
        ],
        profiles: [profile(PUBLIC, "fixture_public"), profile(u(301), "fixture_follower", { protected: true })],
        missing: [{ id: u(700), reason: "collapsed" }],
      },
      cursor: null,
      retryAt: null,
    }));
    await collector.setPosts(PUBLIC, { groupId: DEFAULT_POST_GROUP, via: "alt", originals: true, replies: true, reposts: true, media: true });
    await collector.settled();

    fs.writeFileSync(path.join(dataDir, FACTS_FILE), `${JSON.stringify(await readFacts(db), null, 2)}\n`);
  } finally {
    db.close();
  }
}

/**
 * 用现行代码读出几项不随界面变化的读数。生成夹具时记进 facts.json，迁移后再读一次比较。
 * 接口的返回形状以后可能变，这里只挑出稳定的事实；接口变了改这里的映射，不改已经冻结的 facts.json。
 */
export async function readFacts(db: DB) {
  const worker = new FakeWorker();
  const collector = createCollector(db, worker);
  const auth = createAuth(db, { secureCookie: "never" });
  const api = new Hono().route("/api", createApi(db, collector, createProfiles(db, worker), auth));
  const login = await api.request("/api/auth/login", {
    method: "POST",
    headers: { "sec-fetch-site": "same-origin", "content-type": "application/json" },
    body: JSON.stringify({ password: FIXTURE_PASSWORD }),
  });
  const overview = await collector.overview();
  const accounts = listAccounts(db);
  return {
    timeZone: getSettings(db).timeZone,
    passwordWorks: login.status === 200,
    accounts: accounts.map((a) => ({
      id: a.id,
      username: a.username,
      followers: currentList(db, a.id, "follower"),
      following: currentList(db, a.id, "following"),
      snapshots: listSnapshots(db, a.id).map((s) => ({
        takenAt: s.takenAt,
        source: s.source,
        follower: { total: s.follower.total, followed: s.follower.followed, unfollowed: s.follower.unfollowed, refollowed: s.follower.refollowed },
        following: { total: s.following.total, followed: s.following.followed, unfollowed: s.following.unfollowed, refollowed: s.following.refollowed },
      })),
    })),
    autoCollect: overview.autoCollect.map((a) => ({
      accountId: a.accountId,
      via: a.via,
      intervalHours: a.intervalHours,
      alignToDay: a.alignToDay,
      phase: a.phase.kind,
      lastRun: a.lastRun?.status ?? null,
    })),
    runs: collector.runs(20).map((r) => ({ accountId: r.accountId, purpose: r.purpose, via: r.via, status: r.state.status })),
    posts: overview.posts
      .filter((p) => p.groupId !== null || p.lastRun)
      .map((p) => ({
        accountId: p.accountId,
        via: p.via,
        // 0.2.0-rc4 及以前每个账号各有间隔，之后是所在分组的周期；升级时频率不变。
        intervalHours: overview.postGroups.find((g) => g.id === p.groupId)?.intervalHours,
        store: { originals: p.originals, replies: p.replies, reposts: p.reposts, media: p.media },
        lastRun: p.lastRun?.status ?? null,
        gaps: p.pendingGaps,
        timeline: db
          .prepare(
            `SELECT t.item_id AS id, t.kind, t.post_id AS postId, p.author_id AS authorId, p.text, p.quoted_id AS quotedId, p.reply_to_id AS replyToId,
               (SELECT COUNT(*) FROM post_media m WHERE m.post_id = t.post_id) AS media
             FROM post_timeline t LEFT JOIN posts p USING (post_id) WHERE t.account_id = ? ORDER BY t.item_id`,
          )
          .all(p.accountId),
      })),
    profiles: [PUBLIC, u(301), u(101)].map((id) => {
      const p = getProfile(db, id);
      return p && { userId: p.userId, username: p.username, protected: p.protected, verified: p.verified, links: p.descriptionLinks.length, status: p.status };
    }),
  };
}
export type Facts = Awaited<ReturnType<typeof readFacts>>;

/** 最后一个按旧的比对规则（按列表顺序推断“取关后又关注”）写下 facts.json 的版本。 */
const LAST_ORDER_BASED = "0.1.0";

/**
 * 某个版本的夹具升级后，现行代码读出的读数应该和什么比。冻结的 facts.json 不改，按记下它的规则换算：
 * 0.1.0 及以前的 refollowed 是同一次快照里成对的取关、关注，迁移（steps/0_1_0_to_next.ts）删掉了它们，
 * 不再算变化；followed 里之前某次快照取关过的人，现在算取关后又关注。那些人在列表里回到原来的位置，
 * 名单的顺序这时只比人，不比先后。返回的两份读数直接比较。
 */
export function comparableFacts(version: string, frozen: Facts, actual: Facts): [expected: Facts, actual: Facts] {
  // 帖子是 0.2.0-rc1 以后才有的，之前的 facts.json 没有这一项：升级上来应该一条都没有。
  frozen = { ...frozen, posts: frozen.posts ?? [] };
  if (compareDataVersions(version, LAST_ORDER_BASED) > 0) return [frozen, actual];
  const unordered = (f: Facts): Facts => ({
    ...f,
    accounts: f.accounts.map((a) => ({ ...a, followers: a.followers.toSorted(), following: a.following.toSorted() })),
  });
  const expected: Facts = {
    ...frozen,
    accounts: frozen.accounts.map((a) => {
      const unfollowedBefore = { follower: new Set<string>(), following: new Set<string>() };
      const snapshots = a.snapshots.toReversed().map((s) => {
        const convert = (kind: "follower" | "following") => {
          const c = s[kind];
          const result = {
            total: c.total,
            followed: c.followed.filter((id) => !unfollowedBefore[kind].has(id)),
            unfollowed: c.unfollowed,
            refollowed: c.followed.filter((id) => unfollowedBefore[kind].has(id)),
          };
          for (const id of c.unfollowed) unfollowedBefore[kind].add(id);
          return result;
        };
        return { ...s, follower: convert("follower"), following: convert("following") };
      });
      return { ...a, snapshots: snapshots.toReversed() };
    }),
  };
  return [unordered(expected), unordered(actual)];
}

/**
 * 一个库的结构，用来比较“迁移出来的”和“按当前表结构新建的”是否一致。
 * 比较 pragma 给出的列、索引和外键，不比较建表语句的文本：ALTER TABLE 之后存下的语句和直接新建的写法不同。
 * 版本记录（data_version、migration_history）不算：它们不在表结构文件里。CHECK 约束 pragma 看不到，这里比较不到。
 */
export function describeSchema(db: DB, schema = "main") {
  const q = (sql: string) => db.prepare(sql).all() as Record<string, unknown>[];
  const objects = q(`SELECT type, name, tbl_name FROM "${schema}".sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`).filter(
    (o) => !["data_version", "migration_history"].includes(o.tbl_name as string),
  );
  return objects.map((o) => {
    const name = o.name as string;
    if (o.type === "table") {
      return {
        table: name,
        columns: q(`PRAGMA "${schema}".table_xinfo("${name}")`),
        indexes: q(`PRAGMA "${schema}".index_list("${name}")`)
          .map(({ seq: _, ...i }) => ({ ...i, name: String(i.name), columns: q(`PRAGMA "${schema}".index_xinfo("${String(i.name)}")`) }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        foreignKeys: q(`PRAGMA "${schema}".foreign_key_list("${name}")`),
      };
    }
    // 视图和触发器只能比语句，压掉多余的空白。
    const sql = (db.prepare(`SELECT sql FROM "${schema}".sqlite_master WHERE name = ?`).pluck().get(name) as string | null) ?? "";
    return { [o.type as string]: name, sql: sql.replace(/\s+/g, " ").trim() };
  });
}
