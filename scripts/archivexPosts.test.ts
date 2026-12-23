import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type DB, openDatabase } from "../src/server/db";
import { handleHistory } from "../src/server/handles";
import { postSaver } from "../src/server/posts/store";
import { getProfile } from "../src/server/profiles";
import { importArchive, parseExact, toPost } from "./archivexPosts";

const A = "1800000000000000001";
const B = "1800000000000000002";
const id = (n: number) => String(1900000000000000000n + BigInt(n));
const T = (day: number) => `2026-01-${String(day).padStart(2, "0")}T00:00:00.123456+00:00`;
const Z = (day: number) => `2026-01-${String(day).padStart(2, "0")}T00:00:00.123Z`;
const img = (n: string) => `https://pbs.twimg.com/media/${n}.jpg`;

let root: string;
let from: string;
let mediaDir: string;
let ax: Database.Database;
let db: DB;

/** twscrape 的 JSON：数字 ID 超过 2^53，所以自己拼。 */
function tweet(n: number, author: string, extra: Record<string, unknown> = {}, username = `user${author.slice(-1)}`): string {
  const rest = { id_str: id(n), date: "2026-01-01 08:00:00+08:00", rawContent: "hi", user: { id_str: author, username, displayname: "Someone", followersCount: 5 }, media: { photos: [], videos: [], animated: [] }, retweetedTweet: null, ...extra };
  return `{"id": ${id(n)}, ${JSON.stringify(rest).slice(1)}`;
}
function addPost(n: number, author: string, json: string | null, { seen = 5, source = "timeline", availability = "available", quoted = undefined as string | undefined } = {}) {
  let raw: string | null = null;
  if (json !== null) {
    raw = `posts/${id(n)}/raw.json`;
    fs.mkdirSync(path.join(from, path.dirname(raw)), { recursive: true });
    fs.writeFileSync(path.join(from, raw), json);
  }
  ax.prepare("INSERT INTO posts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id(n), author, raw, source, availability, T(1), T(2), T(seen), quoted ? "quote" : "original", quoted ?? null);
}
const observe = (n: number, seen = 2) => ax.prepare("INSERT INTO archive_post_observations VALUES (?, ?, ?)").run(A, id(n), T(seen));
function addFile(n: number, url: string, { type = "image", sha = url, name = "f.jpg", at = root } = {}) {
  ax.prepare("INSERT INTO media (owner_tweet_id, media_type, source_url, local_path, download_status, sha256, created_at) VALUES (?, ?, ?, ?, 'completed', ?, ?)").run(id(n), type, url, `posts/${id(n)}/${name}`, sha, T(2));
  if (at === root) fs.writeFileSync(path.join(from, "posts", id(n), name), "picture");
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "tidemarx-axp-"));
  from = path.join(root, "archive");
  mediaDir = path.join(root, "media");
  ax = new Database(path.join(root, "archive.sqlite3"));
  ax.exec(`PRAGMA user_version = 3;
    CREATE TABLE x_users (x_user_id TEXT, current_username TEXT, display_name TEXT, updated_at TEXT);
    CREATE TABLE observed_accounts (x_user_id TEXT, archive_enabled INTEGER, archive_originals INTEGER, archive_replies INTEGER, archive_reposts INTEGER, created_at TEXT);
    CREATE TABLE observed_account_username_history (x_user_id TEXT, username TEXT, observed_from TEXT, last_observed_at TEXT);
    CREATE TABLE posts (tweet_id TEXT, author_x_user_id TEXT, raw_json_path TEXT, capture_source TEXT, availability TEXT, posted_at TEXT, first_seen_at TEXT, updated_at TEXT, post_type TEXT, reference_tweet_id TEXT);
    CREATE TABLE reposts (repost_tweet_id TEXT, origin_tweet_id TEXT, reposter_x_user_id TEXT, reposted_at TEXT);
    CREATE TABLE archive_post_observations (observed_account_x_user_id TEXT, tweet_id TEXT, first_observed_at TEXT);
    CREATE TABLE archive_repost_observations (observed_account_x_user_id TEXT, repost_tweet_id TEXT, first_observed_at TEXT);
    CREATE TABLE media (id INTEGER PRIMARY KEY, owner_tweet_id TEXT, media_type TEXT, source_url TEXT, local_path TEXT, download_status TEXT, sha256 TEXT, created_at TEXT);
    CREATE TABLE sync_runs (observed_account_x_user_id TEXT, finished_at TEXT, status TEXT);
    CREATE TABLE archive_post_fetches (observed_account_x_user_id TEXT, tweet_id TEXT, status TEXT, retry_exhausted INTEGER, first_seen_at TEXT);`);
  ax.prepare("INSERT INTO x_users VALUES (?, 'newname', 'Someone', ?)").run(A, T(6));
  ax.prepare("INSERT INTO observed_accounts VALUES (?, 1, 1, 0, 1, ?)").run(A, T(1));
  ax.prepare("INSERT INTO sync_runs VALUES (?, ?, 'success')").run(A, T(3));
  ax.prepare("INSERT INTO sync_runs VALUES (?, ?, 'error')").run(A, T(9));
  db = openDatabase(":memory:");
});
afterEach(() => {
  ax.close();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});
