import type { Hono } from "hono";
import { z } from "zod";
import { importBodySchema, listSortSchema, type RelationPage, relationListSchema, relationStateSchema } from "../../shared/api";
import { userIdSchema } from "../../shared/userId";
import type { DB } from "../db";
import { fail } from "../http";
import { currentEntries, ImportRejected, importOrCheck, listSnapshots, mutualEntries, seenEntries, seenStates, userHistory } from "./store";

// 关注这一类的接口，由 app.ts 挂上去（登录、账号是否存在在那里先检查过）。

const pageQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});
/** 逗号分隔的关系状态（`mutual,none`），不写 = 不限。 */
const statesParam = z
  .string()
  .transform((s) => s.split(","))
  .pipe(z.array(relationStateSchema).min(1))
  .optional();
const relationQuerySchema = pageQuerySchema.extend({ sort: listSortSchema.default("newest"), past: statesParam, now: statesParam });

export function addFollowImportRoute(api: Hono, db: DB) {
  /** 浏览器上传的归档快照：比最新快照新的导入，更早的只核对。采集服务拉到的快照由 collector 在后端直接导入，比对和写入是同一份 importSnapshot。 */
  api.post("/snapshots", async (c) => {
    const parsed = importBodySchema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return fail(c, 400, "bad-request", z.prettifyError(parsed.error));
    try {
      return c.json(importOrCheck(db, parsed.data.snapshot, parsed.data.source));
    } catch (e) {
      if (e instanceof ImportRejected) return fail(c, 409, e.code, e.message);
      throw e;
    }
  });
}

/** 某个账号下的关注数据：快照、列表、单人历史。 */
export function addFollowAccountRoutes(account: Hono<{ Variables: { accountId: string } }>, db: DB) {
  /** 全部快照及每次的变化，从新到旧。 */
  account.get("/snapshots", (c) => c.json(listSnapshots(db, c.get("accountId"))));

  /** 当前列表（分页），默认越靠前越晚关注，sort=oldest 整个倒过来；mutual 是互关，seen 是出现过的所有人
   *  （可用 past、now 按过去有过的、现在的关系状态筛选，各自满足其一，两者都要满足）。 */
  account.get("/relations/:list", (c) => {
    const list = relationListSchema.safeParse(c.req.param("list"));
    if (!list.success) return fail(c, 400, "bad-request", "列表只能是 follower、following、mutual 或 seen");
    const page = relationQuerySchema.safeParse(c.req.query());
    if (!page.success) return fail(c, 400, "bad-request", z.prettifyError(page.error));
    const { offset, limit, sort, past, now } = page.data;
    if ((past || now) && list.data !== "seen") return fail(c, 400, "bad-request", "只有 seen 列表能按过去、现在的状态筛选");
    const id = c.get("accountId");
    let newest =
      list.data === "mutual" ? mutualEntries(db, id) : list.data === "seen" ? seenEntries(db, id) : currentEntries(db, id, list.data);
    if (past || now) {
      const states = seenStates(db, id);
      newest = newest.filter((e) => {
        const s = states.get(e.userId)!;
        return (!past || past.some((p) => s.past.has(p))) && (!now || now.includes(s.now));
      });
    }
    const all = sort === "oldest" ? newest.toReversed() : newest;
    return c.json({ total: all.length, offset, items: all.slice(offset, offset + limit) } satisfies RelationPage);
  });

  /** 某个人和这个账号之间的全部事件。 */
  account.get("/users/:userId", (c) => {
    const userId = c.req.param("userId");
    if (!userIdSchema.safeParse(userId).success) return fail(c, 400, "bad-request", `用户 ID 格式不对：${userId}`);
    return c.json(userHistory(db, c.get("accountId"), userId));
  });
}
