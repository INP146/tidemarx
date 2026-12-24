import { Hono } from "hono";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { FeedPage, PostThread } from "../../shared/api";
import { saveAccount } from "../accounts";
import { type DB, openDatabase } from "../db";
import { observePerson } from "../profiles";
import { siteStats } from "../site";
import type { TimelinePage, WorkerPost } from "../worker/worker";
import { countPersonPosts, homeFeed, personFeed, postSummary, postThread } from "./read";
import { addPostRoutes } from "./routes";
import { savePage } from "./store";

const A = "1800000000000000001";
const B = "1800000000000000002";
const STRANGER = "1800000000000000003";
const id = (n: number) => String(1900000000000000000n + BigInt(n));
const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
const ALL = { originals: true, replies: true, reposts: true, media: true };

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  saveAccount(db, A, at(0));
  saveAccount(db, B, at(0));
});
afterEach(() => db.close());

const post = (n: number, authorId: string, extra: Partial<WorkerPost> = {}): WorkerPost => ({
  id: id(n), authorId, replyToId: null, replyToUserId: null, quotedId: null, text: `post ${n}`, links: [], postedAt: at(n), media: [], direct: true,
  payload: `{"id": ${id(n)}, "likeCount": 7, "viewCount": null}`, ...extra,
});
/** 存一页：posts 是这个账号自己的，reposts 是 [转发的 ID, 原帖的 ID]，others 是附带的内容。 */
const save = (account: string, posts: WorkerPost[], reposts: [number, number][] = [], others: WorkerPost[] = [], missing: TimelinePage["missing"] = []) =>
  savePage(
    db,
    account,
    {
      items: [
        ...posts.map((p) => ({ id: p.id, kind: "post" as const, postId: p.id, at: p.postedAt, pinned: false })),
        ...reposts.map(([n, of]) => ({ id: id(n), kind: "repost" as const, postId: id(of), at: at(n), pinned: false })),
      ],
      posts: [...posts, ...others],
      profiles: [],
      missing,
    },
    ALL,
    at(999),
  );
const ns = (p: FeedPage) => p.items.map((i) => Number(BigInt(i.id) - 1900000000000000000n));

it("merges every account's timeline, newest first, and pages without repeating or skipping when new posts arrive", () => {
  save(A, [post(10, A), post(30, A), post(50, A)], [[40, 5]], [post(5, STRANGER)]);
  save(B, [post(20, B), post(45, B)]);
  const first = homeFeed(db, "posts", undefined, 3);
  expect(ns(first)).toEqual([50, 45, 40]);
  expect(first.items[2]).toMatchObject({ kind: "repost", by: A, postId: id(5), post: { authorId: STRANGER, text: "post 5" }, missing: null });
  save(B, [post(60, B)]);
  const [before, beforeId] = first.next!.split("_");
  const second = homeFeed(db, "posts", { at: before!, id: beforeId! }, 3);
  expect(ns(second)).toEqual([30, 20, 10]);
  expect(second.next).toBeNull();
});

it("keeps replies on their own list, and says whose post it was a reply to when known", () => {
  save(A, [post(10, A), post(11, A, { replyToId: id(1), replyToUserId: STRANGER }), post(12, A, { replyToUserId: B })]);
  observePerson(db, { id: STRANGER, username: "stranger", displayName: "S" }, at(1));
  expect(ns(homeFeed(db, "posts", undefined, 10))).toEqual([10]);
  const replies = homeFeed(db, "replies", undefined, 10);
  expect(replies.items.map((i) => i.post!.replyTo)).toEqual([
    { postId: null, userId: B, username: null },
    { postId: id(1), userId: STRANGER, username: "stranger" },
  ]);
});

it("shows for anyone what is stored: written by them, plus reposts of tracked accounts", () => {
  save(A, [post(20, A, { quotedId: id(4) })], [[30, 5]], [post(5, STRANGER), post(4, STRANGER)]);
  save(B, [], [[31, 3]], [post(3, A)]);
  expect(ns(personFeed(db, A, "posts", undefined, 10))).toEqual([30, 20, 3]);
  expect(ns(personFeed(db, STRANGER, "posts", undefined, 10))).toEqual([5, 4]);
  expect(countPersonPosts(db, A)).toEqual({ posts: 3, replies: 0, media: 0 });
  expect(postSummary(db, A)).toEqual({ stored: 2, enabled: false });
  expect(siteStats(db).posts).toEqual({ accounts: 2, own: 1, reposts: 2, stored: 4, media: 0, mediaSaved: 0, mediaBytes: 0, gaps: 0 });
});

