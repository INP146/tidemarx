import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Snapshot } from "../../shared/snapshot";
import { type DB, openDatabase } from "../db";
import { importSnapshot } from "./store";
import { filterTimeline, type FollowRecord, followTimeline, hasFollowEvents, mergeFollows } from "./timeline";

const day = (n: number) => `2026-01-${String(n).padStart(2, "0")}T00:00:00.000Z`;

describe("mergeFollows", () => {
  const A = "100";
  const B = "200";
  let seq = 0;
  /** A 关注（取关）B，由 A 的正在关注或 B 的关注者看到，在 (from, to] 这几天之间；from 为 null 是基线。 */
  const saw = (accountId: string, type: "follow" | "unfollow", from: number | null, to: number): FollowRecord => ({
    seq: ++seq,
    accountId,
    from: A,
    to: B,
    type,
    notBefore: from === null ? null : day(from),
    notAfter: day(to),
  });
  /** 从旧到新，方便读。 */
  const merge = (...records: FollowRecord[]) =>
    mergeFollows(records)
      .toReversed()
      .map((e) => [e.type, e.notBefore?.slice(8, 10) ?? null, e.notAfter.slice(8, 10), e.seenBy.length]);

  it("merges what both sides saw and narrows the time to where they agree", () => {
    expect(merge(saw(A, "follow", 1, 5), saw(B, "follow", 3, 8))).toEqual([["follow", "03", "05", 2]]);
  });

  it("uses the exact interval when the other side only has a baseline", () => {
    expect(merge(saw(A, "follow", 1, 5), saw(B, "follow", null, 8))).toEqual([["follow", "01", "05", 2]]);
    expect(merge(saw(A, "follow", null, 5), saw(B, "follow", null, 8))).toEqual([["follow", null, "05", 2]]);
  });

  it("keeps apart what cannot be the same thing", () => {
    // B 第一次看到时已经在关注，A 之后才看到关注：中间一定取关过，只是没看到。
    expect(merge(saw(A, "follow", 5, 8), saw(B, "follow", null, 3))).toEqual([
      ["follow", null, "03", 1],
      ["follow", "05", "08", 1],
    ]);
    // 首尾相接不算重叠：一次在 3 号及以前，一次在 3 号以后。
    expect(merge(saw(A, "follow", 1, 3), saw(B, "follow", 3, 5))).toHaveLength(2);
  });

  it("pairs one to one, latest first, when one side collects less often", () => {
    // B 只看到最终结果：1–10 号之间关注了；A 看到其间关注、取关、又关注。
    expect(merge(saw(A, "follow", 1, 2), saw(A, "unfollow", 3, 4), saw(A, "follow", 5, 6), saw(B, "follow", 1, 10))).toEqual([
      ["follow", "01", "02", 1],
      ["unfollow", "03", "04", 1],
      ["follow", "05", "06", 2],
    ]);
  });

  it("does not mix up directions, and marks following again after an unfollow", () => {
    const back: FollowRecord = { ...saw(B, "follow", 1, 5), from: B, to: A };
    expect(mergeFollows([saw(A, "follow", 1, 5), back])).toHaveLength(2);
    // 取关只有 A 看到，又关注只有 B 看到。
    const events = mergeFollows([saw(A, "follow", null, 1), saw(A, "unfollow", 1, 2), saw(B, "follow", 3, 4)]);
    expect(events.map((e) => [e.type, e.again])).toEqual([["follow", true], ["unfollow", false], ["follow", false]]);
  });

  it("accepts events with an exact time", () => {
    expect(merge(saw(A, "follow", 5, 5), saw(B, "follow", 1, 5))).toEqual([["follow", "05", "05", 2]]);
    expect(merge(saw(A, "follow", 5, 5), saw(B, "follow", 6, 8))).toHaveLength(2);
  });
});

