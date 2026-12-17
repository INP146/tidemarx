import { afterEach, describe, expect, it } from "vitest";
import type { KindChanges, SnapshotChanges } from "../shared/api";
import { bucketKey, foldQuiet, lastPerBucket, pickUnit, segmentIntervals } from "./segments";
import { browserTimeZone, setTimeZone } from "./timeZone";

// 时间都按本地时间构造；没设时区时分段用的就是浏览器（这里是 Node）的本地时区，所以测试不依赖机器在哪个时区。按指定时区的情况单独测。
const local = (y: number, m: number, d: number, h = 0) => new Date(y, m - 1, d, h).toISOString();

const kind = (followed = 0, unfollowed = 0): KindChanges => ({
  total: 0,
  followed: Array.from({ length: followed }, (_, i) => `1800000000000000${100 + i}`),
  unfollowed: Array.from({ length: unfollowed }, (_, i) => `1800000000000000${500 + i}`),
  refollowed: [],
  mutual: [],
});

/** 从旧到新的快照时间和每次的新关注数，返回从新到旧的 SnapshotChanges（和接口一样）。 */
function history(points: [string, number][]): SnapshotChanges[] {
  return points
    .map(([takenAt, followed], i): SnapshotChanges => ({
      snapshotId: i + 1,
      source: "graphql",
      takenAt,
      previousTakenAt: i === 0 ? null : points[i - 1]![0],
      baseline: i === 0,
      follower: kind(followed),
      following: kind(),
    }))
    .reverse();
}
const intervalsOf = (snapshots: SnapshotChanges[]) => snapshots.slice(0, -1);

describe("pickUnit", () => {
  it("picks the smallest calendar unit no shorter than the range split into about 60 parts", () => {
    const day = 86_400_000;
    expect(pickUnit(2 * day)).toBe("hour");
    expect(pickUnit(7 * day)).toBe("day");
    expect(pickUnit(365 * day)).toBe("week");
    expect(pickUnit(5 * 365 * day)).toBe("month");
  });
});

describe("bucketKey", () => {
  afterEach(() => setTimeZone(browserTimeZone()));

  it("buckets by the configured time zone, not the browser's", () => {
    // 同一个时刻：东京已经是 3 月 2 日（周一）凌晨 1 点，洛杉矶还是 3 月 1 日（周日）早上 8 点。
    const t = "2026-03-01T16:00:00Z";
    setTimeZone("Asia/Tokyo");
    expect([bucketKey(t, "hour"), bucketKey(t, "day"), bucketKey(t, "week")]).toEqual(["2026-03-02T01", "2026-03-02", "2026-03-02"]);
    setTimeZone("America/Los_Angeles");
    expect([bucketKey(t, "hour"), bucketKey(t, "day"), bucketKey(t, "week")]).toEqual(["2026-03-01T08", "2026-03-01", "2026-02-23"]);
  });

  it("starts weeks on Monday in local time", () => {
    // 2026-03-02 是周一。
    expect(bucketKey(local(2026, 3, 1, 23), "week")).toBe("2026-02-23");
    expect(bucketKey(local(2026, 3, 2, 0), "week")).toBe("2026-03-02");
    expect(bucketKey(local(2026, 3, 8, 23), "week")).toBe("2026-03-02");
  });
});

describe("segmentIntervals", () => {
  it("keeps one segment per interval when intervals are longer than the unit (archives a week apart)", () => {
    const snaps = history([
      [local(2026, 1, 1, 9), 0],
      [local(2026, 1, 8, 9), 3],
      [local(2026, 1, 15, 9), 2],
    ]);
    const segments = segmentIntervals(intervalsOf(snaps), "day");
    expect(segments.map((s) => [s.from, s.to, s.intervals, s.follower.followed])).toEqual([
      [local(2026, 1, 1, 9), local(2026, 1, 8, 9), 1, 3],
      [local(2026, 1, 8, 9), local(2026, 1, 15, 9), 1, 2],
    ]);
  });

  it("merges hourly intervals into days, starting each day at its first snapshot", () => {
    const points: [string, number][] = [];
    for (let h = 20; h < 24; h++) points.push([local(2026, 1, 1, h), 1]);
    for (let h = 0; h < 3; h++) points.push([local(2026, 1, 2, h), 1]);
    const segments = segmentIntervals(intervalsOf(history(points)), "day");
    // 23 点到次日 0 点的区间算进 1 日那段；2 日那段从 0 点那次快照开始。
    expect(segments.map((s) => [s.from, s.to, s.intervals, s.follower.followed])).toEqual([
      [local(2026, 1, 1, 20), local(2026, 1, 2, 0), 4, 4],
      [local(2026, 1, 2, 0), local(2026, 1, 2, 2), 2, 2],
    ]);
  });

  it("mixes weekly archive intervals with daily scans, segments meeting end to end", () => {
    const snaps = history([
      [local(2026, 1, 1, 9), 0],
      [local(2026, 1, 8, 9), 5],
      [local(2026, 1, 8, 15), 1],
      [local(2026, 1, 9, 3), 1],
      [local(2026, 1, 9, 15), 1],
    ]);
    const segments = segmentIntervals(intervalsOf(snaps), "day");
    expect(segments.map((s) => [s.from, s.to, s.follower.followed])).toEqual([
      [local(2026, 1, 1, 9), local(2026, 1, 8, 9), 5],
      [local(2026, 1, 8, 9), local(2026, 1, 9, 3), 2],
      [local(2026, 1, 9, 3), local(2026, 1, 9, 15), 1],
    ]);
    for (let i = 1; i < segments.length; i++) expect(segments[i]!.from).toBe(segments[i - 1]!.to);
  });
});

describe("lastPerBucket", () => {
  it("keeps the latest snapshot of each unit, newest first", () => {
    const snaps = history([
      [local(2026, 1, 1, 9), 0],
      [local(2026, 1, 1, 18), 0],
      [local(2026, 1, 2, 9), 0],
    ]);
    expect(lastPerBucket(snaps, "day").map((s) => s.takenAt)).toEqual([local(2026, 1, 2, 9), local(2026, 1, 1, 18)]);
  });
});

describe("foldQuiet", () => {
  it("folds runs of two or more unchanged snapshots, always listing the latest and the baseline", () => {
    const snaps = history([
      [local(2026, 1, 1), 0], // 基线
      [local(2026, 1, 2), 0],
      [local(2026, 1, 3), 0],
      [local(2026, 1, 4), 2],
      [local(2026, 1, 5), 0],
      [local(2026, 1, 6), 0],
    ]);
    const items = foldQuiet(snaps);
    expect(items.map((it) => (it.type === "snapshot" ? it.snapshot.takenAt : `${it.count}:${it.from}–${it.to}`))).toEqual([
      local(2026, 1, 6),
      local(2026, 1, 5),
      local(2026, 1, 4),
      `2:${local(2026, 1, 2)}–${local(2026, 1, 3)}`,
      local(2026, 1, 1),
    ]);
  });
});
