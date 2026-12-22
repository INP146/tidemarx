import type { Hono } from "hono";
import { z } from "zod";
import type { NoticePage, SiteStats } from "../shared/api";
import { countAccounts } from "./accounts";
import type { DB } from "./db";
import { followNotices, followStats } from "./follows/store";
import { fail, pageQuerySchema } from "./http";
import { postStats } from "./posts/read";
import { profileStats } from "./profiles";

// 整站的统计和通知：各类数据在这里拼到一起（docs/modules.md「账号、搜索、统计、通知」）。都在读取时数出来，不另存计数。

export const siteStats = (db: DB): SiteStats => ({ accounts: countAccounts(db), profiles: profileStats(db), follows: followStats(db), posts: postStats(db) });

export function addSiteRoutes(api: Hono, db: DB) {
  api.get("/stats", (c) => c.json(siteStats(db)));

  /** 最近发生了什么，从新到旧。现在只有关注一类。 */
  api.get("/notifications", (c) => {
    const query = pageQuerySchema.safeParse(c.req.query());
    if (!query.success) return fail(c, 400, "bad-request", z.prettifyError(query.error));
    const { offset, limit } = query.data;
    const all = followNotices(db);
    return c.json({ total: all.length, offset, items: all.slice(offset, offset + limit) } satisfies NoticePage);
  });
}
