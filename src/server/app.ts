import { Hono } from "hono";
import { z } from "zod";
import { importBodySchema } from "../shared/api";
import type { DB } from "./db";
import { ImportRejected, importSnapshot } from "./store";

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
    if (!parsed.success) {
      return c.json({ error: "bad-request", message: z.prettifyError(parsed.error) }, 400);
    }
    try {
      return c.json(importSnapshot(db, parsed.data.snapshot, parsed.data.source));
    } catch (e) {
      if (e instanceof ImportRejected) {
        return c.json({ error: e.code, message: e.message }, 409);
      }
      throw e;
    }
  });

  return api;
}
