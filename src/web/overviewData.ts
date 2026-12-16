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
