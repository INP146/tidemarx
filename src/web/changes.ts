import type { KindChanges, SnapshotChanges } from "../shared/api";
import type { RelationKind } from "../shared/snapshot";

// 把接口给的“每次快照的变化”摊平成表格的行。只是换个排列方式，不另算任何东西。

export type ChangeType = "followed" | "refollowed" | "unfollowed";

export const CHANGE_LABEL: Record<ChangeType, string> = {
  followed: "新关注",
  refollowed: "取关又关注",
  unfollowed: "取关",
};

export interface ChangeRow {
  snapshotId: number;
  notBefore: string;
  notAfter: string;
  kind: RelationKind;
  type: ChangeType;
  userId: string;
  /** 这次变化让双方成为互关或不再互关（接口给的 mutual）。 */
  mutual: boolean;
}

const TYPES: readonly ChangeType[] = ["followed", "refollowed", "unfollowed"];
const KINDS: readonly RelationKind[] = ["follower", "following"];

/** 从新到旧。基线没有逐人的变化，不出现在这里。 */
export function changeRows(snapshots: readonly SnapshotChanges[]): ChangeRow[] {
  const rows: ChangeRow[] = [];
  for (const s of snapshots) {
    if (s.baseline) continue;
    for (const kind of KINDS) {
      const mutual = new Set(s[kind].mutual);
      for (const type of TYPES) {
        for (const userId of s[kind][type]) {
          rows.push({ snapshotId: s.snapshotId, notBefore: s.previousTakenAt!, notAfter: s.takenAt, kind, type, userId, mutual: mutual.has(userId) });
        }
      }
    }
  }
  return rows;
}

/** 一次快照里多出来的人：新关注加上取关后又关注（增减的“+”）。 */
export const gained = (c: KindChanges) => c.followed.length + c.refollowed.length;

/** “最近变化”（右栏卡片和窄屏时概览里的同一份）：最新的这么多条。 */
export const RECENT_CHANGES = 5;
export const recentChanges = (snapshots: readonly SnapshotChanges[]) => changeRows(snapshots).slice(0, RECENT_CHANGES);
