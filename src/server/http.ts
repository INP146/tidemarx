import type { Context } from "hono";
import { z } from "zod";
import type { ApiError } from "../shared/api";

// 各处路由共用的小工具。

export const fail = (c: Context, status: 400 | 404 | 409 | 502 | 503, error: string, message: string) =>
  c.json({ error, message } satisfies ApiError, status);

/** 分页的查询参数。 */
export const pageQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});

/** 逗号分隔的多选查询参数（`a,b`），每一项都要符合 item；不写 = 不限。 */
export const listParam = <T extends string>(item: z.ZodType<T, T>) =>
  z
    .string()
    .transform((s) => s.split(","))
    .pipe(z.array(item))
    .optional();

/** 解析 JSON 请求体，失败时返回 400 的响应。 */
export async function parseBody<T>(c: Context, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, res: fail(c, 400, "bad-request", z.prettifyError(parsed.error)) };
}
