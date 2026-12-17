import type { SnapshotChanges } from "../shared/api";

export interface DateRange {
  from: string;
  to: string;
}

/** 用浏览器本地的日历日，和快照时间的显示保持一致。 */
export function snapshotDay(value: string | Date): string {
  const date = new Date(value);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${String(date.getFullYear()).padStart(4, "0")}-${month}-${day}`;
}

export function presetRange(latest: SnapshotChanges, days: number): DateRange {
  const start = new Date(latest.takenAt);
  start.setDate(start.getDate() - days + 1);
  return { from: snapshotDay(start), to: snapshotDay(latest.takenAt) };
}

/** 本地日历日的零点（毫秒）。 */
const dayStart = (day: string) => {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  return new Date(year, month - 1, date).getTime();
};

/**
 * 日期范围里的区间：和所选的这几天（首日零点到末日次日零点）有重叠的区间都算，取并集。
 * 区间是两次快照之间那一段，变化发生在其中哪一刻不知道，所以只要沾到范围就算进来，不切开。
 * 输入是全部快照（从新到旧），返回区间的结束快照，从新到旧；没给范围时是全部区间。概览的图表和指标卡用它。
 */
export function intervalsInRange(snapshots: readonly SnapshotChanges[], range: DateRange | undefined): SnapshotChanges[] {
  const intervals = snapshots.filter((s) => s.previousTakenAt !== null);
  if (!range) return intervals;
  const from = dayStart(range.from);
  const end = new Date(dayStart(range.to));
  end.setDate(end.getDate() + 1);
  return intervals.filter((s) => Date.parse(s.previousTakenAt!) < end.getTime() && Date.parse(s.takenAt) > from);
}
