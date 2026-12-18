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
