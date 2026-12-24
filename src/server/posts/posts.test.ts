import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_POST_GROUP, type PostCollectBody } from "../../shared/collector";
import { saveAccount } from "../accounts";
import { type Collector, createCollector } from "../collector";
import { type DB, openDatabase } from "../db";
import { getProfile } from "../profiles";
import { altLogin, FakeWorker } from "../worker/testing/fakeWorker";
import { type PostDetailsResult, type TimelinePage, type TimelineResult, type WorkerPost, type WorkerProfile, WorkerRejected } from "../worker/worker";
import { FIRST_PAGES, GAPS_EVERY_MS, reachedStop } from "./collect";
import { GAP_RETRY_HOURS } from "./store";

const ME = "1800000000000000001";
const OTHER = "1800000000000000002";
const id = (n: number) => String(1900000000000000000n + BigInt(n));
const HOUR = 3600_000;

let db: DB;
let worker: FakeWorker;
let clock: Date;
let collector: Collector;

beforeEach(() => {
  db = openDatabase(":memory:");
  worker = new FakeWorker();
  worker.logins = [altLogin("900", "spare")];
  clock = new Date("2026-02-01T00:00:00.000Z");
  collector = createCollector(db, worker, { now: () => clock, random: () => 0.5 });
  saveAccount(db, ME, clock.toISOString());
});
afterEach(() => db.close());

const profile = (userId: string): WorkerProfile => ({
  id: userId, username: `u${userId.slice(-3)}`, displayName: "", avatarUrl: null, protected: false, description: "", descriptionLinks: [], verified: null,
  bannerUrl: null, location: "", joinedAt: null, followersCount: 0, followingCount: 0, postsCount: 0,
});
const post = (n: number, extra: Partial<WorkerPost> = {}): WorkerPost => ({
  id: id(n), authorId: ME, replyToId: null, replyToUserId: null, quotedId: null, text: `post ${n}`, links: [], postedAt: "2026-01-01T00:00:00Z", media: [],
  direct: true, payload: `{"id": ${id(n)}}`, ...extra,
});
const reply = (n: number, extra: Partial<WorkerPost> = {}) => post(n, { replyToId: id(1), replyToUserId: OTHER, ...extra });
const photo = { xMediaId: "71", kind: "photo" as const, url: "https://pbs.twimg.com/media/a.jpg", altText: null, width: 4, height: 3 };

/** 一页：给出帖子（自己写的都是条目），reposts 是 [转发的 ID, 原帖]。 */
function page(posts: WorkerPost[], extra: { reposts?: [number, WorkerPost][]; missing?: TimelinePage["missing"]; pinned?: number[] } = {}): TimelinePage {
  const reposts = extra.reposts ?? [];
  const all = [...posts, ...reposts.map(([, p]) => ({ ...p, direct: false }))];
  return {
    items: [
      ...posts.filter((p) => p.authorId === ME).map((p) => ({ id: p.id, kind: "post" as const, postId: p.id, at: p.postedAt, pinned: extra.pinned?.some((n) => id(n) === p.id) ?? false })),
      ...reposts.map(([n, p]) => ({ id: id(n), kind: "repost" as const, postId: p.id, at: "2026-01-02T00:00:00Z", pinned: false })),
    ],
    posts: all,
    profiles: [...new Set([ME, ...all.map((p) => p.authorId)])].map(profile),
    missing: extra.missing ?? [],
  };
}

/** X 上的时间线：从新到旧分好的页，游标是 "c<页号>"。 */
function serve(pages: TimelinePage[]) {
  worker.timelineFor.set(ME, (cursor): TimelineResult => {
    const i = cursor === null ? 0 : Number(cursor.slice(1));
    const last = i >= pages.length - 1;
    return { page: pages[i] ?? null, cursor: last ? null : `c${i + 1}`, retryAt: null };
  });
}

