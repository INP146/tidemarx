import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MediaStorage } from "../../shared/api";
import { saveAccount } from "../accounts";
import { type DB, openDatabase } from "../db";
import type { TimelinePage, WorkerPost } from "../worker/worker";
import { createMedia, type Media, MEDIA_RETRY_MINUTES, MIN_FREE_BYTES, setMediaWanted } from "./media";
import { addMediaRoutes, parseRange } from "./routes";
import { savePage } from "./store";

const A = "1800000000000000001";
const B = "1800000000000000002";
const id = (n: number) => String(1900000000000000000n + BigInt(n));
const ALL = { originals: true, replies: true, reposts: true, media: true };
const JPEG = { "content-type": "image/jpeg" };

let db: DB;
let dir: string;
let clock: Date;
let free: number;
let media: Media;
let requests: string[];
/** 假的 CDN：给出这个地址的响应。 */
let answer: (url: string, init: RequestInit) => Response | Promise<Response>;

const make = () =>
  createMedia(db, dir, {
    now: () => clock.toISOString(),
    freeBytes: () => free,
    fetch: (async (url: URL, init: RequestInit) => {
      requests.push(url.href);
      return answer(url.href, init);
    }) as unknown as typeof fetch,
  });

beforeEach(() => {
  db = openDatabase(":memory:");
  saveAccount(db, A, "2026-01-01T00:00:00.000Z");
  saveAccount(db, B, "2026-01-01T00:00:00.000Z");
  dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tidemarx-media-")), "media");
  clock = new Date("2026-02-01T00:00:00.000Z");
  free = 10 * MIN_FREE_BYTES;
  requests = [];
  answer = () => new Response("picture", { headers: { ...JPEG, "content-length": "7" } });
  media = make();
});
afterEach(() => {
  db.close();
  fs.rmSync(path.dirname(dir), { recursive: true, force: true });
});

const photo = (n: number) => ({ xMediaId: String(n), kind: "photo" as const, url: `https://pbs.twimg.com/media/p${n}.jpg`, altText: null, width: 4, height: 3 });
const video = (n: number) => ({ ...photo(n), kind: "video" as const, url: `https://video.twimg.com/v${n}.mp4?tag=1` });
const post = (n: number, authorId: string, extra: Partial<WorkerPost> = {}): WorkerPost => ({
  id: id(n), authorId, replyToId: null, replyToUserId: null, quotedId: null, text: "", links: [], postedAt: "2026-01-01T00:00:00Z", media: [photo(n)], direct: true, payload: "{}", ...extra,
});
function save(account: string, posts: WorkerPost[], wantMedia = true) {
  const page: TimelinePage = {
    items: posts.filter((p) => p.authorId === account).map((p) => ({ id: p.id, kind: "post", postId: p.id, at: p.postedAt, pinned: false })),
    posts, profiles: [], missing: [],
  };
  db.prepare("INSERT OR REPLACE INTO post_settings (account_id, originals, replies, reposts, media) VALUES (?, 1, 1, 1, ?)").run(account, wantMedia ? 1 : 0);
  savePage(db, account, page, { ...ALL, media: wantMedia }, clock.toISOString());
}
const rows = () => db.prepare("SELECT status, file, bytes, attempts, next_at, error FROM post_media ORDER BY media_id").all() as { status: string; file: string | null; bytes: number | null; attempts: number; next_at: string | null; error: string | null }[];
async function round(minutes = 0) {
  clock = new Date(clock.getTime() + minutes * 60_000);
  media.tick();
  await media.settled();
}

