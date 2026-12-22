import type { Context } from "hono";
import { z } from "zod";
import type { ApiError } from "../shared/api";

// 各处路由共用的小工具。

export const fail = (c: Context, status: 400 | 404 | 409 | 502 | 503, error: string, message: string) =>
  c.json({ error, message } satisfies ApiError, status);

/** 解析 JSON 请求体，失败时返回 400 的响应。 */
export async function parseBody<T>(c: Context, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, res: fail(c, 400, "bad-request", z.prettifyError(parsed.error)) };
}
