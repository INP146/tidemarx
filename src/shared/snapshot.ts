import { z } from "zod";
import { userIdSchema } from "./userId";

export type RelationKind = "follower" | "following";

const idListSchema = z
  .array(userIdSchema)
  .refine((ids) => new Set(ids).size === ids.length, "列表里有重复的 ID");

/**
 * 一次快照：某个账号在某个时刻的完整 follower / following 列表。和数据源无关，
 * 以后的 API、GraphQL 也产出这个结构。前端解析和后端接收共用这一份定义。
 */
export const snapshotSchema = z.object({
  account: z.object({ id: userIdSchema, username: z.string().min(1), displayName: z.string() }),
  /** 快照时间（ISO 8601）。归档里取 manifest 的 generationDate。 */
  takenAt: z.iso.datetime(),
  /** 越靠前越晚关注。 */
  followers: idListSchema,
  following: idListSchema,
});

export type Snapshot = z.output<typeof snapshotSchema>;
