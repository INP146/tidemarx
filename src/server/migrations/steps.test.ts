import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { CHAIN } from "./chain";

// 按链取步骤，不按文件名：发布时 prepare 会把 0_1_0_to_next.ts 改成正式版本号。
const step = CHAIN.steps.find((s) => s.from === "0.1.0")!;

const ACCOUNT = "1800000000000000001";
const u = (n: number) => `18000000000000${String(n).padStart(5, "0")}`;

it("0.1.0 → next drops the unfollow + follow pairs inferred from list order, and nothing else", () => {
  const db = new Database(":memory:");
  db.exec(fs.readFileSync(path.join(import.meta.dirname, "schemas", "0.1.0", "tidemarx.sql"), "utf8"));
  db.prepare("INSERT INTO accounts (account_id, username, display_name) VALUES (?, 'me', 'Me')").run(ACCOUNT);
  const snapshot = (takenAt: string) =>
    Number(db.prepare("INSERT INTO snapshots (account_id, source, taken_at, imported_at) VALUES (?, 'archive', ?, ?)").run(ACCOUNT, takenAt, takenAt).lastInsertRowid);
  const event = (snapshotId: number, kind: string, user: number, type: string) =>
    db.prepare("INSERT INTO events (account_id, kind, user_id, type, not_after, snapshot_id) VALUES (?, ?, ?, ?, '2026-01-01T00:00:00.000Z', ?)").run(ACCOUNT, kind, u(user), type, snapshotId);

  const jan = snapshot("2026-01-01T00:00:00.000Z");
  for (const n of [1, 2, 3]) event(jan, "follower", n, "follow");
  event(jan, "following", 1, "follow");
  const feb = snapshot("2026-02-01T00:00:00.000Z");
  // 旧算法：1 挪到了最上面，记成取关后又关注；2 真的取关了。
  event(feb, "follower", 1, "unfollow");
  event(feb, "follower", 2, "unfollow");
  event(feb, "follower", 1, "follow");
  const mar = snapshot("2026-03-01T00:00:00.000Z");
  // 跨快照的取关后又关注：留着。同一个人另一种关系的事件也留着。
  event(mar, "follower", 2, "follow");
  event(mar, "following", 1, "unfollow");

  step.up({ db, hasWorker: false });

  const rows = db.prepare("SELECT snapshot_id, kind, user_id, type FROM events ORDER BY seq").all();
  expect(rows).toEqual([
    { snapshot_id: jan, kind: "follower", user_id: u(1), type: "follow" },
    { snapshot_id: jan, kind: "follower", user_id: u(2), type: "follow" },
    { snapshot_id: jan, kind: "follower", user_id: u(3), type: "follow" },
    { snapshot_id: jan, kind: "following", user_id: u(1), type: "follow" },
    { snapshot_id: feb, kind: "follower", user_id: u(2), type: "unfollow" },
    { snapshot_id: mar, kind: "follower", user_id: u(2), type: "follow" },
    { snapshot_id: mar, kind: "following", user_id: u(1), type: "unfollow" },
  ]);
  db.close();
});

it("0.1.2 → next moves follow data to its own tables without losing anything", () => {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = OFF"); // 和 migrate.ts 一样
  db.exec(fs.readFileSync(path.join(import.meta.dirname, "schemas", "0.1.2", "tidemarx.sql"), "utf8"));
  const t = "2026-01-01T00:00:00.000Z";
  db.exec(`
    INSERT INTO accounts VALUES ('${ACCOUNT}', 'me', 'Me');
    INSERT INTO snapshots VALUES (7, '${ACCOUNT}', 'graphql', '${t}', '${t}');
    INSERT INTO events VALUES (5, '${ACCOUNT}', 'follower', '${u(1)}', 'follow', NULL, '${t}', 7);
    INSERT INTO profiles (user_id, username, status, checked_at) VALUES ('${u(1)}', 'one', 'ok', '${t}');
    INSERT INTO auto_collect VALUES ('${ACCOUNT}', 'self', 12, 25, 1, 'trial', '${t}');
    INSERT INTO collect_runs VALUES (3, '${ACCOUNT}', 'scheduled', 'alt', '${t}', '${t}', 'ok', NULL, '{"r":1}', NULL, 7);
    INSERT INTO collect_runs VALUES (4, '${ACCOUNT}', 'trial', 'self', '${t}', '${t}', 'ok', 'm', '{"r":2}', '{"s":1}', NULL);
  `);

  CHAIN.steps.find((s) => s.from === "0.1.2")!.up({ db, hasWorker: false });

  const all = (sql: string) => db.prepare(sql).all();
  expect(all("SELECT snapshot_id, source FROM follow_snapshots")).toEqual([{ snapshot_id: 7, source: "graphql" }]);
  expect(all("SELECT seq, user_id, snapshot_id FROM follow_events")).toEqual([{ seq: 5, user_id: u(1), snapshot_id: 7 }]);
  // 旧资料照样在，新加的几项是空的（空 = 还没拿到过，详情页据此去补）。
  expect(all("SELECT username, banner_url, location, joined_at, followers_count, following_count, posts_count FROM profiles")).toEqual([
    { username: "one", banner_url: null, location: null, joined_at: null, followers_count: null, following_count: null, posts_count: null },
  ]);
  expect(all("SELECT * FROM auto_collect")).toEqual([
    { account_id: ACCOUNT, kind: "follows", via: "self", interval_hours: 12, jitter_percent: 25, align_to_day: 1, phase: "trial", next_run_at: t },
  ]);
  expect(all("SELECT * FROM collect_runs ORDER BY run_id")).toEqual([
    { run_id: 3, account_id: ACCOUNT, kind: "follows", purpose: "scheduled", via: "alt", started_at: t, finished_at: t, outcome: "ok", message: null },
    { run_id: 4, account_id: ACCOUNT, kind: "follows", purpose: "trial", via: "self", started_at: t, finished_at: t, outcome: "ok", message: "m" },
  ]);
  // 还没确认的试跑带着整份快照，也要过来，否则升级后确认不了。
  expect(all("SELECT * FROM follow_runs ORDER BY run_id")).toEqual([
    { run_id: 3, result: '{"r":1}', snapshot: null, snapshot_id: 7 },
    { run_id: 4, result: '{"r":2}', snapshot: '{"s":1}', snapshot_id: null },
  ]);
  expect(db.pragma("foreign_key_check")).toEqual([]);
  db.close();
});
