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

export function downloadSnapshots(accountId: string, oldest: SnapshotChanges, intervals: readonly SnapshotChanges[]) {
  const header = "snapshot_at,previous_snapshot_at,followers,followers_added,followers_removed,followers_refollowed,following,following_added,following_removed,following_refollowed";
  const rows = intervals.toReversed().map(({ takenAt, previousTakenAt, follower, following }) => [
    takenAt, previousTakenAt, follower.total, follower.followed.length, follower.unfollowed.length, follower.refollowed.length,
    following.total, following.followed.length, following.unfollowed.length, following.refollowed.length,
  ].join(","));
  const first = [oldest.takenAt, "", oldest.follower.total, "", "", "", oldest.following.total, "", "", ""].join(",");
  const url = URL.createObjectURL(new Blob([[header, first, ...rows].join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `x-follower-${accountId}-snapshots.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
