import { type Context, Hono } from "hono";
import { csrf } from "hono/csrf";
import { z } from "zod";
import { type ApiError, importBodySchema, listSortSchema, profilesBodySchema, type RelationPage, relationListSchema, relationStateSchema, timeZoneBodySchema } from "../shared/api";
import { addAccountBodySchema, addLoginBodySchema, previewAccountBodySchema, autoCollectBodySchema, replaceCookiesBodySchema, setProxyBodySchema } from "../shared/collector";
import { installUpdateBodySchema } from "../shared/update";
import { userIdSchema } from "../shared/userId";
import { type Collector, CollectorError } from "./collector";
import type { Auth } from "./auth";
import type { DB } from "./db";
import type { Profiles } from "./profiles";
import { getSettings, setTimeZone } from "./settings";
import { type Updater, UpdateError } from "./updates";
import {
  accountExists,
  currentEntries,
  mutualEntries,
  seenEntries,
  seenStates,
  ImportRejected,
  importOrCheck,
  listAccounts,
  listSnapshots,
  userHistory,
} from "./store";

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

const fail = (c: Context, status: 400 | 404 | 409 | 502 | 503, error: string, message: string) =>
  c.json({ error, message } satisfies ApiError, status);

/** 解析 JSON 请求体，失败时返回 400 的响应。 */
async function parseBody<T>(c: Context, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; res: Response }> {
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, res: fail(c, 400, "bad-request", z.prettifyError(parsed.error)) };
}

/**
 * 所有 API 路由。数据库和采集服务从外面传进来，测试时用内存数据库和假的 worker。
 * updater 是网页上的更新（src/server/updates.ts）；不传时没有 /update（只测别的接口时）。
 */
export function createApi(db: DB, collector: Collector, profiles: Profiles, auth: Auth, updater?: Updater) {
  const api = new Hono();
  // 改数据的请求必须来自本站页面（浏览器会带 Sec-Fetch-Site: same-origin），挡住跨站提交表单（登录也算）。
  api.use(csrf());
  // 登录接口不用登录；之后注册的路由都要先有会话。Hono 按注册顺序匹配，所以这两行的顺序不能换。
  api.route("/auth", auth.routes);
  api.use(auth.requireSession);

  api.get("/health", (c) => {
    const n = db.prepare("SELECT COUNT(*) FROM snapshots").pluck().get() as number;
    return c.json({ ok: true, snapshots: n });
  });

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

  api.get("/accounts", (c) => c.json(listAccounts(db)));

  /** 全站设置：按哪个时区算日子。 */
  api.get("/settings", (c) => c.json(getSettings(db)));
  api.put("/settings/time-zone", async (c) => {
    const body = await parseBody(c, timeZoneBodySchema);
    return body.ok ? c.json(setTimeZone(db, body.data.timeZone)) : body.res;
  });

  /** 资料（名字、头像）：返回库里有的，缺的排队交给采集服务去查。只读，用 POST 是因为一次可能有几百个 ID。 */
  api.post("/profiles", async (c) => {
    const body = await parseBody(c, profilesBodySchema);
    return body.ok ? c.json(profiles.get(body.data.ids)) : body.res;
  });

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

  api.route("/accounts/:accountId", account);
  api.route("/collector", collectorRoutes(collector));
  if (updater) api.route("/update", updateRoutes(updater));
  return api;
}

/** 网页上的更新：有没有新的正式版、装它（见 src/server/updates.ts）。 */
function updateRoutes(updater: Updater) {
  const r = new Hono();
  r.get("/", (c) => c.json(updater.status()));
  r.post("/check", async (c) => c.json(await updater.check()));
  r.post("/install", async (c) => {
    const body = await parseBody(c, installUpdateBodySchema);
    if (!body.ok) return body.res;
    try {
      return c.json(updater.install(body.data.version));
    } catch (e) {
      if (e instanceof UpdateError) return fail(c, 409, e.code, e.message);
      throw e;
    }
  });
  return r;
}

/** 自动采集和采集账号（设计见 docs/architecture.md「以后的数据源」）。 */
function collectorRoutes(collector: Collector) {
  const r = new Hono();
  const handle = async (c: Context, run: () => Promise<unknown> | unknown) => {
    try {
      return c.json((await run()) ?? { ok: true });
    } catch (e) {
      if (e instanceof CollectorError) return fail(c, e.status, e.code, e.message);
      throw e;
    }
  };
  const idParam = (c: Context, name: string) => {
    const id = c.req.param(name);
    return userIdSchema.safeParse(id).success ? id! : undefined;
  };

  r.get("/", (c) => handle(c, () => collector.overview()));
  r.get("/runs", (c) => {
    const limit = Number(c.req.query("limit") ?? 50);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) return fail(c, 400, "bad-request", "limit 应是 1–200 的整数");
    return c.json(collector.runs(limit));
  });

  r.post("/logins", async (c) => {
    const body = await parseBody(c, addLoginBodySchema);
    return body.ok ? handle(c, () => collector.addLogin(body.data)) : body.res;
  });
  r.put("/logins/:userId/cookies", async (c) => {
    const id = idParam(c, "userId");
    if (!id) return fail(c, 400, "bad-request", "用户 ID 格式不对");
    const body = await parseBody(c, replaceCookiesBodySchema);
    return body.ok ? handle(c, () => collector.replaceCookies(id, body.data.cookies)) : body.res;
  });
  r.put("/logins/:userId/proxy", async (c) => {
    const id = idParam(c, "userId");
    if (!id) return fail(c, 400, "bad-request", "用户 ID 格式不对");
    const body = await parseBody(c, setProxyBodySchema);
    return body.ok ? handle(c, () => collector.setProxy(id, body.data.proxy)) : body.res;
  });
  r.delete("/logins/:userId", async (c) => {
    const id = idParam(c, "userId");
    return id ? handle(c, () => collector.deleteLogin(id)) : fail(c, 400, "bad-request", "用户 ID 格式不对");
  });

  r.post("/accounts/preview", async (c) => {
    const body = await parseBody(c, previewAccountBodySchema);
    return body.ok ? handle(c, () => collector.previewAccount(body.data.username, body.data.fromX)) : body.res;
  });
  r.post("/accounts", async (c) => {
    const body = await parseBody(c, addAccountBodySchema);
    return body.ok ? handle(c, () => collector.addAccount(body.data.userId)) : body.res;
  });
  r.delete("/accounts/:accountId", async (c) => {
    const id = idParam(c, "accountId");
    return id ? handle(c, () => collector.deleteAccount(id)) : fail(c, 400, "bad-request", "账号 ID 格式不对");
  });
  r.put("/accounts/:accountId/auto", async (c) => {
    const id = idParam(c, "accountId");
    if (!id) return fail(c, 400, "bad-request", "账号 ID 格式不对");
    const body = await parseBody(c, autoCollectBodySchema);
    return body.ok ? handle(c, () => collector.setAuto(id, body.data)) : body.res;
  });
  r.post("/accounts/:accountId/trial", async (c) => {
    const id = idParam(c, "accountId");
    return id ? handle(c, () => collector.retrial(id)) : fail(c, 400, "bad-request", "账号 ID 格式不对");
  });
  r.post("/accounts/:accountId/trial/confirm", async (c) => {
    const id = idParam(c, "accountId");
    return id ? handle(c, () => collector.confirmTrial(id)) : fail(c, 400, "bad-request", "账号 ID 格式不对");
  });
  return r;
}
