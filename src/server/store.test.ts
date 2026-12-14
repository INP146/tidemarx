import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Snapshot } from "../shared/snapshot";
import { type DB, openDatabase } from "./db";
import { currentList, ImportRejected, importSnapshot } from "./store";

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
});
afterEach(() => db.close());

const snap = (takenAt: string, followers: string[], following: string[] = []): Snapshot => ({
  account: { id: "100", username: "me", displayName: "Me" },
  takenAt,
  followers,
  following,
});

const events = () =>
  db
    .prepare("SELECT kind, user_id, type, not_before, not_after FROM events ORDER BY seq")
    .all() as { kind: string; user_id: string; type: string; not_before: string | null; not_after: string }[];

describe("importSnapshot", () => {
  it("records a baseline as follows with unknown start time, oldest first", () => {
    const r = importSnapshot(db, snap("2026-01-01T00:00:00Z", ["3", "2", "1"], ["9"]), "archive");
    expect(r.baseline).toBe(true);
    expect(r.follower).toEqual({ followed: 3, unfollowed: 0, refollowed: 0, total: 3 });
    expect(r.following).toEqual({ followed: 1, unfollowed: 0, refollowed: 0, total: 1 });
    expect(events().filter((e) => e.kind === "follower").map((e) => e.user_id)).toEqual(["1", "2", "3"]);
    expect(events().every((e) => e.not_before === null && e.not_after === "2026-01-01T00:00:00.000Z")).toBe(true);
    expect(currentList(db, "100", "follower")).toEqual(["3", "2", "1"]);
  });

  it("stores only the changes between snapshots, within the snapshot window", () => {
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["3", "2", "1"]), "archive");
    const before = events().length;
    const r = importSnapshot(db, snap("2026-02-01T00:00:00Z", ["5", "4", "3", "1"]), "archive");
    expect(r).toMatchObject({ baseline: false, previousTakenAt: "2026-01-01T00:00:00.000Z" });
    expect(r.follower).toEqual({ followed: 2, unfollowed: 1, refollowed: 0, total: 4 });
    expect(events().slice(before)).toEqual([
      { kind: "follower", user_id: "2", type: "unfollow", not_before: "2026-01-01T00:00:00.000Z", not_after: "2026-02-01T00:00:00.000Z" },
      { kind: "follower", user_id: "4", type: "follow", not_before: "2026-01-01T00:00:00.000Z", not_after: "2026-02-01T00:00:00.000Z" },
      { kind: "follower", user_id: "5", type: "follow", not_before: "2026-01-01T00:00:00.000Z", not_after: "2026-02-01T00:00:00.000Z" },
    ]);
  });

  it("records a snapshot with no changes but writes no events", () => {
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["1"]), "archive");
    const r = importSnapshot(db, snap("2026-02-01T00:00:00Z", ["1"]), "archive");
    expect(r.follower).toEqual({ followed: 0, unfollowed: 0, refollowed: 0, total: 1 });
    expect(events()).toHaveLength(1);
    expect(db.prepare("SELECT COUNT(*) FROM snapshots").pluck().get()).toBe(2);
  });

  it("writes unfollow + follow for a refollow, and keeps the order right afterwards", () => {
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["3", "2", "1"]), "archive");
    const r = importSnapshot(db, snap("2026-02-01T00:00:00Z", ["1", "3", "2"]), "archive");
    expect(r.follower.refollowed).toBe(1);
    expect(currentList(db, "100", "follower")).toEqual(["1", "3", "2"]);
    // 下一次快照不变时，不应再误判。
    const r3 = importSnapshot(db, snap("2026-03-01T00:00:00Z", ["1", "3", "2"]), "archive");
    expect(r3.follower).toEqual({ followed: 0, unfollowed: 0, refollowed: 0, total: 3 });
  });

  it("rejects duplicate and older snapshots without writing anything", () => {
    importSnapshot(db, snap("2026-02-01T00:00:00Z", ["1"]), "archive");
    const n = events().length;
    for (const t of ["2026-02-01T00:00:00.000Z", "2026-01-01T00:00:00Z"]) {
      expect(() => importSnapshot(db, snap(t, ["2", "1"]), "archive")).toThrow(ImportRejected);
    }
    expect(events()).toHaveLength(n);
  });

  it("interprets a new follow below a moved person as follow-then-refollow", () => {
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["3", "2", "1"]), "archive");
    const r = importSnapshot(db, snap("2026-02-01T00:00:00Z", ["3", "x", "2", "1"]), "archive");
    expect(r.follower).toEqual({ followed: 1, unfollowed: 0, refollowed: 1, total: 4 });
    expect(currentList(db, "100", "follower")).toEqual(["3", "x", "2", "1"]);
  });

  it("rolls back everything when the write cannot reproduce the snapshot", () => {
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["1"]), "archive");
    const n = events().length;
    // 模拟写入逻辑出错：在事务里插一条会让结果对不上的事件。
    db.exec(`CREATE TRIGGER sabotage AFTER INSERT ON events WHEN NEW.user_id = '2'
             BEGIN INSERT INTO events (account_id, kind, user_id, type, not_after)
                   VALUES (NEW.account_id, NEW.kind, '666', 'follow', NEW.not_after); END`);
    expect(() => importSnapshot(db, snap("2026-02-01T00:00:00Z", ["2", "1"]), "archive")).toThrow(/不一致/);
    expect(events()).toHaveLength(n);
    expect(db.prepare("SELECT COUNT(*) FROM snapshots").pluck().get()).toBe(1);
  });

  it("keeps accounts separate", () => {
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["1"]), "archive");
    importSnapshot(db, { ...snap("2026-01-01T00:00:00Z", ["2"]), account: { id: "200", username: "alt", displayName: "" } }, "archive");
    expect(currentList(db, "100", "follower")).toEqual(["1"]);
    expect(currentList(db, "200", "follower")).toEqual(["2"]);
  });
});