it("carries the quoted post one level deep, media in order, and the counts X gave", () => {
  const media = [1, 2].map((n) => ({ xMediaId: String(n), kind: "photo" as const, url: `https://pbs.twimg.com/media/${n}.jpg`, altText: null, width: 4, height: 3 }));
  save(A, [post(20, A, { quotedId: id(9), media })], [], [post(9, STRANGER, { quotedId: id(8) }), post(8, STRANGER)]);
  const p = homeFeed(db, "posts", undefined, 10).items[0]!.post!;
  expect(p.quoted).toMatchObject({ id: id(9), quotedId: id(8), quoted: null });
  expect(p.media.map((m) => m.url)).toEqual(media.map((m) => m.url));
  expect(p.stats).toEqual({ replies: null, reposts: null, quotes: null, likes: 7, views: null });
});

it("says whether the missing original of a repost may still come", () => {
  save(A, [], [[30, 5], [31, 6]], [], [{ id: id(5), reason: "repost" }, { id: id(6), reason: "repost" }]);
  db.prepare("UPDATE post_gaps SET status = 'unavailable' WHERE post_id = ?").run(id(6));
  expect(homeFeed(db, "posts", undefined, 10).items.map((i) => [i.post, i.missing])).toEqual([[null, "unavailable"], [null, "pending"]]);
});

it("finds the stored thread around a post, and survives posts that reply to each other", () => {
  const re = (n: number, to: number, by = A) => post(n, by, { replyToId: id(to), replyToUserId: A });
  save(A, [post(10, A), re(11, 10), re(12, 11), re(13, 12), re(14, 12)]);
  const t = postThread(db, id(12))!;
  expect([t.above, t.replies].map((l) => l.map((p) => p.text))).toEqual([["post 10", "post 11"], ["post 13", "post 14"]]);
  save(B, [re(21, 22, B), re(22, 21, B)]);
  expect(postThread(db, id(21))!.above.map((p) => p.text)).toEqual(["post 22"]);
});

it("serves feeds and threads, and rejects what it cannot read", async () => {
  save(A, [post(10, A), post(11, A)]);
  const api = new Hono();
  addPostRoutes(api, db);
  const get = async <T>(path: string) => (await (await api.request(path)).json()) as T;
  const first = await get<FeedPage>("/posts?limit=1");
  expect(ns(first)).toEqual([11]);
  expect(ns(await get<FeedPage>(`/posts?limit=1&before=${encodeURIComponent(first.next!)}`))).toEqual([10]);
  expect(ns(await get<FeedPage>(`/users/${A}/posts`))).toEqual([11, 10]);
  expect((await get<PostThread>(`/posts/${id(10)}`)).post.text).toBe("post 10");
  expect((await api.request(`/posts/${id(99)}`)).status).toBe(404);
  for (const bad of ["/posts?before=yesterday", "/posts?limit=0", "/posts?filter=likes", "/posts/abc", "/users/abc/posts"]) expect((await api.request(bad)).status, bad).toBe(400);
});

it("lists what a person posted with pictures or videos, replies included, and says which are stored here", () => {
  const photo = { xMediaId: null, kind: "photo" as const, url: "https://pbs.twimg.com/media/a.jpg", altText: null, width: 1, height: 1 };
  save(A, [post(10, A, { media: [photo] }), post(11, A), post(12, A, { replyToUserId: B, media: [photo] })], [[13, 5]], [post(5, STRANGER, { media: [photo] })]);
  expect(ns(personFeed(db, A, "media", undefined, 10))).toEqual([12, 10]);
  expect(countPersonPosts(db, A)).toEqual({ posts: 3, replies: 1, media: 2 });
  db.prepare("UPDATE post_media SET status = 'done', bytes = 9 WHERE post_id = ?").run(id(10));
  expect(personFeed(db, A, "media", undefined, 10).items.map((i) => i.post!.media[0]!.status)).toEqual(["pending", "done"]);
  expect(siteStats(db).posts).toMatchObject({ media: 3, mediaSaved: 1, mediaBytes: 9 });
});