const body = (extra: Partial<PostCollectBody> = {}): PostCollectBody => ({
  groupId: DEFAULT_POST_GROUP, via: "alt", originals: true, replies: true, reposts: true, media: true, ...extra,
});
const enable = async (extra: Partial<PostCollectBody> = {}) => {
  await collector.setPosts(ME, body(extra));
  await collector.settled();
};
const tick = async (ms = 0) => {
  clock = new Date(clock.getTime() + ms);
  collector.tick();
  await collector.settled();
};
const state = async () => (await collector.overview()).posts.find((p) => p.accountId === ME)!;
const timeline = () => (db.prepare("SELECT item_id FROM post_timeline WHERE account_id = ? ORDER BY item_id DESC").pluck().all(ME) as string[]).map((i) => Number(BigInt(i) - 1900000000000000000n));
const stored = () => (db.prepare("SELECT post_id FROM posts ORDER BY post_id DESC").pluck().all() as string[]).map((i) => Number(BigInt(i) - 1900000000000000000n));
const caughtUpTo = () => db.prepare("SELECT caught_up_to FROM post_settings WHERE account_id = ?").pluck().get(ME);
const gaps = () => db.prepare("SELECT post_id, reason, status, attempts FROM post_gaps ORDER BY post_id").all();
const cursors = () => worker.timelineCalls.map((c) => c.cursor);

describe("what gets stored", () => {
  it("stores own posts, the originals of reposts and quotes, their authors and media", async () => {
    serve([page([post(9, { quotedId: id(2), media: [photo] }), post(2, { authorId: OTHER, direct: false })], { reposts: [[8, post(1, { authorId: OTHER })]] })]);
    await enable();
    expect(timeline()).toEqual([9, 8]);
    expect(stored()).toEqual([9, 2, 1]);
    expect(db.prepare("SELECT post_id, source_url, status FROM post_media").all()).toEqual([{ post_id: id(9), source_url: photo.url, status: "pending" }]);
    expect(getProfile(db, OTHER)?.username).toBe("u002");
    const saved = db.prepare("SELECT body FROM post_payloads WHERE post_id = ?").pluck().get(id(9)) as Buffer;
    expect(gunzipSync(saved).toString()).toBe(`{"id": ${id(9)}}`);
    expect((await state()).lastRun).toMatchObject({ status: "ok", itemsNew: 2 });
  });

  it("stores a pinned post without counting it, so what is new never exceeds what was seen", async () => {
    serve([page([post(9), post(2)], { pinned: [2] })]);
    await enable();
    expect(timeline()).toEqual([9, 2]);
    expect(collector.runs(1, 0)[0]).toMatchObject({ itemsSeen: 1, itemsNew: 1 });
  });

  it("leaves out the kinds that are switched off, along with what only they brought in", async () => {
    const it_ = page([post(9, { media: [photo] }), reply(7)], { reposts: [[8, post(1, { authorId: OTHER })]], missing: [{ id: id(5), reason: "collapsed" }, { id: id(4), reason: "repost" }] });
    serve([it_]);
    await enable({ replies: false, reposts: false, media: false });
    expect(timeline()).toEqual([9]);
    expect(stored()).toEqual([9]);
    expect(getProfile(db, OTHER)).toBeUndefined();
    expect(gaps()).toEqual([]);
    expect(db.prepare("SELECT status FROM post_media").pluck().all()).toEqual(["skipped"]);
    // 打开媒体以后再看到它，就要下载了。
    await collector.setPosts(ME, body());
    collector.syncPosts(ME, true);
    await collector.settled();
    expect(timeline()).toEqual([9, 8, 7]);
    expect(db.prepare("SELECT status FROM post_media").pluck().all()).toEqual(["pending"]);
  });

  it("keeps the directly fetched version when an embedded one turns up later", async () => {
    serve([page([post(9, { text: "whole" })])]);
    await enable();
    serve([page([], { reposts: [[10, post(9, { text: "cut" })]] })]);
    await tick(6 * HOUR);
    expect(db.prepare("SELECT text, direct FROM posts").all()).toEqual([{ text: "whole", direct: 1 }]);
    serve([page([post(9, { text: "edited" })])]);
    collector.syncPosts(ME, true);
    await collector.settled();
    expect(db.prepare("SELECT text FROM posts").pluck().all()).toEqual(["edited"]);
  });

  it("refuses to give a stored post another author, and stores nothing of that page", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    serve([page([post(9)])]);
    await enable();
    serve([page([post(20)], { reposts: [[19, post(9, { authorId: OTHER })]] })]);
    await tick(6 * HOUR);
    expect((await state()).lastRun).toMatchObject({ status: "failed" });
    expect(timeline()).toEqual([9]);
    log.mockRestore();
  });
});

