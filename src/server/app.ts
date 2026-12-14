import { type Context, Hono } from "hono";
import { z } from "zod";
import { type ApiError, importBodySchema, type RelationPage, relationKindSchema } from "../shared/api";
import { userIdSchema } from "../shared/userId";
import type { DB } from "./db";
import {
  accountExists,
  currentEntries,
  ImportRejected,
  importSnapshot,
  listAccounts,
  listSnapshots,
  userHistory,
} from "./store";

const pageQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});

const fail = (c: Context, status: 400 | 404 | 409, error: string, message: string) =>
  c.json({ error, message } satisfies ApiError, status);

/** 所有 API 路由。数据库从外面传进来，测试时用内存数据库。 */
export function createApi(db: DB) {
  const api = new Hono();

  api.get("/health", (c) => {
    const n = db.prepare("SELECT COUNT(*) FROM snapshots").pluck().get() as number;
    return c.json({ ok: true, snapshots: n });
  });

  /** 导入一次完整快照（任何数据源都走这里）。 */
  api.post("/snapshots", async (c) => {
    const parsed = importBodySchema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return fail(c, 400, "bad-request", z.prettifyError(parsed.error));
    try {
      return c.json(importSnapshot(db, parsed.data.snapshot, parsed.data.source));
    } catch (e) {
      if (e instanceof ImportRejected) return fail(c, 409, e.code, e.message);
      throw e;
    }
  });

  api.get("/accounts", (c) => c.json(listAccounts(db)));

  // 下面的路由都属于某个账号：先校验 ID、确认账号存在。
  const account = new Hono<{ Variables: { accountId: string } }>();
  account.use(async (c, next) => {
    const id = c.req.param("accountId");
    if (!userIdSchema.safeParse(id).success) return fail(c, 400, "bad-request", `账号 ID 格式不对：${id}`);
    if (!accountExists(db, id!)) return fail(c, 404, "not-found", `没有这个账号：${id}`);
    c.set("accountId", id!);
    await next();
  });

  /** 全部快照及每次的变化，从新到旧。 */
  account.get("/snapshots", (c) => c.json(listSnapshots(db, c.get("accountId"))));

  /** 当前列表（分页），越靠前越晚关注。 */
  account.get("/relations/:kind", (c) => {
    const kind = relationKindSchema.safeParse(c.req.param("kind"));
    if (!kind.success) return fail(c, 400, "bad-request", "关系只能是 follower 或 following");
    const page = pageQuerySchema.safeParse(c.req.query());
    if (!page.success) return fail(c, 400, "bad-request", z.prettifyError(page.error));
    const { offset, limit } = page.data;
    const all = currentEntries(db, c.get("accountId"), kind.data);
    return c.json({ total: all.length, offset, items: all.slice(offset, offset + limit) } satisfies RelationPage);
  });

  /** 某个人和这个账号之间的全部事件。 */
  account.get("/users/:userId", (c) => {
    const userId = c.req.param("userId");
    if (!userIdSchema.safeParse(userId).success) return fail(c, 400, "bad-request", `用户 ID 格式不对：${userId}`);
    return c.json(userHistory(db, c.get("accountId"), userId));
  });

  api.route("/accounts/:accountId", account);
  return api;
}
