import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { applyMoves, MOVES_FILE, planMoves, undoMoves } from "./archivexMedia";

const P1 = "1900000000000000001";
const P2 = "1900000000000000002";
let root: string;
let from: string;
let to: string;
let dbFile: string;

function write(file: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
const img = (n: string) => `https://pbs.twimg.com/media/${n}.jpg`;
const vid = (n: string) => `https://video.twimg.com/${n}.mp4`;

function database(version = 3) {
  const db = new Database(dbFile);
  db.exec(`PRAGMA user_version = ${version};
    CREATE TABLE posts (tweet_id TEXT PRIMARY KEY, raw_json_path TEXT);
    CREATE TABLE media (id INTEGER PRIMARY KEY, owner_tweet_id TEXT, source_url TEXT, local_path TEXT, download_status TEXT, media_type TEXT, sha256 TEXT, created_at TEXT);`);
  return db;
}
function post(db: Database.Database, id: string, media: object, files: [url: string, name: string][]) {
  write(path.join(from, "posts", id, "raw.json"), JSON.stringify({ id_str: id, media }));
  db.prepare("INSERT INTO posts VALUES (?, ?)").run(id, `posts/${id}/raw.json`);
  for (const [url, name] of files) {
    write(path.join(from, "posts", id, name), name);
    db.prepare("INSERT INTO media (owner_tweet_id, source_url, local_path, download_status, media_type, sha256) VALUES (?, ?, ?, 'completed', '', ?)").run(id, url, `posts/${id}/${name}`, `sha of ${name.replace("copy-", "")}`);
  }
}
const read = (...p: string[]) => fs.readFileSync(path.join(...p), "utf8");
const reasons = (left: { reason: string }[]) => left.map((l) => l.reason).sort();

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "tidemarx-ax-"));
  from = path.join(root, "archive");
  to = path.join(root, "media");
  dbFile = path.join(root, "archive.sqlite3");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it("numbers files photos first, then videos, then GIFs, whatever order they were stored in", async () => {
  const db = database();
  post(db, P1, { photos: [{ url: img("a") }, { url: img("b") }], videos: [{ variants: [{ url: vid("low") }, { url: vid("high") }] }], animated: [{ videoUrl: vid("gif") }] }, [
    [vid("gif"), "gif.mp4"],
    [`${vid("high")}?tag=1`, "high.mp4"], // 参数和 JSON 里的不同，是同一个文件
    [img("b"), "b.JPEG"],
    [img("a"), "a.jpg"],
  ]);
  db.close();
  const plan = await planMoves(dbFile, from, to);
  expect(plan.left).toEqual([]);
  expect(fs.existsSync(to)).toBe(false); // 只报告时什么都不建

  applyMoves(plan.moves, from, to);
  expect(fs.readdirSync(path.join(to, P1)).sort()).toEqual(["0.jpg", "1.jpg", "2.mp4", "3.mp4"]);
  expect(["0.jpg", "1.jpg", "2.mp4", "3.mp4"].map((f) => read(to, P1, f))).toEqual(["a.jpg", "b.JPEG", "high.mp4", "gif.mp4"]);
  expect(fs.readdirSync(path.join(from, "posts", P1))).toEqual(["raw.json"]);
});

it("puts files the post no longer lists after the ones it does", async () => {
  const db = database();
  post(db, P1, { photos: [{ url: img("a") }] }, [[vid("dropped"), "dropped.mp4"], [img("a"), "a.jpg"]]);
  db.close();
  expect((await planMoves(dbFile, from, to)).moves).toEqual([
    { from: `posts/${P1}/a.jpg`, to: path.join(P1, "0.jpg") },
    { from: `posts/${P1}/dropped.mp4`, to: path.join(P1, "1.mp4") },
  ]);
});

it("leaves alone what it cannot place, and never overwrites", async () => {
  const db = database();
  post(db, P1, { photos: [{ url: img("a") }, { url: img("gone") }, { url: img("odd") }] }, [
    [img("a"), "a.jpg"],
    [img("copy"), "copy-a.jpg"], // 同一张图又下载了一次
    [img("gone"), "gone.jpg"],
    [img("odd"), "odd.exe"],
  ]);
  post(db, P2, { photos: [{ url: img("c") }] }, [[img("c"), "c.jpg"]]);
  db.close();
  fs.rmSync(path.join(from, "posts", P1, "gone.jpg"));
  fs.rmSync(path.join(from, "posts", P2, "raw.json"));
  write(path.join(to, P1, "0.jpg"), "already here");

  const plan = await planMoves(dbFile, from, to);
  expect(plan.moves).toEqual([]);
  expect(reasons(plan.left)).toEqual(reasons([{ reason: "新位置已经有文件" }, { reason: "和同一条帖子里的另一个文件内容一样" }, { reason: "数据库里有，文件不在" }, { reason: "不认识的扩展名" }, { reason: "读不到帖子的原始 JSON，定不了序号" }]));
  expect(() => applyMoves([{ from: `posts/${P1}/a.jpg`, to: `${P1}/0.jpg` }], from, to)).toThrow(/没有覆盖/);
  expect(read(to, P1, "0.jpg")).toBe("already here");
  expect(read(from, "posts", P1, "a.jpg")).toBe("a.jpg");
});

it("continues after being interrupted, and undoes everything", async () => {
  const db = database();
  post(db, P1, { photos: [{ url: img("a") }, { url: img("b") }] }, [[img("a"), "a.jpg"], [img("b"), "b.jpg"]]);
  db.close();
  const first = await planMoves(dbFile, from, to);
  applyMoves(first.moves, from, to);
  // 断在中间：对照表记了两个，只动了一个。
  fs.renameSync(path.join(to, P1, "1.jpg"), path.join(from, "posts", P1, "b.jpg"));

  const second = await planMoves(dbFile, from, to);
  expect(second).toMatchObject({ done: 1, moves: [{ from: `posts/${P1}/b.jpg`, to: path.join(P1, "1.jpg") }] });
  applyMoves(second.moves, from, to);
  expect(await planMoves(dbFile, from, to)).toMatchObject({ done: 2, moves: [], left: [] });
  expect(read(to, MOVES_FILE).trim().split("\n")).toHaveLength(3);

  expect(undoMoves(from, to)).toEqual({ restored: 2, skipped: 0 });
  expect(read(from, "posts", P1, "a.jpg")).toBe("a.jpg");
  expect(read(from, "posts", P1, "b.jpg")).toBe("b.jpg");
});

it("refuses other database versions and paths outside the directory", async () => {
  database(2).close();
  await expect(planMoves(dbFile, from, to)).rejects.toThrow(/user_version = 3/);
  fs.mkdirSync(from, { recursive: true });
  expect(() => applyMoves([{ from: "../archive.sqlite3", to: "1/0.jpg" }], from, to)).toThrow(/目录外面/);
  expect(fs.existsSync(dbFile)).toBe(true);
});