describe("where a sync stops", () => {
  it("first pulls only the most recent pages, and a full scan pulls the rest", async () => {
    serve(Array.from({ length: 8 }, (_, i) => page([post(100 - i)])));
    await enable();
    expect(worker.timelineCalls).toHaveLength(FIRST_PAGES);
    expect(caughtUpTo()).toBe(id(100));
    db.prepare("UPDATE profiles SET posts_count = 5000 WHERE user_id = ?").run(ME);
    collector.syncPosts(ME, true);
    // 进度条的总数：第一次同步翻够几页就停，全量扫描按资料里的帖子数估，但 X 给不到那么多。
    expect(collector.runs(2).map((r) => r.kind === "posts" && [r.pageLimit, r.itemsExpected])).toEqual([[null, 3200], [FIRST_PAGES, null]]);
    await collector.settled();
    expect(timeline()).toHaveLength(8);
    expect(caughtUpTo()).toBe(id(100));
  });

  it("then stops at the first page with nothing newer than the last completed sync", async () => {
    serve([page([post(10)])]);
    await enable();
    worker.timelineCalls = [];
    serve([page([post(13), post(12)]), page([post(11), post(9)]), page([post(10), post(8)]), page([post(7)])]);
    await tick(6 * HOUR);
    expect(cursors()).toEqual([null, "c1", "c2"]);
    expect(timeline()).toEqual([13, 12, 11, 10, 9, 8]);
    expect(caughtUpTo()).toBe(id(13));
  });

  it("is not kept going by a pinned post, nor by kinds that are not stored", () => {
    const stop = id(10);
    expect(reachedStop(page([post(50), post(9)], { pinned: [50] }), stop)).toBe(true);
    expect(reachedStop(page([post(50)], { pinned: [50] }), stop)).toBe(false); // 只有置顶，说明不了什么
    expect(reachedStop(page([reply(9), post(11)]), stop)).toBe(false);
    expect(reachedStop(page([post(9)]), null)).toBe(false);
  });

  it("compares IDs as numbers, not as strings", () => {
    const short = { ...page([post(1)]), items: [{ id: "999", kind: "post" as const, postId: "999", at: "2026-01-01T00:00:00Z", pinned: false }] };
    expect(reachedStop(short, "1000")).toBe(true);
    expect(reachedStop(short, "998")).toBe(false);
  });
});

