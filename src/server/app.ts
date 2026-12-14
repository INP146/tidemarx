import { Hono } from "hono";
import type { DB } from "./db";

/** 所有 API 路由。数据库从外面传进来，测试时用内存数据库。 */
export function createApi(db: DB) {
  const api = new Hono();

  api.get("/health", (c) => {
    const row = db.prepare("SELECT COUNT(*) AS n FROM imports").get() as { n: number };
    return c.json({ ok: true, imports: row.n });
  });

  return api;
}
