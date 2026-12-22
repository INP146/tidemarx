import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Snapshot } from "../../shared/snapshot";
import { type DB, openDatabase } from "../db";
import { checkSnapshot, currentList, ImportRejected, importOrCheck, importSnapshot, listSnapshots, mutualEntries, seenEntries, seenStates } from "./store";
import { getAccount } from "../accounts";
import { listAccounts } from "../accountSummary";
import { handleHistory } from "../handles";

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
    .prepare("SELECT kind, user_id, type, not_before, not_after FROM follow_events ORDER BY seq")
    .all() as { kind: string; user_id: string; type: string; not_before: string | null; not_after: string }[];

describe("importSnapshot", () => {
  it("records a baseline as follows with unknown start time, oldest first", () => {
    const r = importSnapshot(db, snap("2026-01-01T00:00:00Z", ["3", "2", "1"], ["9"]), "archive");
    expect(r.baseline).toBe(true);
    // 基线不列出 ID，只给人数。
    expect(r.follower).toEqual({ total: 3, followed: [], unfollowed: [], refollowed: [], mutual: [] });
    expect(r.following).toEqual({ total: 1, followed: [], unfollowed: [], refollowed: [], mutual: [] });
    expect(events().filter((e) => e.kind === "follower").map((e) => e.user_id)).toEqual(["1", "2", "3"]);
    expect(events().every((e) => e.not_before === null && e.not_after === "2026-01-01T00:00:00.000Z")).toBe(true);
    expect(currentList(db, "100", "follower")).toEqual(["3", "2", "1"]);
  });

  it("stores only the changes between snapshots, within the snapshot window", () => {
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["3", "2", "1"]), "archive");
    const before = events().length;
    const r = importSnapshot(db, snap("2026-02-01T00:00:00Z", ["5", "4", "3", "1"]), "archive");
    expect(r).toMatchObject({ baseline: false, previousTakenAt: "2026-01-01T00:00:00.000Z" });
    expect(r.follower).toEqual({ total: 4, followed: ["5", "4"], unfollowed: ["2"], refollowed: [], mutual: [] });
    expect(events().slice(before)).toEqual([
      { kind: "follower", user_id: "2", type: "unfollow", not_before: "2026-01-01T00:00:00.000Z", not_after: "2026-02-01T00:00:00.000Z" },
      { kind: "follower", user_id: "4", type: "follow", not_before: "2026-01-01T00:00:00.000Z", not_after: "2026-02-01T00:00:00.000Z" },
      { kind: "follower", user_id: "5", type: "follow", not_before: "2026-01-01T00:00:00.000Z", not_after: "2026-02-01T00:00:00.000Z" },
    ]);
  });

  it("records a snapshot with no changes but writes no events", () => {
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["1"]), "archive");
    const r = importSnapshot(db, snap("2026-02-01T00:00:00Z", ["1"]), "archive");
    expect(r.follower).toEqual({ total: 1, followed: [], unfollowed: [], refollowed: [], mutual: [] });
    expect(events()).toHaveLength(1);
    expect(db.prepare("SELECT COUNT(*) FROM follow_snapshots").pluck().get()).toBe(2);
  });

  it("treats someone who only moved as no change, and keeps them where they were", () => {
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["3", "2", "1"]), "archive");
    const n = events().length;
    const r = importSnapshot(db, snap("2026-02-01T00:00:00Z", ["1", "3", "2"]), "archive");
    expect(r.follower).toEqual({ total: 3, followed: [], unfollowed: [], refollowed: [], mutual: [] });
    expect(events()).toHaveLength(n);
    expect(currentList(db, "100", "follower")).toEqual(["3", "2", "1"]);
  });

  it("reports a refollow when someone unfollowed in one snapshot comes back in a later one", () => {
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["3", "2", "1"]), "archive");
    importSnapshot(db, snap("2026-02-01T00:00:00Z", ["3", "2"]), "archive");
    importSnapshot(db, snap("2026-03-01T00:00:00Z", ["3", "2"]), "archive");
    const r = importSnapshot(db, snap("2026-04-01T00:00:00Z", ["4", "1", "3", "2"]), "archive");
    expect(r.follower).toEqual({ total: 4, followed: ["4"], unfollowed: [], refollowed: ["1"], mutual: [] });
    expect(currentList(db, "100", "follower")).toEqual(["4", "1", "3", "2"]);
  });

  it("rejects duplicate and older snapshots without writing anything", () => {
    importSnapshot(db, snap("2026-02-01T00:00:00Z", ["1"]), "archive");
    const n = events().length;
    for (const t of ["2026-02-01T00:00:00.000Z", "2026-01-01T00:00:00Z"]) {
      expect(() => importSnapshot(db, snap(t, ["2", "1"]), "archive")).toThrow(ImportRejected);
    }
    expect(events()).toHaveLength(n);
  });

  it("puts a new follow found in the middle of the list on top", () => {
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["3", "2", "1"]), "archive");
    const r = importSnapshot(db, snap("2026-02-01T00:00:00Z", ["3", "x", "2", "1"]), "archive");
    expect(r.follower).toEqual({ total: 4, followed: ["x"], unfollowed: [], refollowed: [], mutual: [] });
    expect(currentList(db, "100", "follower")).toEqual(["x", "3", "2", "1"]);
  });

  it("rolls back everything when the write cannot reproduce the snapshot", () => {
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["1"]), "archive");
    const n = events().length;
    // 模拟写入逻辑出错：在事务里插一条会让结果对不上的事件。
    db.exec(`CREATE TRIGGER sabotage AFTER INSERT ON follow_events WHEN NEW.user_id = '2'
             BEGIN INSERT INTO follow_events (account_id, kind, user_id, type, not_after)
                   VALUES (NEW.account_id, NEW.kind, '666', 'follow', NEW.not_after); END`);
    expect(() => importSnapshot(db, snap("2026-02-01T00:00:00Z", ["2", "1"]), "archive")).toThrow(/不一致/);
    expect(events()).toHaveLength(n);
    expect(db.prepare("SELECT COUNT(*) FROM follow_snapshots").pluck().get()).toBe(1);
  });

  it("keeps accounts separate", () => {
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["1"]), "archive");
    importSnapshot(db, { ...snap("2026-01-01T00:00:00Z", ["2"]), account: { id: "200", username: "alt", displayName: "" } }, "archive");
    expect(currentList(db, "100", "follower")).toEqual(["1"]);
    expect(currentList(db, "200", "follower")).toEqual(["2"]);
  });
});

