import { z } from "zod";
import { type RelationKind, snapshotSchema } from "./snapshot";

// 前端和后端之间的接口约定，只在这里定义一次。

/** POST /api/snapshots 的请求体。 */
export const importBodySchema = z.object({
  source: z.literal("archive"),
  snapshot: snapshotSchema,
});
export type ImportBody = z.input<typeof importBodySchema>;
/** 快照来自哪里。浏览器只能上传归档；graphql 由采集服务（twscrape worker）拉取，只在后端产生。 */
export type SnapshotSource = "archive" | "graphql";

export const relationKindSchema = z.enum(["follower", "following"]);

/** 一次快照里某一种关系的变化。三组 ID 互不重叠，都从事件算出。 */
export interface KindChanges {
  /** 这次快照之后的人数。 */
  total: number;
  /** 新关注（不含取关后又关注），越靠前越晚关注。基线时为空。 */
  followed: string[];
  unfollowed: string[];
  /** 两次快照之间取关后又关注。 */
  refollowed: string[];
}

/**
 * 一次快照带来的变化。GET /api/accounts/:id/snapshots 的每一项，
 * 也是 POST /api/snapshots 成功时的响应。
 */
export interface SnapshotChanges {
  snapshotId: number;
  source: string;
  takenAt: string;
  /** 上一次快照的时间；变化发生在它和 takenAt 之间。基线为 null。 */
  previousTakenAt: string | null;
  /** 这个账号的第一次快照：所有人都记为关注，时间下界未知，不列出 ID。 */
  baseline: boolean;
  follower: KindChanges;
  following: KindChanges;
}

/** GET /api/accounts 的每一项。 */
export interface AccountSummary {
  id: string;
  username: string;
  displayName: string;
  snapshots: number;
  lastTakenAt: string | null;
  followers: number;
  following: number;
}

/** 当前列表里的一个人，以及他最近一次关注发生的时间区间。 */
export interface RelationEntry {
  userId: string;
  /** 空 = 基线，不知道。 */
  notBefore: string | null;
  notAfter: string;
}

/** GET /api/accounts/:id/relations/:kind 的响应。越靠前越晚关注。 */
export interface RelationPage {
  total: number;
  offset: number;
  items: RelationEntry[];
}

export interface UserEvent {
  type: "follow" | "unfollow";
  notBefore: string | null;
  notAfter: string;
  snapshotId: number | null;
}

/** GET /api/accounts/:id/users/:userId 的响应：这个人和账号之间的全部事件，从早到晚。 */
export type UserHistory = { userId: string } & Record<RelationKind, UserEvent[]>;

/** 失败时的响应（4xx）。message 直接给用户看。 */
export interface ApiError {
  error: string;
  message: string;
}
