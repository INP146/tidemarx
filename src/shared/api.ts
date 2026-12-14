import { z } from "zod";
import { snapshotSchema } from "./snapshot";

// 前端和后端之间的接口约定，只在这里定义一次。

/** POST /api/snapshots 的请求体。 */
export const importBodySchema = z.object({
  source: z.literal("archive"),
  snapshot: snapshotSchema,
});
export type ImportBody = z.input<typeof importBodySchema>;
export type SnapshotSource = z.output<typeof importBodySchema>["source"];

export interface KindResult {
  followed: number;
  unfollowed: number;
  refollowed: number;
  total: number;
}

/** POST /api/snapshots 成功时的响应。 */
export interface ImportResult {
  snapshotId: number;
  /** 这个账号的第一次快照：所有人都记为新关注，时间下界未知。 */
  baseline: boolean;
  /** 上一次快照的时间；本次的变化发生在它和 takenAt 之间。 */
  previousTakenAt: string | null;
  follower: KindResult;
  following: KindResult;
}

/** 失败时的响应（4xx）。message 直接给用户看。 */
export interface ApiError {
  error: string;
  message: string;
}