describe("interruptions", () => {
  it("leaves no hole when a sync fails halfway: the next one goes back to where the last finished", async () => {
    serve([page([post(10)])]);
    await enable();
    const pages = [page([post(15)]), page([post(14)]), page([post(13)]), page([post(10)])];
    serve(pages);
    const good = worker.timelineFor.get(ME)!;
    worker.timelineFor.set(ME, (c) => {
      if (c === "c1") throw new WorkerRejected(409, "小号的 cookie 失效了");
      return good(c);
    });
    await tick(6 * HOUR);
    expect((await state()).lastRun).toMatchObject({ status: "failed", message: "小号的 cookie 失效了" });
    expect(timeline()).toEqual([15, 10]);
    expect(caughtUpTo()).toBe(id(10)); // 没跑完，不算接上了
    worker.timelineFor.set(ME, good);
    await tick(6 * HOUR);
    expect(timeline()).toEqual([15, 14, 13, 10]);
    expect(caughtUpTo()).toBe(id(15));
  });

  it("waits out a rate limit and goes on from the same cursor", async () => {
    serve([page([post(15)]), page([post(14)])]);
    const good = worker.timelineFor.get(ME)!;
    worker.timelineFor.set(ME, (c) => (c === "c1" ? { page: null, cursor: null, retryAt: "2026-02-01T00:10:00+00:00" } : good(c)));
    await enable();
    expect((await state()).running).toMatchObject({ pages: 1, waitingUntil: "2026-02-01T00:10:00.000Z" });
    worker.timelineFor.set(ME, good);
    worker.timelineCalls = [];
    await tick(9 * 60_000);
    expect(cursors()).toEqual([]);
    await tick(60_000);
    expect(cursors()).toEqual(["c1"]);
    expect(timeline()).toEqual([15, 14]);
    expect((await state()).lastRun).toMatchObject({ status: "ok" });
  });

  it("goes on from the stored cursor after a restart", async () => {
    serve([page([post(15)]), page([post(14)]), page([post(13)])]);
    const good = worker.timelineFor.get(ME)!;
    worker.timelineFor.set(ME, (c) => (c === "c1" ? { page: null, cursor: null, retryAt: "2026-02-01T00:10:00Z" } : good(c)));
    await enable();
    worker.timelineFor.set(ME, good);
    worker.timelineCalls = [];
    collector = createCollector(db, worker, { now: () => clock, random: () => 0.5 });
    collector.recoverInterrupted();
    await tick(10 * 60_000);
    expect(cursors()).toEqual(["c1", "c2"]);
    expect(timeline()).toEqual([15, 14, 13]);
  });

  it("leaves no hole when the process is killed in the middle of a request", async () => {
    serve([page([post(10)])]);
    await enable();
    serve([page([post(15)]), page([post(14)]), page([post(13)]), page([post(10)])]);
    const good = worker.timelineFor.get(ME)!;
    worker.timelineFor.set(ME, (c) => (c === "c2" ? new Promise<never>(() => {}) : good(c)));
    clock = new Date(clock.getTime() + 6 * HOUR);
    collector.tick();
    await vi.waitFor(() => expect(cursors().at(-1)).toBe("c2"));
    expect(timeline()).toEqual([15, 14, 10]);
    // 原来的进程没了：什么收尾都没做，新的只看得到库里的东西。
    worker.timelineFor.set(ME, good);
    collector = createCollector(db, worker, { now: () => clock, random: () => 0.5 });
    collector.recoverInterrupted();
    await tick(60_000);
    expect(timeline()).toEqual([15, 14, 13, 10]);
    expect(caughtUpTo()).toBe(id(15));
    expect((await state()).lastRun).toMatchObject({ status: "ok" });
  });

  it.each([
    ["gives nothing for", (): TimelineResult => ({ page: null, cursor: null, retryAt: null })],
    ["rejects", (): TimelineResult => { throw new WorkerRejected(502, "X 返回了错误"); }],
  ])("starts over from the top when X %s a cursor kept over a restart", async (_, dead) => {
    serve([page([post(15)]), page([post(14)]), page([post(13)])]);
    const good = worker.timelineFor.get(ME)!;
    worker.timelineFor.set(ME, (c) => (c === "c1" ? { page: null, cursor: null, retryAt: "2026-02-01T00:10:00Z" } : good(c)));
    await enable();
    collector = createCollector(db, worker, { now: () => clock, random: () => 0.5 });
    let used = false;
    worker.timelineFor.set(ME, (c) => {
      if (c === "c1" && !used) {
        used = true;
        return dead();
      }
      return good(c);
    });
    worker.timelineCalls = [];
    await tick(24 * HOUR);
    expect(cursors().slice(0, 4)).toEqual(["c1", null, "c1", "c2"]);
    expect(timeline()).toEqual([15, 14, 13]);
  });

  it("retries errors that may pass, then gives up until the next scheduled sync", async () => {
    worker.timelineFor.set(ME, () => {
      throw new WorkerRejected(502, "连不上 X");
    });
    await enable();
    expect((await state()).running).toMatchObject({ waitingUntil: "2026-02-01T00:01:00.000Z" });
    for (const minutes of [1, 5, 15, 30, 60]) await tick(minutes * 60_000);
    expect(worker.timelineCalls).toHaveLength(6);
    expect((await state()).running).toBeNull();
    expect((await state()).lastRun).toMatchObject({ status: "failed", message: "连不上 X" });
  });

  it("skips a protected account without counting it as a failure", async () => {
    worker.timelineFor.set(ME, () => {
      throw new WorkerRejected(409, "@me 是锁推账号，小号看不到它的帖子。", "protected");
    });
    await enable();
    expect((await state()).lastRun).toMatchObject({ status: "skipped" });
  });

  it("stops when the sync is switched off meanwhile, and keeps what it had", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    serve([page([post(15)]), page([post(14)])]);
    const good = worker.timelineFor.get(ME)!;
    worker.timelineFor.set(ME, async (c) => {
      if (c === "c1") await held;
      return good(c);
    });
    await collector.setPosts(ME, body());
    await vi.waitFor(() => expect(cursors()).toEqual([null, "c1"]));
    await collector.setPosts(ME, body({ groupId: null }));
    release();
    await collector.settled();
    expect(timeline()).toEqual([15]);
    expect(await state()).toMatchObject({ groupId: null, running: null, lastRun: { status: "skipped" } });
  });
});