it("downloads photos at full size and videos as they are, and records what it stored", async () => {
  save(A, [post(1, A, { media: [photo(1), video(2)] })]);
  answer = (url) => (url.includes("video") ? new Response("moving", { headers: { "content-type": "video/mp4" } }) : new Response("picture", { headers: JPEG }));
  await round();
  expect(requests.sort()).toEqual(["https://pbs.twimg.com/media/p1.jpg?name=orig", "https://video.twimg.com/v2.mp4?tag=1"]);
  expect(rows()).toMatchObject([
    { status: "done", file: `${id(1)}/0.jpg`, bytes: 7 },
    { status: "done", file: `${id(1)}/1.mp4`, bytes: 6 },
  ]);
  expect(fs.readFileSync(path.join(dir, id(1), "0.jpg"), "utf8")).toBe("picture");
  expect(db.prepare("SELECT sha256 FROM post_media LIMIT 1").pluck().get()).toMatch(/^[0-9a-f]{64}$/);
  expect(fs.readdirSync(path.join(dir, ".tmp"))).toEqual([]);
  expect(media.storage()).toMatchObject({ done: 2, bytes: 13, pending: 0, failed: 0, paused: null });
});

it("waits for a chosen directory that is not there instead of creating it", async () => {
  media = createMedia(db, dir, { mustExist: true, freeBytes: () => free, now: () => clock.toISOString(), fetch: (async (url: URL, init: RequestInit) => answer(url.href, init)) as unknown as typeof fetch });
  save(A, [post(1, A)]);
  media.recover();
  await round();
  expect(fs.existsSync(dir)).toBe(false);
  expect(rows()).toMatchObject([{ status: "pending", attempts: 0 }]);
  expect(media.storage().paused).toContain(dir);

  fs.mkdirSync(dir);
  await round();
  expect(rows()).toMatchObject([{ status: "done" }]);
  expect(media.storage().paused).toBeNull();
  // 都下载好了，盘又拔了：也要说。
  fs.renameSync(dir, `${dir}-unplugged`);
  expect(media.storage().paused).toContain(dir);
});

it("gives up at once on what X no longer has, and tries again only when asked", async () => {
  save(A, [post(1, A)]);
  answer = () => new Response("", { status: 404 });
  await round();
  expect(rows()).toMatchObject([{ status: "failed", next_at: null, error: "服务器返回 404" }]);
  await round(100_000);
  expect(requests).toHaveLength(1);
  answer = () => new Response("picture", { headers: JPEG });
  media.retryFailed();
  await media.settled();
  expect(rows()[0]).toMatchObject({ status: "done", error: null });
});

it("retries a truncated file or a server error later and later, then gives up", async () => {
  save(A, [post(1, A)]);
  answer = () => new Response("pic", { headers: { ...JPEG, "content-length": "7" } });
  await round();
  expect(rows()[0]).toMatchObject({ status: "pending", attempts: 1, next_at: "2026-02-01T00:01:00.000Z" });
  expect(rows()[0]!.error).toContain("不完整");
  answer = () => new Response("", { status: 503 });
  await round(0.5); // 还没到点
  expect(requests).toHaveLength(1);
  for (const m of MEDIA_RETRY_MINUTES) await round(m);
  expect(requests).toHaveLength(1 + MEDIA_RETRY_MINUTES.length);
  expect(rows()[0]).toMatchObject({ status: "failed", next_at: null });
  expect(fs.readdirSync(path.join(dir, ".tmp"))).toEqual([]);
});

it("does not hold it against the files when X cannot be reached, and stops that round", async () => {
  save(A, [1, 2, 3, 4, 5, 6].map((n) => post(n, A)));
  answer = () => {
    throw new TypeError("fetch failed", { cause: Object.assign(new Error("x"), { code: "ENOTFOUND" }) });
  };
  await round();
  expect(requests.length).toBeLessThanOrEqual(2);
  expect(rows().every((r) => r.status === "pending" && r.attempts === 0)).toBe(true);
  expect(media.storage().paused).toContain("ENOTFOUND");
  answer = () => new Response("picture", { headers: JPEG });
  await round(10);
  expect(media.storage()).toMatchObject({ done: 6, paused: null });
});