const run = (apply = true) => importArchive(db, { archive: path.join(root, "archive.sqlite3"), from, mediaDir, apply, now: () => "2026-02-01T00:00:00.000Z" });
const all = (sql: string) => db.prepare(sql).all();

it("brings posts, quoted posts, reposts and settings over, with collection left off", async () => {
  addPost(1, A, tweet(1, A, { quotedTweet: JSON.parse(tweet(2, B)) as unknown, inReplyToTweetIdStr: id(9), inReplyToUser: { id_str: B }, rawContent: "a &amp; b" }));
  addPost(2, B, null, { availability: "unknown" }); // 占位
  addPost(3, B, tweet(3, B), { source: "embedded_reference" });
  observe(1);
  ax.prepare("INSERT INTO reposts VALUES (?, ?, ?, ?)").run(id(4), id(3), A, T(2));
  ax.prepare("INSERT INTO archive_repost_observations VALUES (?, ?, ?)").run(A, id(4), T(2));

  const r = await run();
  expect(r).toMatchObject({ problems: [], unreadable: [], accounts: { source: 1, added: 1 }, posts: { source: 2, added: 2, embedded: 1, placeholders: 1 }, timeline: { source: 2, added: 2 } });
  expect(all("SELECT post_id, author_id, reply_to_id, reply_to_user_id, quoted_id, text, posted_at, direct, first_seen_at, seen_at FROM posts ORDER BY post_id")).toEqual([
    { post_id: id(1), author_id: A, reply_to_id: id(9), reply_to_user_id: B, quoted_id: id(2), text: "a & b", posted_at: "2026-01-01T00:00:00.000Z", direct: 1, first_seen_at: Z(2), seen_at: Z(5) },
    expect.objectContaining({ post_id: id(2), direct: 0 }),
    expect.objectContaining({ post_id: id(3), direct: 0 }),
  ]);
  expect(all("SELECT item_id, kind, post_id FROM post_timeline ORDER BY item_id")).toEqual([
    { item_id: id(1), kind: "post", post_id: id(1) },
    { item_id: id(4), kind: "repost", post_id: id(3) },
  ]);
  expect(all("SELECT originals, replies, reposts, media, caught_up_to FROM post_settings")).toEqual([{ originals: 1, replies: 0, reposts: 1, media: 1, caught_up_to: id(4) }]);
  expect(all("SELECT account_id FROM post_settings WHERE group_id IS NOT NULL")).toEqual([]);
  expect(getProfile(db, B)).toMatchObject({ username: "user2", displayName: "Someone" });
  // 数字 ID 一位不变，嵌套的内容不重复存。
  const payload = gunzipSync(db.prepare("SELECT body FROM post_payloads WHERE post_id = ?").pluck().get(id(1)) as Buffer).toString();
  expect(payload).toContain(`"id":${id(1)}`);
  expect(payload).toContain('"quotedTweet":null');
});

it("leaves nothing behind when only reporting, and nothing new when run twice", async () => {
  addPost(1, A, tweet(1, A));
  observe(1);
  expect((await run(false)).posts.added).toBe(1);
  expect(all("SELECT * FROM accounts")).toEqual([]);
  await run();
  const dump = () => ["accounts", "posts", "post_timeline", "post_settings", "post_gaps", "post_media", "profiles", "handle_observations"].map((t) => all(`SELECT * FROM ${t}`));
  const before = dump();
  expect(await run()).toMatchObject({ posts: { added: 0, updated: 0 }, timeline: { added: 0 }, gaps: { added: 0 } });
  expect(dump()).toEqual(before);
});

it("takes the quoted post from ArchiveX's own record when the JSON does not name it", async () => {
  addPost(1, A, tweet(1, A), { quoted: id(2) });
  await run();
  expect(db.prepare("SELECT quoted_id FROM posts").pluck().get()).toBe(id(2));
});

it("resumes after the last sync that finished, not after a later one that did not", async () => {
  for (const [n, seen] of [[1, 2], [2, 3], [7, 8]] as const) {
    addPost(n, A, tweet(n, A));
    observe(n, seen);
  }
  await run();
  expect(db.prepare("SELECT caught_up_to FROM post_settings").pluck().get()).toBe(id(2));
});