describe("importOrCheck", () => {
  const history = () => {
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["3", "2", "1"], ["8"]), "archive");
    // 1 月到 3 月：4 新关注，2 取关，1 挪了位置（不算变化）；正在关注没变。
    importSnapshot(db, snap("2026-03-01T00:00:00Z", ["1", "4", "3"], ["8"]), "archive");
  };

  it("imports a snapshot newer than the latest one", () => {
    history();
    const r = importOrCheck(db, snap("2026-04-01T00:00:00Z", ["5", "1", "4", "3"], ["8"]), "archive");
    expect(r).toMatchObject({ outcome: "imported", changes: { follower: { followed: ["5"] } } });
  });

  it("checks an older snapshot against the lists around it and writes nothing", () => {
    history();
    const n = events().length;
    // 2 月时 4 已经关注、2 还没取关：变过的人在不在都说得通；1 和 3 没变过，必须在。顺序不核对。
    const r = importOrCheck(db, snap("2026-02-01T00:00:00Z", ["4", "1", "2", "3"], ["8"]), "archive");
    expect(r).toEqual({
      outcome: "checked",
      check: {
        takenAt: "2026-02-01T00:00:00.000Z",
        previousTakenAt: "2026-01-01T00:00:00.000Z",
        nextTakenAt: "2026-03-01T00:00:00.000Z",
        consistent: true,
        follower: { total: 4, compared: 2, changed: 2, missing: [], extra: [] },
        following: { total: 1, compared: 1, changed: 0, missing: [], extra: [] },
      },
    });
    expect(events()).toHaveLength(n);
    expect(db.prepare("SELECT COUNT(*) FROM follow_snapshots").pluck().get()).toBe(2);
  });

  it("remembers the handle in an older archive without changing the current one", () => {
    history();
    const older = snap("2026-02-01T00:00:00Z", ["3", "1"], ["8"]);
    importOrCheck(db, { ...older, account: { ...older.account, username: "me_before" } }, "archive");
    expect(getAccount(db, "100")!.username).toBe("me");
    expect(handleHistory(db, "100").map((h) => h.username)).toEqual(["me", "me_before", "me"]);
  });

  it("reports people who never changed but are missing, and people nobody recorded", () => {
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["3", "2", "1"]), "archive");
    importSnapshot(db, snap("2026-03-01T00:00:00Z", ["4", "3", "2", "1"]), "archive");
    const missing = checkSnapshot(db, snap("2026-02-01T00:00:00Z", ["3", "1"]));
    expect(missing.consistent).toBe(false);
    expect(missing.follower).toMatchObject({ missing: ["2"], extra: [] });
    const extra = checkSnapshot(db, snap("2026-02-01T00:00:00Z", ["9", "3", "2", "1"]));
    expect(extra.follower).toMatchObject({ missing: [], extra: ["9"] });
  });

  it("uses the lists right before and after, not the first and latest", () => {
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["1"]), "archive");
    importSnapshot(db, snap("2026-02-01T00:00:00Z", ["2", "1"]), "archive");
    importSnapshot(db, snap("2026-04-01T00:00:00Z", ["3", "2"]), "archive");
    importSnapshot(db, snap("2026-05-01T00:00:00Z", ["3", "2"]), "archive");
    // 3 月：2 已经在（2 月之前就关注了），1 和 3 在这段里变过。
    const r = checkSnapshot(db, snap("2026-03-01T00:00:00Z", ["2", "1"]));
    expect(r).toMatchObject({ previousTakenAt: "2026-02-01T00:00:00.000Z", nextTakenAt: "2026-04-01T00:00:00.000Z", consistent: true });
    expect(r.follower).toMatchObject({ compared: 1, changed: 2 });
    expect(checkSnapshot(db, snap("2026-03-01T00:00:00Z", ["1"])).follower.missing).toEqual(["2"]);
  });

  it("rejects a duplicate and a snapshot older than the first one", () => {
    history();
    expect(() => importOrCheck(db, snap("2026-01-01T00:00:00Z", ["1"]), "archive")).toThrow(/已经导入过了/);
    expect(() => importOrCheck(db, snap("2025-12-01T00:00:00Z", ["1"]), "archive")).toThrow(/第一次快照/);
  });
});

