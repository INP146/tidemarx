import type { SnapshotChanges } from "../shared/api";
import { zoned, zonedDay } from "./timeZone";

export interface DateRange {
  from: string;
  to: string;
}

/** 时刻所在的日历日（按全站设置的时区，和时间的显示一致），`YYYY-MM-DD`。 */
export function snapshotDay(value: string | Date): string {
  const date = zoned(value);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${String(date.getFullYear()).padStart(4, "0")}-${month}-${day}`;
}

export function presetRange(latest: SnapshotChanges, days: number): DateRange {
  const start = zoned(latest.takenAt);
  start.setDate(start.getDate() - days + 1);
  return { from: snapshotDay(start), to: snapshotDay(latest.takenAt) };
}

/** 日历日的零点（毫秒，按全站设置的时区）。 */
const dayStart = (day: string) => {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  return zonedDay(year, month - 1, date).getTime();
};

/** 所选的这几天对应的时间段（毫秒）：首日零点到末日次日零点，按全站设置的时区（夏令时那天不是 24 小时也对）。 */
export function rangeBounds(range: DateRange): { from: number; to: number } {
  const [year = 0, month = 1, date = 1] = range.to.split("-").map(Number);
  return { from: dayStart(range.from), to: zonedDay(year, month - 1, date + 1).getTime() };
}

/**
 * 日期范围里的区间：和所选的这几天（首日零点到末日次日零点）有重叠的区间都算，取并集。
 * 区间是两次快照之间那一段，变化发生在其中哪一刻不知道，所以只要沾到范围就算进来，不切开。
 * 输入是全部快照（从新到旧），返回区间的结束快照，从新到旧；没给范围时是全部区间。概览的图表、指标卡和变化页都用它。
 */
export function intervalsInRange(snapshots: readonly SnapshotChanges[], range: DateRange | undefined): SnapshotChanges[] {
  const intervals = snapshots.filter((s) => s.previousTakenAt !== null);
  if (!range) return intervals;
  const { from, to } = rangeBounds(range);
  return intervals.filter((s) => Date.parse(s.previousTakenAt!) < to && Date.parse(s.takenAt) > from);
}

/**
 * 两次快照之间的区间：from 那次之后、到 to 那次为止（含）。跨过中间的快照时就是中间每个区间叠在一起。
 * 输入从新到旧，返回从新到旧；from 不早于 to 或找不到时为空。
 */
export function intervalsBetween(snapshots: readonly SnapshotChanges[], fromId: number, toId: number): SnapshotChanges[] {
  const from = snapshots.find((s) => s.snapshotId === fromId);
  const to = snapshots.find((s) => s.snapshotId === toId);
  if (!from || !to || from.takenAt >= to.takenAt) return [];
  return snapshots.filter((s) => s.previousTakenAt !== null && s.takenAt > from.takenAt && s.takenAt <= to.takenAt);
}