it("waits while the disk is nearly full, counting the size of the next file", async () => {
  save(A, [post(1, A)]);
  free = MIN_FREE_BYTES + 3;
  await round();
  expect(rows()[0]).toMatchObject({ status: "pending", attempts: 0 });
  expect(media.storage().paused).toContain("磁盘");
  free = 2 * MIN_FREE_BYTES;
  await round(1);
  expect(rows()[0]!.status).toBe("done");
});

it("only talks to X's media servers, also after a redirect, and never keeps something that is not media", async () => {
  save(A, [post(1, A, { media: [{ ...photo(1), url: "http://127.0.0.1/secret" }] }), post(2, A), post(3, A)]);
  answer = (url) => (url.includes("p2") ? new Response("", { status: 302, headers: { location: "https://127.0.0.1/secret" } }) : new Response("<html>", { headers: { "content-type": "text/html" } }));
  await round();
  expect(requests.some((u) => u.includes("127.0.0.1"))).toBe(false);
  expect(rows()).toMatchObject([{ status: "failed" }, { status: "failed" }, { status: "pending", file: null }]);
});

it("follows a redirect within X's servers", async () => {
  save(A, [post(1, A)]);
  answer = (url) => (url.includes("p1") ? new Response("", { status: 301, headers: { location: "/media/moved.jpg" } }) : new Response("picture", { headers: JPEG }));
  await round();
  expect(requests[1]).toBe("https://pbs.twimg.com/media/moved.jpg");
  expect(rows()[0]!.status).toBe("done");
});

it("drops an unfinished download on exit and starts it over next time", async () => {
  save(A, [post(1, A)]);
  answer = () => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("pic")) }), { headers: JPEG });
  media.tick();
  await vi.waitFor(() => expect(fs.readdirSync(path.join(dir, ".tmp"))).toHaveLength(1));
  await media.stop();
  expect(rows()[0]).toMatchObject({ status: "pending", attempts: 0, error: null });
  fs.writeFileSync(path.join(dir, ".tmp", "9"), "left by a crash");
  media = make();
  media.recover();
  expect(fs.existsSync(path.join(dir, ".tmp"))).toBe(false);
  answer = () => new Response("picture", { headers: JPEG });
  await round();
  expect(rows()[0]!.status).toBe("done");
});

it("follows the setting for what is already stored, and keeps what another account still wants", async () => {
  const quoted = post(5, "1800000000000000009");
  save(A, [post(1, A, { quotedId: quoted.id }), quoted, post(2, A)]);
  save(B, [post(3, B, { quotedId: quoted.id }), quoted]);
  const state = () => Object.fromEntries((db.prepare("SELECT post_id, status FROM post_media").raw().all() as [string, string][]).map(([p, s]) => [Number(BigInt(p) - 1900000000000000000n), s]));
  db.prepare("UPDATE post_media SET status = 'done' WHERE post_id = ?").run(id(2));
  setMediaWanted(db, A, false);
  expect(state()).toEqual({ 1: "skipped", 2: "done", 3: "pending", 5: "pending" });
  db.prepare("UPDATE post_settings SET media = 0 WHERE account_id = ?").run(A);
  setMediaWanted(db, B, false);
  expect(state()).toEqual({ 1: "skipped", 2: "done", 3: "skipped", 5: "skipped" });
  setMediaWanted(db, A, true);
  expect(state()).toEqual({ 1: "pending", 2: "done", 3: "skipped", 5: "pending" });
});

