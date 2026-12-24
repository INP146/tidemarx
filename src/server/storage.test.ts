import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { saveAccount } from "./accounts";
import { type DB, openDatabase } from "./db";
import { homePaths, type Paths } from "./paths";
import { siteStorage } from "./storage";

const A = "1800000000000000001";
const B = "1800000000000000002";
const NOW = "2026-03-01T00:00:00.000Z";
const RECENT = "2026-02-20T00:00:00.000Z";
const OLD = "2025-01-01T00:00:00.000Z";

let db: DB;
let paths: Paths;
beforeEach(() => {
  db = openDatabase(":memory:");
  for (const id of [A, B]) saveAccount(db, id, OLD);
  paths = homePaths(fs.mkdtempSync(path.join(os.tmpdir(), "tidemarx-storage-")));
  fs.mkdirSync(path.dirname(paths.db), { recursive: true });
});
afterEach(() => {
  db.close();
  fs.rmSync(paths.home, { recursive: true, force: true });
});

const post = (id: string, media: [kind: string, bytes: number | null][], quoted: string | null = null) => {
  db.prepare("INSERT INTO posts (post_id, author_id, quoted_id, text, posted_at, direct, first_seen_at, seen_at) VALUES (?, ?, ?, '', ?, 1, ?, ?)").run(id, A, quoted, OLD, RECENT, RECENT);
  media.forEach(([kind, bytes], i) =>
    db.prepare("INSERT INTO post_media (post_id, position, kind, source_url, status, bytes) VALUES (?, ?, ?, '', ?, ?)").run(id, i, kind, bytes === null ? "pending" : "done", bytes),
  );
};
const item = (account: string, id: string, postId: string, at: string) =>
  db.prepare("INSERT INTO post_timeline (account_id, item_id, kind, post_id, at, first_seen_at) VALUES (?, ?, ?, ?, ?, ?)").run(account, id, id === postId ? "post" : "repost", postId, at, RECENT);

it("is all zeros before anything is stored", () => {
  const s = siteStorage(db, paths, undefined, NOW);
  expect(s).toMatchObject({ parts: { photo: { files: 0, bytes: 0 }, video: { files: 0, bytes: 0 }, gif: { files: 0, bytes: 0 }, database: { bytes: 0 }, backups: { bytes: 0 } }, accounts: [], largest: [], recentBytes: 0, mediaDisk: "same" });
  expect(s.disk!.totalBytes).toBeGreaterThanOrEqual(s.disk!.freeBytes);
});

it("counts a shared post once in the total, for each account that brought it, and only downloaded files", () => {
  post("1", [["photo", 10], ["video", 500]]);
  post("2", [["gif", 7], ["photo", null]], "1"); // 引用 1
  post("3", [["photo", 20]], "4");
  post("4", [["photo", 1]], "3"); // 互相引用也要停得下来
  item(A, "1", "1", OLD);
  item(A, "3", "3", OLD);
  item(B, "2", "2", RECENT);
  item(A, "8", "1", OLD); // 转发自己的
  item(B, "7", "1", OLD); // 自己也转发过引用的那条，还转发了两次，都不重复算
  item(B, "9", "1", OLD);
  const s = siteStorage(db, paths, undefined, NOW);
  expect(s.parts).toMatchObject({ photo: { files: 3, bytes: 31 }, video: { files: 1, bytes: 500 }, gif: { files: 1, bytes: 7 } });
  expect(s.accounts).toEqual([{ id: A, files: 4, bytes: 531 }, { id: B, files: 3, bytes: 517 }]);
  expect(s.largest.map((f) => [f.postId, f.kind, f.bytes])).toEqual([["1", "video", 500], ["3", "photo", 20], ["1", "photo", 10], ["2", "gif", 7], ["4", "photo", 1]]);
  // 旧帖子哪怕刚存下也不算平常的增长。
  expect(s.recentBytes).toBe(517);
});

it("measures the databases and backups, and says when the media drive is not there", () => {
  fs.writeFileSync(paths.db, "12345");
  fs.writeFileSync(`${paths.db}-wal`, "123");
  fs.mkdirSync(paths.workerData, { recursive: true });
  fs.writeFileSync(paths.workerDb, "12");
  fs.mkdirSync(path.join(paths.backups, "old"), { recursive: true });
  fs.writeFileSync(path.join(paths.backups, "old", "a.sqlite"), "1234567");
  expect(siteStorage(db, paths, undefined, NOW).parts).toMatchObject({ database: { bytes: 10 }, backups: { bytes: 7 } });
  expect(siteStorage(db, paths, paths.home, NOW).mediaDisk).toBe("same");
  expect(siteStorage(db, paths, path.join(paths.home, "unplugged"), NOW)).toMatchObject({ mediaDisk: null, disk: expect.any(Object) });
});