describe("read queries", () => {
  it("rebuilds every snapshot's changes and totals from events, including empty snapshots", () => {
    const results = [
      importSnapshot(db, snap("2026-01-01T00:00:00Z", ["3", "2", "1"], ["9"]), "archive"),
      importSnapshot(db, snap("2026-02-01T00:00:00Z", ["1", "3"], ["9"]), "archive"),
      importSnapshot(db, snap("2026-03-01T00:00:00Z", ["1", "3"], []), "archive"),
      importSnapshot(db, snap("2026-04-01T00:00:00Z", ["5", "4", "2", "1", "3"], []), "archive"),
    ];
    // 时间线和导入时的返回值出自同一个函数，应该完全一样。
    expect(listSnapshots(db, "100")).toEqual(results.reverse());
    expect(results.map((r) => [r.follower.total, r.following.total])).toEqual([[5, 0], [2, 0], [2, 1], [3, 1]]);
    expect(results[2]!.follower).toEqual({ total: 2, followed: [], unfollowed: ["2"], refollowed: [], mutual: [] });
    expect(results[0]!.follower).toEqual({ total: 5, followed: ["5", "4"], unfollowed: [], refollowed: ["2"], mutual: [] });
  });

  it("summarizes each account from its latest snapshot", () => {
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["2", "1"], ["9"]), "archive");
    importSnapshot(db, snap("2026-02-01T00:00:00Z", ["1"], ["9"]), "archive");
    importSnapshot(db, { ...snap("2026-01-15T00:00:00Z", ["5"]), account: { id: "200", username: "alt", displayName: "Alt" } }, "archive");
    const dates = { addedAt: expect.any(String), stoppedAt: null, posts: { stored: 0, enabled: false } };
    expect(listAccounts(db)).toEqual([
      { id: "200", username: "alt", displayName: "Alt", ...dates, snapshots: 1, lastTakenAt: "2026-01-15T00:00:00.000Z", followers: 1, following: 0 },
      { id: "100", username: "me", displayName: "Me", ...dates, snapshots: 2, lastTakenAt: "2026-02-01T00:00:00.000Z", followers: 1, following: 1 },
    ]);
    expect(listSnapshots(db, "200")).toHaveLength(1);
  });
});

