import { type Context, Hono } from "hono";
import { csrf } from "hono/csrf";
import { z } from "zod";
import { profilesBodySchema, type SiteStorage, timeZoneBodySchema } from "../shared/api";
import { addAccountBodySchema, addLoginBodySchema, assignPostGroupBodySchema, autoCollectBodySchema, type CollectRunPage, DATA_KINDS, previewAccountBodySchema, postCollectBodySchema, postGroupBodySchema, postSyncBodySchema, replaceCookiesBodySchema, RUN_STATES, setProxyBodySchema, trackingBodySchema } from "../shared/collector";
import { installUpdateBodySchema } from "../shared/update";
import { userIdSchema } from "../shared/userId";
import { accountExists } from "./accounts";
import { listAccounts } from "./accountSummary";
import type { Auth } from "./auth";
import { CollectorError } from "./collecting";
import type { Collector } from "./collector";
import type { DB } from "./db";
import { addFollowAccountRoutes, addFollowImportRoute } from "./follows/routes";
import { countSnapshots } from "./follows/store";
import { fail, pageQuerySchema, parseBody } from "./http";
import { addPeopleRoutes } from "./people";
import type { Media } from "./posts/media";
import { addMediaRoutes, addPostRoutes } from "./posts/routes";
import type { Profiles } from "./profiles";
import { getSettings, setTimeZone } from "./settings";
import { addSiteRoutes } from "./site";
import { type Updater, UpdateError } from "./updates";

/**
 * 所有 API 路由。数据库和采集服务从外面传进来，测试时用内存数据库和假的 worker。
 * updater 是网页上的更新（src/server/updates.ts），media 是下载的图片和视频，storage 算占了多少空间；不传时没有对应的接口（只测别的接口时）。
 */
export function createApi(db: DB, collector: Collector, profiles: Profiles, auth: Auth, { updater, media, storage }: { updater?: Updater; media?: Media; storage?: () => SiteStorage } = {}) {
  const api = new Hono();
  // 改数据的请求必须来自本站页面（浏览器会带 Sec-Fetch-Site: same-origin），挡住跨站提交表单（登录也算）。
  api.use(csrf());
  // 登录接口不用登录；之后注册的路由都要先有会话。Hono 按注册顺序匹配，所以这两行的顺序不能换。
  api.route("/auth", auth.routes);
  api.use(auth.requireSession);

  api.get("/health", (c) => c.json({ ok: true, snapshots: countSnapshots(db) }));

  addFollowImportRoute(api, db);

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
    return body.ok ? c.json(profiles.get(body.data.ids, body.data.details)) : body.res;
  });

  addPeopleRoutes(api, db);
  addPostRoutes(api, db);
  if (media) addMediaRoutes(api, media);
  addSiteRoutes(api, db);
  if (storage) api.get("/stats/storage", (c) => c.json(storage()));

  // 下面的路由都属于某个账号：先校验 ID、确认账号存在。
  const account = new Hono<{ Variables: { accountId: string } }>();
  account.use(async (c, next) => {
    const id = c.req.param("accountId");
    if (!userIdSchema.safeParse(id).success) return fail(c, 400, "bad-request", `账号 ID 格式不对：${id}`);
    if (!accountExists(db, id!)) return fail(c, 404, "not-found", `没有这个账号：${id}`);
    c.set("accountId", id!);
    await next();
  });

  addFollowAccountRoutes(account, db);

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

const runsQuerySchema = pageQuerySchema.extend({ kind: z.enum(DATA_KINDS).optional(), state: z.enum(RUN_STATES).optional() });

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
  r.get("/activity", (c) => handle(c, () => collector.activity()));
  r.get("/runs", (c) => {
    const query = runsQuerySchema.safeParse(c.req.query());
    if (!query.success) return fail(c, 400, "bad-request", z.prettifyError(query.error));
    const { offset, limit, ...filter } = query.data;
    return c.json({ total: collector.countRuns(filter), offset, items: collector.runs(limit, offset, filter) } satisfies CollectRunPage);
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
  r.put("/accounts/:accountId/tracking", async (c) => {
    const id = idParam(c, "accountId");
    if (!id) return fail(c, 400, "bad-request", "账号 ID 格式不对");
    const body = await parseBody(c, trackingBodySchema);
    return body.ok ? handle(c, () => collector.setTracking(id, body.data.tracking)) : body.res;
  });
  r.put("/accounts/:accountId/auto", async (c) => {
    const id = idParam(c, "accountId");
    if (!id) return fail(c, 400, "bad-request", "账号 ID 格式不对");
    const body = await parseBody(c, autoCollectBodySchema);
    return body.ok ? handle(c, () => collector.setAuto(id, body.data)) : body.res;
  });
  r.post("/accounts/:accountId/auto/now", async (c) => {
    const id = idParam(c, "accountId");
    return id ? handle(c, () => collector.collectNow(id)) : fail(c, 400, "bad-request", "账号 ID 格式不对");
  });
  r.put("/accounts/:accountId/posts", async (c) => {
    const id = idParam(c, "accountId");
    if (!id) return fail(c, 400, "bad-request", "账号 ID 格式不对");
    const body = await parseBody(c, postCollectBodySchema);
    return body.ok ? handle(c, () => collector.setPosts(id, body.data)) : body.res;
  });
  r.post("/accounts/:accountId/posts/sync", async (c) => {
    const id = idParam(c, "accountId");
    if (!id) return fail(c, 400, "bad-request", "账号 ID 格式不对");
    const body = await parseBody(c, postSyncBodySchema);
    return body.ok ? handle(c, () => collector.syncPosts(id, body.data.full)) : body.res;
  });
  const groupParam = (c: Context) => {
    const id = Number(c.req.param("groupId"));
    return Number.isSafeInteger(id) && id > 0 ? id : undefined;
  };
  r.post("/post-groups", async (c) => {
    const body = await parseBody(c, postGroupBodySchema);
    return body.ok ? handle(c, () => collector.postGroups.create(body.data)) : body.res;
  });
  r.post("/post-groups/assign", async (c) => {
    const body = await parseBody(c, assignPostGroupBodySchema);
    return body.ok ? handle(c, () => collector.assignPosts(body.data.accountIds, body.data.groupId)) : body.res;
  });
  r.put("/post-groups/:groupId", async (c) => {
    const id = groupParam(c);
    if (!id) return fail(c, 400, "bad-request", "分组 ID 格式不对");
    const body = await parseBody(c, postGroupBodySchema);
    return body.ok ? handle(c, () => collector.postGroups.update(id, body.data)) : body.res;
  });
  r.delete("/post-groups/:groupId", async (c) => {
    const id = groupParam(c);
    return id ? handle(c, () => collector.postGroups.remove(id)) : fail(c, 400, "bad-request", "分组 ID 格式不对");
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
