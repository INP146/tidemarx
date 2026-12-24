import fs from "node:fs";
import { Readable } from "node:stream";
import type { Hono } from "hono";
import { z } from "zod";
import { feedFilterSchema } from "../../shared/api";
import { userIdSchema } from "../../shared/userId";
import type { DB } from "../db";
import { fail } from "../http";
import type { Media } from "./media";
import { homeFeed, parseCursor, personFeed, postThread } from "./read";
import { searchPosts } from "./search";

const pageSchema = z.object({
  before: z
    .string()
    .transform((raw, ctx) => parseCursor(raw) ?? (ctx.addIssue("游标格式不对"), z.NEVER))
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
const feedQuerySchema = pageSchema.extend({ filter: feedFilterSchema.default("posts") });
const searchQuerySchema = pageSchema.extend({ q: z.string().max(200) });

/** 帖子的读取接口（设计见 docs/posts.md「读取」）。 */
export function addPostRoutes(api: Hono, db: DB) {
  api.get("/posts", (c) => {
    const query = feedQuerySchema.safeParse(c.req.query());
    if (!query.success) return fail(c, 400, "bad-request", z.prettifyError(query.error));
    return c.json(homeFeed(db, query.data.filter, query.data.before, query.data.limit));
  });

  api.get("/search/posts", (c) => {
    const query = searchQuerySchema.safeParse(c.req.query());
    if (!query.success) return fail(c, 400, "bad-request", z.prettifyError(query.error));
    return c.json(searchPosts(db, query.data.q, query.data.before, query.data.limit));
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

/** 下载的图片和视频：占用的空间、文件本身。 */
export function addMediaRoutes(api: Hono, media: Media) {
  api.get("/media", (c) => c.json(media.storage()));
  api.get("/media/activity", (c) => c.json(media.activity()));
  api.post("/media/retry", (c) => c.json(media.retryFailed()));

  // 支持 Range：拖动视频要用，Safari 播放也需要。
  api.get("/media/:id", (c) => {
    const id = c.req.param("id");
    const found = /^[1-9]\d{0,14}$/.test(id) ? media.file(Number(id)) : undefined;
    const size = found && fs.statSync(found.path, { throwIfNoEntry: false })?.size;
    if (!found || !size) return fail(c, 404, "not-found", "没有这个文件。");
    // 一个编号的内容不会变，可以一直缓存；要登录才能看，不让中间的代理存。
    const headers: Record<string, string> = {
      "content-type": found.contentType,
      "x-content-type-options": "nosniff",
      "accept-ranges": "bytes",
      "cache-control": "private, max-age=31536000, immutable",
    };
    const range = parseRange(c.req.header("range"), size);
    if (range === "unsatisfiable") return c.body(null, 416, { ...headers, "cache-control": "no-store", "content-range": `bytes */${size}` });
    const { start, end } = range ?? { start: 0, end: size - 1 };
    headers["content-length"] = String(end - start + 1);
    if (range) headers["content-range"] = `bytes ${start}-${end}/${size}`;
    const status = range ? 206 : 200;
    if (c.req.method === "HEAD") return c.body(null, status, headers);
    return c.body(Readable.toWeb(fs.createReadStream(found.path, { start, end })) as ReadableStream, status, headers);
  });
}

/** 只认单独一段；没写、写了几段或者格式不对的为空（照规范给整个文件）。 */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | "unsatisfiable" | undefined {
  const m = header && /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!m || (!m[1] && !m[2])) return undefined;
  // “-500” 是最后 500 个字节。
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (m[1] && m[2] && Number(m[2]) < start) return undefined;
  return start >= size ? "unsatisfiable" : { start, end };
}