it("serves a file whole or in part, and nothing that is not in the database", async () => {
  save(A, [post(1, A), post(2, A)]);
  answer = (url) => (url.includes("p1") ? new Response("picture", { headers: JPEG }) : new Response("", { status: 404 }));
  await round();
  const api = new Hono();
  addMediaRoutes(api, media);
  const whole = await api.request("/media/1");
  expect(whole.status).toBe(200);
  expect(await whole.text()).toBe("picture");
  expect(Object.fromEntries(whole.headers)).toMatchObject({ "content-type": "image/jpeg", "content-length": "7", "x-content-type-options": "nosniff", "accept-ranges": "bytes" });
  const part = await api.request("/media/1", { headers: { range: "bytes=2-4" } });
  expect([part.status, part.headers.get("content-range"), await part.text()]).toEqual([206, "bytes 2-4/7", "ctu"]);
  expect((await api.request("/media/1", { headers: { range: "bytes=7-" } })).status).toBe(416);
  for (const bad of ["2", "99", "0", "..%2F..%2Ftidemarx.sqlite", "1e3"]) expect((await api.request(`/media/${bad}`)).status).toBe(404);
  fs.rmSync(path.join(dir, id(1)), { recursive: true });
  expect((await api.request("/media/1")).status).toBe(404);
  expect((await (await api.request("/media")).json()) as MediaStorage).toMatchObject({ done: 1, failed: 1 });
});

it("reads byte ranges the way browsers write them", () => {
  expect(parseRange(undefined, 10)).toBeUndefined();
  expect(parseRange("bytes=0-", 10)).toEqual({ start: 0, end: 9 });
  expect(parseRange("bytes=0-1", 10)).toEqual({ start: 0, end: 1 });
  expect(parseRange("bytes=5-99", 10)).toEqual({ start: 5, end: 9 });
  expect(parseRange("bytes=-3", 10)).toEqual({ start: 7, end: 9 });
  expect(parseRange("bytes=-99", 10)).toEqual({ start: 0, end: 9 });
  expect(parseRange("bytes=-0", 10)).toBe("unsatisfiable");
  expect(parseRange("bytes=10-", 10)).toBe("unsatisfiable");
  for (const odd of ["bytes=4-2", "bytes=0-1,3-4", "bytes=-", "items=0-1"]) expect(parseRange(odd, 10)).toBeUndefined();
});

// ---- 下载进度 ----

it("reports each download as it comes in, and how far the batch has got", async () => {
  save(A, [post(1, A, { media: [photo(1), video(2)] }), post(2, A, { media: [photo(3)] })]);
  expect(media.activity()).toEqual({
    active: [], batch: null, bytesPerSecond: 0, pending: { photo: 2, video: 1, gif: 0 }, retrying: 0, retryAt: null, failed: 0, paused: null,
  });
  let more!: () => void;
  answer = (url) =>
    url.includes("video")
      ? new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode("mov"));
              more = () => (c.enqueue(new TextEncoder().encode("ing")), c.close());
            },
          }),
          { headers: { "content-type": "video/mp4", "content-length": "6" } },
        )
      : new Response("picture", { headers: { ...JPEG, "content-length": "7" } });
  media.tick();
  await vi.waitFor(() => expect(media.activity().batch?.done).toBe(2));
  const during = media.activity();
  expect(during.active).toEqual([{ id: expect.any(Number), postId: id(1), authorId: A, kind: "video", bytes: 3, total: 6 }]);
  expect(during).toMatchObject({ batch: { startedAt: clock.toISOString(), done: 2, failed: 0, bytes: 17 }, pending: { photo: 0, video: 1, gif: 0 } });
  more();
  await media.settled();
  expect(media.activity()).toMatchObject({ active: [], batch: null, pending: { photo: 0, video: 0, gif: 0 } });
});

it("tells downloads that wait for another try from the ones given up", async () => {
  save(A, [post(1, A, { media: [photo(1), photo(2)] })]);
  answer = (url) => new Response("", { status: url.includes("p1") ? 500 : 404 });
  await round();
  expect(media.activity()).toMatchObject({
    pending: { photo: 1 }, retrying: 1, retryAt: new Date(clock.getTime() + MEDIA_RETRY_MINUTES[0] * 60_000).toISOString(), failed: 1,
  });
});