describe("filling in posts without content", () => {
  const found = (extra: Partial<PostDetailsResult>): PostDetailsResult => ({ posts: [], profiles: [], unavailable: [], failed: [], deferred: [], retryAt: null, ...extra });
  const missing = (...ns: number[]) => ns.map((n) => ({ id: id(n), reason: "collapsed" as const }));

  it("looks each one up later and sorts out what it finds", async () => {
    serve([page([post(9)], { missing: [...missing(5, 6, 7, 8), { id: id(3), reason: "repost" }] })]);
    await enable();
    expect((await state()).lastRun).toMatchObject({ status: "partial" });
    expect((await state()).pendingGaps).toBe(5);
    worker.detailsFor = () => found({
      posts: [reply(5, { quotedId: id(2) }), post(2, { authorId: OTHER, direct: false }), reply(6, { authorId: OTHER }), post(3, { authorId: OTHER })],
      profiles: [profile(ME), profile(OTHER)],
      unavailable: [id(7)],
      failed: [{ id: id(8), message: "没有内容" }],
    });
    await tick();
    expect(worker.detailCalls).toEqual([[id(3), id(5), id(6), id(7), id(8)]]);
    expect(timeline()).toEqual([9, 5]); // 自己的进时间线；转发的原帖只存内容；别人的回复不存
    expect(stored()).toEqual([9, 5, 3, 2]);
    expect(gaps()).toEqual([
      { post_id: id(6), reason: "collapsed", status: "ignored", attempts: 0 },
      { post_id: id(7), reason: "collapsed", status: "unavailable", attempts: 0 },
      { post_id: id(8), reason: "collapsed", status: "pending", attempts: 1 },
    ]);
  });

  it("backs off and finally gives up on one that keeps failing", async () => {
    serve([page([post(9)], { missing: missing(5) })]);
    await enable();
    await tick();
    for (const h of GAP_RETRY_HOURS) await tick(h * HOUR);
    expect(gaps()).toEqual([{ post_id: id(5), reason: "collapsed", status: "gave_up", attempts: GAP_RETRY_HOURS.length + 1 }]);
  });

  it("does not hold a rate limit or a dead cookie against the posts", async () => {
    serve([page([post(9)], { missing: missing(5) })]);
    await enable();
    worker.detailsFor = (ids) => found({ deferred: ids, retryAt: "2026-02-01T00:12:00Z" });
    await tick();
    worker.detailsFor = () => {
      throw new WorkerRejected(409, "cookie 失效");
    };
    await tick(GAPS_EVERY_MS);
    expect(worker.detailCalls).toHaveLength(1); // 还没到能再试的时候
    await tick(2 * GAPS_EVERY_MS);
    expect(worker.detailCalls).toHaveLength(2);
    expect(gaps()).toEqual([{ post_id: id(5), reason: "collapsed", status: "pending", attempts: 0 }]);
  });

  it("leaves out kinds that were switched off after they were found, until they are back on", async () => {
    serve([page([post(9)], { missing: [...missing(5), { id: id(3), reason: "repost" }] })]);
    await enable();
    await collector.setPosts(ME, body({ replies: false }));
    await tick();
    expect(worker.detailCalls).toEqual([[id(3)]]);
    await tick(GAPS_EVERY_MS);
    expect(worker.detailCalls).toHaveLength(1);
    await collector.setPosts(ME, body());
    await tick(GAPS_EVERY_MS);
    expect(worker.detailCalls).toEqual([[id(3)], [id(5)]]);
  });

  it("takes a few at a time", async () => {
    serve([page([post(99)], { missing: missing(...Array.from({ length: 25 }, (_, i) => i + 10)) })]);
    await enable();
    await tick();
    await tick(60_000);
    expect(worker.detailCalls.map((c) => c.length)).toEqual([10]);
    await tick(GAPS_EVERY_MS);
    expect(worker.detailCalls.map((c) => c.length)).toEqual([10, 10]);
  });

  it("asks for nothing that is already stored, and forgets a gap once the post turns up", async () => {
    serve([page([post(9)], { missing: missing(5) })]);
    await enable();
    serve([page([post(20), reply(5)]), page([post(9)], { missing: missing(5) })]);
    worker.detailsFor = () => {
      throw new WorkerRejected(502, "x");
    };
    await tick(6 * HOUR);
    expect(gaps()).toEqual([]);
    expect(timeline()).toEqual([20, 9, 5]);
  });

  it("puts an own post on the timeline when a repost or quote of it brings the content first", async () => {
    serve([page([post(9)], { missing: missing(5, 6) })]);
    await enable();
    serve([{ ...page([post(21, { quotedId: id(6) })], { reposts: [[20, reply(5)]] }), posts: [post(21, { quotedId: id(6) }), reply(5, { direct: false }), reply(6, { direct: false })] }]);
    await tick(6 * HOUR);
    expect(gaps()).toEqual([]);
    expect(timeline()).toEqual([21, 20, 9, 6, 5]);
    expect((await state()).lastRun).toMatchObject({ itemsNew: 4 });
  });

  it("keeps waiting for such a post while its kind is switched off", async () => {
    serve([page([post(9)], { missing: missing(5) })]);
    await enable();
    await collector.setPosts(ME, body({ replies: false }));
    serve([page([], { reposts: [[20, reply(5)]] })]);
    collector.syncPosts(ME, true);
    await collector.settled();
    expect(timeline()).toEqual([20, 9]);
    expect(gaps()).toEqual([{ post_id: id(5), reason: "collapsed", status: "pending", attempts: 0 }]);
  });

  it.each(["before", "after"])("keeps the original of a repost that was first seen collapsed, reposted %s it was looked up", async (when) => {
    worker.detailsFor = () => found({ posts: [reply(5, { authorId: OTHER })] });
    const reposted: TimelinePage = {
      items: [{ id: id(20), kind: "repost", postId: id(5), at: "2026-01-02T00:00:00Z", pinned: false }],
      posts: [], profiles: [], missing: [{ id: id(5), reason: "repost" }],
    };
    serve([page([post(9)], { missing: missing(5) })]);
    await enable();
    if (when === "after") {
      await tick();
      expect(gaps()).toMatchObject([{ status: "ignored" }]);
    }
    serve([reposted]);
    collector.syncPosts(ME, true);
    await collector.settled();
    expect(gaps()).toEqual([{ post_id: id(5), reason: "repost", status: "pending", attempts: 0 }]);
    await tick(GAPS_EVERY_MS);
    expect(gaps()).toEqual([]);
    expect(stored()).toEqual([9, 5]);
    expect(timeline()).toEqual([20, 9]);
  });

  it("puts an own post on the timeline too when it was both collapsed and reposted without content", async () => {
    serve([page([post(9)], { reposts: [], missing: [...missing(5), { id: id(5), reason: "repost" }] })]);
    await enable();
    worker.detailsFor = () => found({ posts: [reply(5)] });
    await tick();
    expect(timeline()).toEqual([9, 5]);
    expect(gaps()).toEqual([]);
  });
});

