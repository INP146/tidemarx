import { describe, expect, it } from "vitest";
import type { KindChanges, SnapshotChanges } from "../shared/api";
import { intervalsBetween, intervalsInRange } from "./overviewData";

// 时间按本地时间构造，和日期范围（浏览器本地的日历日）一致，测试不依赖时区。
const local = (y: number, m: number, d: number, h = 0) => new Date(y, m - 1, d, h).toISOString();
const kind = (): KindChanges => ({ total: 0, followed: [], unfollowed: [], refollowed: [], mutual: [] });

/** 从旧到新的快照时间，返回从新到旧的 SnapshotChanges（和接口一样），snapshotId 从 1 起。 */
function history(times: string[]): SnapshotChanges[] {
  return times
    .map((takenAt, i): SnapshotChanges => ({
      snapshotId: i + 1,
      source: "archive",
      takenAt,
      previousTakenAt: i === 0 ? null : times[i - 1]!,
      baseline: i === 0,
      follower: kind(),
      following: kind(),
    }))
    .reverse();
}
const ids = (snapshots: SnapshotChanges[]) => snapshots.map((s) => s.snapshotId);

// 每周一份归档：10/1、10/8、10/15、10/22 的 18 点。
const weekly = history([local(2026, 10, 1, 18), local(2026, 10, 8, 18), local(2026, 10, 15, 18), local(2026, 10, 22, 18)]);

describe("intervalsInRange", () => {
  it("returns every interval without a range", () => {
    expect(ids(intervalsInRange(weekly, undefined))).toEqual([4, 3, 2]);
  });

  it("includes intervals that only partly overlap the chosen days", () => {
    // 10/10–10/16 沾到 10/8–10/15 和 10/15–10/22 两个区间。
    expect(ids(intervalsInRange(weekly, { from: "2026-10-10", to: "2026-10-16" }))).toEqual([4, 3]);
  });

  it("includes the interval that covers a range with no snapshot in it", () => {
    expect(ids(intervalsInRange(weekly, { from: "2026-10-10", to: "2026-10-10" }))).toEqual([3]);
  });

  it("counts a day with a snapshot as touching the intervals on both sides", () => {
    expect(ids(intervalsInRange(weekly, { from: "2026-10-15", to: "2026-10-15" }))).toEqual([4, 3]);
  });

  it("leaves out the baseline and intervals outside the range", () => {
    expect(ids(intervalsInRange(weekly, { from: "2026-09-01", to: "2026-09-30" }))).toEqual([]);
    expect(ids(intervalsInRange(weekly, { from: "2026-10-23", to: "2026-10-30" }))).toEqual([]);
  });
});

describe("intervalsBetween", () => {
  it("returns the single interval between adjacent snapshots", () => {
    expect(ids(intervalsBetween(weekly, 3, 4))).toEqual([4]);
  });

  it("stacks the intervals across snapshots in between", () => {
    expect(ids(intervalsBetween(weekly, 1, 4))).toEqual([4, 3, 2]);
  });

  it("is empty when from is not older than to or a snapshot is missing", () => {
    expect(intervalsBetween(weekly, 4, 2)).toEqual([]);
    expect(intervalsBetween(weekly, 2, 2)).toEqual([]);
    expect(intervalsBetween(weekly, 9, 2)).toEqual([]);
  });
});