describe("randomized history", () => {
  // 简单的可复现伪随机数。
  function rng(seed: number) {
    return () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  }

  it.each([1, 42, 2026, 31337, 99991])("reproduces every snapshot and never misses a follow or unfollow (seed %i)", (seed) => {
    const rand = rng(seed);
    let list: string[] = []; // 越靠前越晚关注
    let nextId = 1;
    for (let round = 0; round < 60; round++) {
      const truth = { followed: new Set<string>(), unfollowed: new Set<string>(), refollowed: new Set<string>() };
      const ops = round === 0 ? 200 : 1 + Math.floor(rand() * 15);
      for (let k = 0; k < ops; k++) {
        const r = rand();
        if (r < 0.45 || list.length === 0) {
          const id = String(nextId++);
          list.unshift(id);
          truth.followed.add(id);
        } else if (r < 0.8) {
          const [id] = list.splice(Math.floor(rand() * list.length), 1);
          if (truth.followed.has(id!)) truth.followed.delete(id!);
          else truth.unfollowed.add(id!);
        } else {
          const [id] = list.splice(Math.floor(rand() * list.length), 1);
          list.unshift(id!);
          if (!truth.followed.has(id!)) {
            truth.unfollowed.delete(id!);
            truth.refollowed.add(id!);
          }
        }
      }
      const takenAt = new Date(Date.UTC(2026, 0, 1 + round)).toISOString();
      const r = importSnapshot(db, snap(takenAt, [...list]), "archive");
      expect(currentList(db, "100", "follower")).toEqual(list);
      if (round > 0) {
        // 新关注和取关能精确算出；“取关后又关注”只能识别出位置变了的那些。
        expect(r.follower.followed).toBe(truth.followed.size);
        expect(r.follower.unfollowed).toBe(truth.unfollowed.size);
        expect(r.follower.refollowed).toBeLessThanOrEqual(truth.refollowed.size);
      }
    }
  });
});