describe("settings", () => {
  it("needs a login, tracking, and at least one kind", async () => {
    worker.logins = [];
    await expect(collector.setPosts(ME, body())).rejects.toMatchObject({ code: "no-alt" });
    expect(() => collector.syncPosts(ME, false)).toThrow("同步分组");
    worker.logins = [altLogin("900", "spare")];
    collector.setTracking(ME, false);
    await expect(collector.setPosts(ME, body())).rejects.toMatchObject({ code: "stopped" });
  });

  it("runs with its group, next to follows and not instead of it", async () => {
    serve([page([post(9)])]);
    await enable();
    expect(await state()).toMatchObject({ groupId: DEFAULT_POST_GROUP });
    expect((await collector.overview()).autoCollect[0]).toMatchObject({ phase: { kind: "off" } });
    expect(collector.runs(10)).toEqual([
      { runId: 1, accountId: ME, username: `u${ME.slice(-3)}`, via: "alt", startedAt: "2026-02-01T00:00:00.000Z", latest: true, kind: "posts", purpose: "scheduled", pages: 1, itemsSeen: 1, itemsNew: 1, pageLimit: 5, itemsExpected: null, state: { status: "ok", finishedAt: "2026-02-01T00:00:00.000Z", message: null } },
    ]);
    expect(collector.runs(10, 0, { kind: "follows" })).toEqual([]);
    await tick(6 * HOUR);
    expect(worker.timelineCalls).toHaveLength(2);
    expect(worker.collectCalls).toEqual([]);
  });

  it("is switched off when tracking stops, and keeps the posts", async () => {
    serve([page([post(9)])]);
    await enable();
    collector.setTracking(ME, false);
    expect(await state()).toMatchObject({ groupId: null });
    expect(timeline()).toEqual([9]);
    expect(() => collector.deleteAccount(ME)).toThrow("不能在这里删");
  });

  it("leaves nothing behind when an account without posts is deleted", async () => {
    await enable();
    collector.deleteAccount(ME);
    for (const t of ["accounts", "post_settings", "post_runs", "collect_runs", "follow_settings"]) expect(db.prepare(`SELECT COUNT(*) FROM ${t}`).pluck().get()).toBe(0);
  });
});