describe("followTimeline", () => {
  const A = "100";
  const B = "200";
  const X = "1";
  let db: DB;
  const snap = (id: string, d: number, followers: string[], following: string[] = []) =>
    importSnapshot(db, { account: { id, username: `u${id}`, displayName: "" }, takenAt: day(d), followers, following } satisfies Snapshot, "archive");
  beforeEach(() => {
    db = openDatabase(":memory:");
    snap(A, 1, [X, "2"], ["3"]);
    snap(A, 5, ["2"], ["3", B]); // 取关：X；A 关注 B
    snap(B, 3, [X]);
    snap(B, 8, [X, A]); // B 也看到 A 关注了它
  });
  afterEach(() => db.close());

  it("gathers one person's events from every tracked account", () => {
    expect(followTimeline(db, X)).toEqual([
      { kind: "follow", type: "unfollow", from: X, to: A, notBefore: day(1), notAfter: day(5), again: false },
      { kind: "follow", type: "follow", from: X, to: B, notBefore: null, notAfter: day(3), again: false },
      { kind: "follow", type: "follow", from: X, to: A, notBefore: null, notAfter: day(1), again: false },
    ]);
  });

  it("limits them to one tracked account", () => {
    expect(followTimeline(db, X, B).map((e) => e.kind === "follow" && e.to)).toEqual([B]);
    expect(followTimeline(db, X, "999")).toEqual([]);
  });

  it("shows a tracked account's first snapshot as one row, and shared events once", () => {
    const shared = { kind: "follow", type: "follow", from: A, to: B, notBefore: day(3), notAfter: day(5), again: false };
    expect(followTimeline(db, A)).toEqual([
      shared,
      { kind: "follow", type: "unfollow", from: X, to: A, notBefore: day(1), notAfter: day(5), again: false },
      { kind: "follow-baseline", accountId: A, takenAt: day(1), followers: 2, following: 1 },
    ]);
    expect(followTimeline(db, B)).toEqual([shared, { kind: "follow-baseline", accountId: B, takenAt: day(3), followers: 1, following: 0 }]);
    // 从哪一边看都一样，也都用上了两边的记录。
    expect(followTimeline(db, A, B)).toEqual([shared]);
    expect(followTimeline(db, B, A)).toEqual([shared]);
  });

  it("folds an event into the first snapshot only when nobody knows when it happened", () => {
    snap("300", 9, [B]); // 300 的基线里有 B
    snap(B, 10, [X, A], ["300"]); // B 自己看到是 8–10 号之间关注的
    expect(followTimeline(db, "300")).toEqual([
      { kind: "follow", type: "follow", from: B, to: "300", notBefore: day(8), notAfter: day(9), again: false },
      { kind: "follow-baseline", accountId: "300", takenAt: day(9), followers: 1, following: 0 },
    ]);
  });

  it("filters by direction and type, counting each option under the other group's filter", () => {
    snap(A, 9, [X, "2"], ["3", B]); // X 又关注了
    const events = followTimeline(db, A); // X 又关注、A 关注 B、X 取关、第一次快照
    const all = filterTimeline(events, A, {});
    expect(all.items).toEqual(events);
    expect(all.counts).toEqual({ all: 4, direction: { out: 2, in: 3 }, type: { followed: 1, unfollowed: 1, refollowed: 1, baseline: 1 } });

    const incoming = filterTimeline(events, A, { direction: ["in"], type: ["unfollowed", "refollowed"] });
    expect(incoming.items.map((e) => e.kind === "follow" && [e.type, e.from])).toEqual([["follow", X], ["unfollow", X]]);
    expect(incoming.counts).toEqual({ all: 4, direction: { out: 0, in: 2 }, type: { followed: 0, unfollowed: 1, refollowed: 1, baseline: 1 } });
    // 第一次快照两个方向都有。
    for (const d of ["in", "out"] as const) expect(filterTimeline(events, A, { direction: [d], type: ["baseline"] }).items).toHaveLength(1);
  });

  it("knows who has anything to show", () => {
    snap("400", 1, []);
    expect([X, A, "400", "999"].map((id) => hasFollowEvents(db, id))).toEqual([true, true, true, false]);
  });
});
