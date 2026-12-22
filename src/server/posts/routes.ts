import type { Hono } from "hono";
import { z } from "zod";
import { feedFilterSchema } from "../../shared/api";
import { userIdSchema } from "../../shared/userId";
import type { DB } from "../db";
import { fail } from "../http";
import { homeFeed, parseCursor, personFeed, postThread } from "./read";

const feedQuerySchema = z.object({
  filter: feedFilterSchema.default("posts"),
  before: z
    .string()
    .transform((raw, ctx) => parseCursor(raw) ?? (ctx.addIssue("游标格式不对"), z.NEVER))
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

/** 帖子的读取接口（设计见 docs/posts.md「读取」）。 */
export function addPostRoutes(api: Hono, db: DB) {
  api.get("/posts", (c) => {
    const query = feedQuerySchema.safeParse(c.req.query());
    if (!query.success) return fail(c, 400, "bad-request", z.prettifyError(query.error));
    return c.json(homeFeed(db, query.data.filter, query.data.before, query.data.limit));
  });

  // 帖子 ID 和用户 ID 是同一种格式。
  api.get("/posts/:postId", (c) => {
    const id = c.req.param("postId");
    if (!userIdSchema.safeParse(id).success) return fail(c, 400, "bad-request", `帖子 ID 格式不对：${id}`);
    const thread = postThread(db, id);
    return thread ? c.json(thread) : fail(c, 404, "not-found", "没有存下这条帖子。");
  });

  api.get("/users/:userId/posts", (c) => {
    const id = c.req.param("userId");
    if (!userIdSchema.safeParse(id).success) return fail(c, 400, "bad-request", `用户 ID 格式不对：${id}`);
    const query = feedQuerySchema.safeParse(c.req.query());
    if (!query.success) return fail(c, 400, "bad-request", z.prettifyError(query.error));
    return c.json(personFeed(db, id, query.data.filter, query.data.before, query.data.limit));
  });
}