describe("mutualEntries", () => {
  it("lists people on both lists, latest to become mutual first, with the later follow's window", () => {
    // 基线：1、2、3 关注我，我关注 3、4。3 从基线起就是互关。
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["3", "2", "1"], ["4", "3"]), "archive");
    // 2 月：我关注了 1（1 早就关注我），4 关注了我（我早就关注 4）。
    importSnapshot(db, snap("2026-02-01T00:00:00Z", ["4", "3", "2", "1"], ["1", "4", "3"]), "archive");
    // 3 月：我关注了 2（2 早就关注我），3 取关了我，不再是互关。
    importSnapshot(db, snap("2026-03-01T00:00:00Z", ["4", "2", "1"], ["2", "1", "4", "3"]), "archive");
    expect(mutualEntries(db, "100")).toEqual([
      { userId: "2", notBefore: "2026-02-01T00:00:00.000Z", notAfter: "2026-03-01T00:00:00.000Z" },
      // 1 和 4 同在 2 月成为互关，按 follower 列表的顺序（4 更晚关注我）。
      { userId: "4", notBefore: "2026-01-01T00:00:00.000Z", notAfter: "2026-02-01T00:00:00.000Z" },
      { userId: "1", notBefore: "2026-01-01T00:00:00.000Z", notAfter: "2026-02-01T00:00:00.000Z" },
    ]);
  });
});

describe("seenEntries", () => {
  it("lists everyone who ever appeared on either list, latest first appearance first", () => {
    // 基线：1、2 关注我，我关注 3。
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["2", "1"], ["3"]), "archive");
    // 2 月：2 取关了我，4 关注了我，我关注了 1（1 早就出现过）。
    importSnapshot(db, snap("2026-02-01T00:00:00Z", ["4", "1"], ["1", "3"]), "archive");
    // 3 月：我取关了 3，又关注了 5。
    importSnapshot(db, snap("2026-03-01T00:00:00Z", ["4", "1"], ["5", "1"]), "archive");
    expect(seenEntries(db, "100")).toEqual([
      { userId: "5", notBefore: "2026-02-01T00:00:00.000Z", notAfter: "2026-03-01T00:00:00.000Z" },
      { userId: "4", notBefore: "2026-01-01T00:00:00.000Z", notAfter: "2026-02-01T00:00:00.000Z" },
      // 基线里的按列表顺序（follower 先写入，越靠前越晚关注），已经不在的 2、3 也在。
      { userId: "3", notBefore: null, notAfter: "2026-01-01T00:00:00.000Z" },
      { userId: "2", notBefore: null, notAfter: "2026-01-01T00:00:00.000Z" },
      { userId: "1", notBefore: null, notAfter: "2026-01-01T00:00:00.000Z" },
    ]);
  });
});

describe("seenStates", () => {
  it("records every state after each snapshot and the current one", () => {
    // 基线：1 和我互关（基线先写 follower，不能因此记成“只关注我”），2 只关注我，我只关注 3。
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["2", "1"], ["3", "1"]), "archive");
    // 2 月：1 取关了我，2 取关了我，3 回关了我。
    importSnapshot(db, snap("2026-02-01T00:00:00Z", [], ["3", "1"]), "archive");
    // 3 月：我也取关了 1，2 又关注了我。
    importSnapshot(db, snap("2026-03-01T00:00:00Z", ["3", "2"], ["3"]), "archive");
    const states = Object.fromEntries([...seenStates(db, "100")].map(([id, s]) => [id, { past: [...s.past].sort(), now: s.now }]));
    expect(states).toEqual({
      "1": { past: ["following", "mutual", "none"], now: "none" },
      "2": { past: ["follower", "none"], now: "follower" },
      "3": { past: ["following", "mutual"], now: "mutual" },
    });
  });
});

