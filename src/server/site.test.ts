import { afterEach, beforeEach, expect, it } from "vitest";
import { type DB, openDatabase } from "./db";
import { followNotices, importSnapshot } from "./follows/store";
import { siteStats } from "./site";

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
});
afterEach(() => db.close());

const day = (d: number) => `2026-01-0${d}T00:00:00.000Z`;
const snap = (id: string, d: number, followers: string[], following: string[] = []) =>
  importSnapshot(db, { account: { id, username: `u${id}`, displayName: "" }, takenAt: day(d), followers, following }, "archive");

it("starts empty", () => {
  expect(siteStats(db)).toEqual({ accounts: { tracked: 0, stopped: 0 }, profiles: { total: 0, unavailable: 0 }, follows: { accounts: 0, snapshots: 0, people: 0, followed: 0, unfollowed: 0 }, posts: { accounts: 0, own: 0, reposts: 0, stored: 0, media: 0, mediaSaved: 0, mediaBytes: 0, gaps: 0 } });
  expect(followNotices(db)).toEqual([]);
});

it("lists snapshots with changes across accounts and counts the whole site", () => {
  snap("100", 1, ["1", "2"]);
  snap("200", 2, ["1"]);
  const quiet = snap("100", 3, ["1", "2"]); // 没有变化，不通知
  const b = snap("200", 4, ["2", "3"], ["9"]);
  const a = snap("100", 5, ["1"], []);
  expect(followNotices(db)).toEqual([
    {
      kind: "follow-changes", accountId: "100", snapshotId: a.snapshotId, previousSnapshotId: quiet.snapshotId, takenAt: day(5), previousTakenAt: day(3),
      follower: { gained: 0, lost: 1 }, following: { gained: 0, lost: 0 },
    },
    {
      kind: "follow-changes", accountId: "200", snapshotId: b.snapshotId, previousSnapshotId: b.snapshotId - 2, takenAt: day(4), previousTakenAt: day(2),
      follower: { gained: 2, lost: 1 }, following: { gained: 1, lost: 0 },
    },
  ]);
  expect(siteStats(db)).toMatchObject({ accounts: { tracked: 2, stopped: 0 }, profiles: { total: 0 }, follows: { accounts: 2, snapshots: 5, people: 4, followed: 3, unfollowed: 2 } });
});