it("never replaces what tidemarx saw later itself", async () => {
  addPost(1, A, tweet(1, A, { rawContent: "older" }));
  observe(1);
  postSaver(db)(toPost(parseExact(tweet(1, A, { rawContent: "newer" })) as Parameters<typeof toPost>[0], true), true, "2026-01-20T00:00:00.000Z");
  await run();
  expect(all("SELECT text, first_seen_at, seen_at FROM posts")).toEqual([{ text: "newer", first_seen_at: Z(2), seen_at: "2026-01-20T00:00:00.000Z" }]);
});

it("records files by their new place whether or not they were moved yet, and downloads what is missing", async () => {
  addPost(1, A, tweet(1, A, { media: { photos: [{ url: img("a") }, { url: img("b") }, { url: img("c") }], videos: [], animated: [] } }));
  observe(1);
  addFile(1, img("a"), { name: "a.jpg" });
  addFile(1, img("b"), { name: "b.jpg", at: "gone" });
  addFile(1, img("copy"), { name: "copy.jpg", sha: img("a") });
  addFile(1, "https://video.twimg.com/x.mp4", { type: "video", name: "x.mp4" });
  expect((await run()).media).toEqual({ ready: 0, waiting: 2, download: 2 });
  const rows = () => all("SELECT position, kind, status, file, bytes FROM post_media ORDER BY position");
  const expected = [
    { position: 0, kind: "photo", status: "done", file: path.join(id(1), "0.jpg"), bytes: 7 },
    { position: 1, kind: "photo", status: "pending", file: null, bytes: null },
    { position: 2, kind: "photo", status: "pending", file: null, bytes: null },
    { position: 3, kind: "video", status: "done", file: path.join(id(1), "3.mp4"), bytes: 7 },
  ];
  expect(rows()).toEqual(expected);
  fs.mkdirSync(path.join(mediaDir, id(1)), { recursive: true });
  fs.renameSync(path.join(from, "posts", id(1), "a.jpg"), path.join(mediaDir, id(1), "0.jpg"));
  expect((await run()).media).toEqual({ ready: 1, waiting: 1, download: 2 });
  expect(rows()).toEqual(expected);
});

it("puts unreadable posts of the account up for another look, and keeps what was still missing", async () => {
  addPost(1, A, '{"id": 1, "id_str"');
  addPost(2, A, tweet(3, A)); // 内容是另一条的
  observe(1);
  observe(2);
  const fetch = ax.prepare("INSERT INTO archive_post_fetches VALUES (?, ?, ?, ?, ?)");
  fetch.run(A, id(5), "pending", 0, T(2));
  fetch.run(A, id(6), "pending", 1, T(2));
  fetch.run(A, id(7), "unavailable", 0, T(2));
  fetch.run(A, id(8), "completed", 0, T(2));
  const r = await run();
  expect(r.unreadable.map((u) => u.id)).toEqual([id(1), id(2)]);
  expect(r.problems).toEqual([]);
  expect(all("SELECT post_id, reason, status FROM post_gaps ORDER BY post_id")).toEqual([
    { post_id: id(1), reason: "parse", status: "pending" },
    { post_id: id(2), reason: "parse", status: "pending" },
    { post_id: id(5), reason: "collapsed", status: "pending" },
    { post_id: id(6), reason: "collapsed", status: "gave_up" },
    { post_id: id(7), reason: "collapsed", status: "unavailable" },
  ]);
  expect(all("SELECT * FROM post_timeline")).toEqual([]);
});

it("keeps the handles an account went by", async () => {
  ax.prepare("INSERT INTO observed_account_username_history VALUES (?, 'oldname', ?, ?)").run(A, T(1), T(3));
  ax.prepare("INSERT INTO observed_account_username_history VALUES (?, 'newname', ?, ?)").run(A, T(4), T(6));
  addPost(1, A, tweet(1, A, {}, "newname"), { seen: 5 });
  await run();
  expect(handleHistory(db, A)).toEqual([
    { username: "newname", firstSeenAt: Z(4), lastSeenAt: Z(6) },
    { username: "oldname", firstSeenAt: Z(1), lastSeenAt: Z(3) },
  ]);
});

it("undoes everything when the numbers do not add up", async () => {
  addPost(1, B, tweet(1, B));
  observe(1); // 别人的帖子却在 A 的时间线上
  expect((await run()).problems).toHaveLength(1);
  expect(all("SELECT * FROM posts")).toEqual([]);
});