describe("mutual changes", () => {
  it("marks changes that make or break a mutual relation", () => {
    // 基线：1、2、3 关注我，我关注 3、4、5。3 是互关。
    importSnapshot(db, snap("2026-01-01T00:00:00Z", ["3", "2", "1"], ["5", "4", "3"]), "archive");
    // 2 月：4 关注了我（我早就关注 4，成为互关）；
    // 3 取关了我（之前我关注 3，不再互关）；我取关了 5（5 没关注我，不算）；我关注了 2（2 早就关注我，成为互关）。
    // 6 和我同一次互相关注（两边都算）。
    importSnapshot(db, snap("2026-02-01T00:00:00Z", ["6", "4", "2", "1"], ["6", "2", "4", "3"]), "archive");
    // 3 月：2 取关了我，同一次我也取关了 2（变化前是互关，两边都算）；4 也取关了我（变化前是互关）。
    importSnapshot(db, snap("2026-03-01T00:00:00Z", ["6", "1"], ["6", "4", "3"]), "archive");
    // 4 月：4 又关注了我（取关后又关注，变化后又是互关）。
    importSnapshot(db, snap("2026-04-01T00:00:00Z", ["4", "6", "1"], ["6", "4", "3"]), "archive");
    const [apr, mar, feb] = listSnapshots(db, "100");
    expect(feb!.follower.mutual.sort()).toEqual(["4", "6", "3"].sort());
    expect(feb!.following.mutual.sort()).toEqual(["2", "6"]);
    expect(mar!.follower.mutual.sort()).toEqual(["2", "4"]);
    expect(mar!.following.mutual).toEqual(["2"]);
    expect(apr!.follower).toMatchObject({ refollowed: ["4"], mutual: ["4"] });
  });
});

describe("randomized history", () => {
  // 简单的可复现伪随机数。
  function rng(seed: number) {
    return () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  }

  it.each([1, 42, 2026, 31337, 99991])("reproduces every snapshot and classifies every change (seed %i)", (seed) => {
    const rand = rng(seed);
    let list: string[] = []; // 越靠前越晚关注
    const gone: string[] = []; // 取关过、现在不在的人
    const seen = new Set<string>(); // 在之前某次快照里出现过的人
    let nextId = 1;
    for (let round = 0; round < 60; round++) {
      const before = currentList(db, "100", "follower");
      const ops = round === 0 ? 200 : 1 + Math.floor(rand() * 15);
      for (let k = 0; k < ops; k++) {
        const r = rand();
        if (r < 0.35 || list.length === 0) {
          list.unshift(String(nextId++));
        } else if (r < 0.65) {
          gone.push(...list.splice(Math.floor(rand() * list.length), 1));
        } else if (r < 0.8) {
          // 区间里取关又关注：只是挪到最上面，比对看不出来。
          list.unshift(...list.splice(Math.floor(rand() * list.length), 1));
        } else if (gone.length > 0) {
          list.unshift(...gone.splice(Math.floor(rand() * gone.length), 1));
        }
      }
      const takenAt = new Date(Date.UTC(2026, 0, 1 + round)).toISOString();
      const r = importSnapshot(db, snap(takenAt, [...list]), "archive");
      const now = new Set(list);
      const added = list.filter((id) => !before.includes(id));
      // 新来的按快照里的先后排在最上面，没变的人留在原来的位置。
      expect(currentList(db, "100", "follower")).toEqual([...added, ...before.filter((id) => now.has(id))]);
      expect(r.follower.total).toBe(list.length);
      if (round > 0) {
        expect(r.follower.followed).toEqual(added.filter((id) => !seen.has(id)));
        expect(r.follower.refollowed).toEqual(added.filter((id) => seen.has(id)));
        expect(new Set(r.follower.unfollowed)).toEqual(new Set(before.filter((id) => !now.has(id))));
      }
      for (const id of list) seen.add(id);
    }
  });
});
