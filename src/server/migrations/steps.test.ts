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
    UPDATE profiles SET seen_at = '2026-01-01T00:00:00Z';
    INSERT INTO auto_collect VALUES ('${ACCOUNT}', 'self', 12, 25, 1, 'trial', '${t}');
    INSERT INTO collect_runs VALUES (3, '${ACCOUNT}', 'scheduled', 'alt', '${t}', '${t}', 'ok', NULL, '{"r":1}', NULL, 7);
    INSERT INTO collect_runs VALUES (4, '${ACCOUNT}', 'trial', 'self', '${t}', '${t}', 'ok', 'm', '{"r":2}', '{"s":1}', NULL);
  `);

  CHAIN.steps.find((s) => s.from === "0.1.2")!.up({ db, hasWorker: false });

  const all = (sql: string) => db.prepare(sql).all();
  expect(all("SELECT snapshot_id, source FROM follow_snapshots")).toEqual([{ snapshot_id: 7, source: "graphql" }]);
  expect(all("SELECT seq, user_id, snapshot_id FROM follow_events")).toEqual([{ seq: 5, user_id: u(1), snapshot_id: 7 }]);
  // 旧资料照样在，新加的几项是空的（空 = 还没拿到过，详情页据此去补）。
  expect(all(`SELECT seen_at, banner_url, location, joined_at, followers_count, following_count, posts_count FROM profiles WHERE user_id = '${u(1)}'`)).toEqual([
    { seen_at: t, banner_url: null, location: null, joined_at: null, followers_count: null, following_count: null, posts_count: null },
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

it("0.1.2 → next turns stored handles into observations and keeps every name", () => {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = OFF");
  db.exec(fs.readFileSync(path.join(import.meta.dirname, "schemas", "0.1.2", "tidemarx.sql"), "utf8"));
  const at = (d: number) => `2026-01-0${d}T00:00:00.000Z`;
  const account = (n: number, username: string, displayName: string, takenAt?: string) => {
    db.prepare("INSERT INTO accounts VALUES (?, ?, ?)").run(u(n), username, displayName);
    if (takenAt) db.prepare("INSERT INTO snapshots (account_id, source, taken_at, imported_at) VALUES (?, 'archive', ?, ?)").run(u(n), takenAt, at(9));
  };
  const profile = (n: number, username: string | null, displayName: string | null, seenAt: string | null) =>
    db
      .prepare("INSERT INTO profiles (user_id, username, display_name, status, seen_at, checked_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(u(n), username, displayName, seenAt ? "ok" : "unavailable", seenAt, seenAt ?? at(8));
  account(1, "same", "Same", at(2)), profile(1, "Same", "Profile Name", at(4)); // 两处是同一个 handle
  account(2, "before", "Two", at(2)), profile(2, "after", "Two", at(4)); // 快照以后改了名
  account(3, "archive_only", "Three", at(2)); // 没有资料
  account(4, "gone", "Four", at(2)), profile(4, null, null, null); // X 上查不到，从没拿到过资料
  account(5, "waiting", ""), profile(5, "waiting", "Five", at(3)); // 按 handle 添加，还没有快照
  profile(6, "stranger", "Six", at(3)); // 没在追踪

  CHAIN.steps.find((s) => s.from === "0.1.2")!.up({ db, hasWorker: false });

  const handles = db.prepare("SELECT user_id, username, first_seen_at, last_seen_at FROM handle_observations ORDER BY user_id, first_seen_at").raw().all();
  expect(handles).toEqual([
    [u(1), "Same", at(2), at(4)],
    [u(2), "before", at(2), at(2)],
    [u(2), "after", at(4), at(4)],
    [u(3), "archive_only", at(2), at(2)],
    [u(4), "gone", at(2), at(2)],
    [u(5), "waiting", at(3), at(3)],
    [u(6), "stranger", at(3), at(3)],
  ]);
  expect(db.prepare("SELECT user_id, display_name, status FROM profiles ORDER BY user_id").raw().all()).toEqual([
    [u(1), "Profile Name", "ok"], [u(2), "Two", "ok"], [u(3), "Three", "ok"], [u(4), "Four", "unavailable"], [u(5), "Five", "ok"], [u(6), "Six", "ok"],
  ]);
  expect(db.prepare("SELECT account_id, added_at, stopped_at FROM accounts ORDER BY account_id").raw().all()).toEqual([
    [u(1), at(9), null], [u(2), at(9), null], [u(3), at(9), null], [u(4), at(9), null], [u(5), null, null],
  ]);
  db.close();
});

it("0.2.0-rc4 → next groups synced accounts by the interval they had, and leaves follows alone", () => {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = OFF");
  db.exec(fs.readFileSync(path.join(import.meta.dirname, "schemas", "0.2.0-rc4", "tidemarx.sql"), "utf8"));
  const t = "2026-01-01T00:00:00.000Z";
  const account = (n: number) => db.prepare("INSERT INTO accounts (account_id) VALUES (?)").run(u(n));
  const auto = (n: number, kind: string, via: string, hours: number, phase: string) =>
    db.prepare("INSERT INTO auto_collect VALUES (?, ?, ?, ?, 25, 1, ?, ?)").run(u(n), kind, via, hours, phase, phase === "on" ? t : null);
  for (const n of [1, 2, 3, 4, 5, 6]) account(n);
  auto(1, "posts", "alt", 6, "on");
  auto(2, "posts", "self", 24, "on");
  auto(3, "posts", "alt", 3, "on");
  auto(4, "posts", "alt", 3, "on");
  auto(5, "posts", "self", 12, "off"); // 关着的不进分组，也不为它建一个
  auto(6, "follows", "self", 12, "on"); // 只看关注
  auto(1, "follows", "alt", 24, "trial");
  for (const n of [1, 2, 3, 5]) db.prepare("INSERT INTO post_settings VALUES (?, 1, 0, 1, 0, ?)").run(u(n), u(900)); // 4 没有这一行

  CHAIN.steps.find((s) => s.from === "0.2.0-rc4")!.up({ db, hasWorker: false });

  const rows = (sql: string) => db.prepare(sql).raw().all();
  expect(rows("SELECT group_id, name, interval_hours, next_run_at FROM post_groups ORDER BY group_id")).toEqual([
    [1, "默认分组", 6, null], [2, "每 3 小时", 3, null], [3, "每 24 小时", 24, null],
  ]);
  expect(rows("SELECT account_id, group_id, via, replies, media, caught_up_to FROM post_settings ORDER BY account_id")).toEqual([
    [u(1), 1, "alt", 0, 0, u(900)], [u(2), 3, "self", 0, 0, u(900)], [u(3), 2, "alt", 0, 0, u(900)], [u(4), 2, "alt", 1, 1, null], [u(5), null, "self", 0, 0, u(900)],
  ]);
  expect(rows("SELECT * FROM follow_settings ORDER BY account_id")).toEqual([
    [u(1), "alt", 24, 25, 1, "trial", null], [u(6), "self", 12, 25, 1, "on", t],
  ]);
  expect(db.pragma("foreign_key_check")).toEqual([]);
  db.close();
});
