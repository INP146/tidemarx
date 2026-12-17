// 概览图表的时间分段，设计见 docs/architecture.md「多个数据源混用」第三件。
// 两次快照之间的区间是最小单位，不切开（切开就得把变化分给某一边，等于编造时间）；
// 区间太短（频繁采集）时把相邻的合并成一段，太长（只有归档，7 天一次）时一个区间就是一段。
import type { SnapshotChanges } from "../shared/api";
import type { RelationKind } from "../shared/snapshot";
import { zoned, zonedDay } from "./timeZone";

export type SegmentUnit = "hour" | "day" | "week" | "month";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const UNITS: readonly { unit: SegmentUnit; ms: number }[] = [
  { unit: "hour", ms: HOUR },
  { unit: "day", ms: DAY },
  { unit: "week", ms: 7 * DAY },
  { unit: "month", ms: 30 * DAY },
];
/** 所选范围大约分成多少段。 */
export const TARGET_SEGMENTS = 60;

/** 分段用的日历单位：不短于“范围 ÷ 目标段数”的最小一个。 */
export function pickUnit(spanMs: number): SegmentUnit {
  const target = spanMs / TARGET_SEGMENTS;
  return (UNITS.find((u) => u.ms >= target) ?? UNITS.at(-1)!).unit;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 时刻所在的日历单位（按全站设置的时区，和时间的显示一致），同一单位得到同一个键。周从周一开始。 */
export function bucketKey(time: string | number, unit: SegmentUnit): string {
  const d = zoned(time);
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  switch (unit) {
    case "hour":
      return `${day}T${pad(d.getHours())}`;
    case "day":
      return day;
    case "week": {
      const monday = zonedDay(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
      return `${monday.getFullYear()}-${pad(monday.getMonth() + 1)}-${pad(monday.getDate())}`;
    }
    case "month":
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  }
}

export interface SegmentCounts {
  followed: number;
  unfollowed: number;
  refollowed: number;
}

/** 一段：从 from 那次快照到 to 那次快照，合并了 intervals 个区间。 */
export interface Segment {
  from: string;
  to: string;
  intervals: number;
  follower: SegmentCounts;
  following: SegmentCounts;
}

const KINDS: readonly RelationKind[] = ["follower", "following"];
const zero = (): SegmentCounts => ({ followed: 0, unfollowed: 0, refollowed: 0 });

/**
 * 把区间合并成段。intervals 是区间的结束快照，从新到旧（每个都有 previousTakenAt，即概览里范围内除最早一份以外的快照）。
 * 区间按开始的那次快照落在哪个日历单位分组：段的边界就是每个单位里的第一次快照，跨过零点（周一、月初）的那个区间
 * 算进前一段。区间比单位长时一个区间一段。返回从旧到新的段，首尾相接。
 */
export function segmentIntervals(intervals: readonly SnapshotChanges[], unit: SegmentUnit): Segment[] {
  const segments: Segment[] = [];
  let key: string | undefined;
  for (const s of intervals.toReversed()) {
    const from = s.previousTakenAt!;
    const k = bucketKey(from, unit);
    let segment = segments.at(-1);
    if (!segment || k !== key) {
      segment = { from, to: s.takenAt, intervals: 0, follower: zero(), following: zero() };
      segments.push(segment);
      key = k;
    }
    segment.to = s.takenAt;
    segment.intervals++;
    for (const kind of KINDS) {
      segment[kind].followed += s[kind].followed.length;
      segment[kind].unfollowed += s[kind].unfollowed.length;
      segment[kind].refollowed += s[kind].refollowed.length;
    }
  }
  return segments;
}

/** 人数趋势的点：每个日历单位里只留最后一次快照。输入、输出都是从新到旧。 */
export function lastPerBucket(snapshots: readonly SnapshotChanges[], unit: SegmentUnit): SnapshotChanges[] {
  const seen = new Set<string>();
  return snapshots.filter((s) => {
    const k = bucketKey(s.takenAt, unit);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const changed = (s: SnapshotChanges) =>
  s.baseline || KINDS.some((kind) => s[kind].followed.length + s[kind].unfollowed.length + s[kind].refollowed.length > 0);

/** 快照历史的一行：一次快照，或者连续几次都没有变化的快照折成的一行。 */
export type TimelineItem =
  | { type: "snapshot"; snapshot: SnapshotChanges }
  | { type: "quiet"; count: number; from: string; to: string; snapshots: SnapshotChanges[] };

/**
 * 快照历史：连续两次以上没有变化的快照折成一行（最新一次总是单独列出）。输入、输出都是从新到旧。
 * 每小时采集时历史里几乎全是“看过、没变化”，折起来才看得到有变化的那几次。
 */
export function foldQuiet(snapshots: readonly SnapshotChanges[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  let run: SnapshotChanges[] = [];
  const flush = () => {
    if (run.length === 1) items.push({ type: "snapshot", snapshot: run[0]! });
    else if (run.length > 1) items.push({ type: "quiet", count: run.length, from: run.at(-1)!.takenAt, to: run[0]!.takenAt, snapshots: run });
    run = [];
  };
  snapshots.forEach((s, i) => {
    if (i > 0 && !changed(s)) {
      run.push(s);
      return;
    }
    flush();
    items.push({ type: "snapshot", snapshot: s });
  });
  flush();
  return items;
}
