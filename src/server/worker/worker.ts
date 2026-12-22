import { z } from "zod";
import { type CollectProgress, type CollectVia, handleSchema, proxySchema, type XCookies, xCookiesSchema } from "../../shared/collector";
import { userIdSchema } from "../../shared/userId";
import { type RawResponse, sendOverSocket } from "../unixHttp";

// Node 访问 Python worker（twscrape）的唯一入口。worker 只监听一个 Unix socket（所在目录只有本用户能进），只由 Node 访问；
// 不监听 TCP 端口，所以本机别的用户的程序调不到它（见 collector/src/tidemarx_worker/__main__.py、docs/install.md）。
// 协议只在这里定义；worker 那边用 pydantic 写对应的模型（collector/src/tidemarx_worker/protocol.py），
// 两边用同一份 JSON 样例（collector/contract/）做契约测试（见 docs/architecture.md「以后的数据源」）。
// worker 的响应是外部输入，一律用 zod 校验，多出来的字段忽略；请求在发出前也校验，并且不允许多余字段。
//
//   GET    /health                    → { twscrapeVersion }
//   GET    /logins                    → WorkerLogin[]
//   POST   /logins                    { pool: "alt", cookies, username, proxy } | { pool: "self", cookies, userId, proxy } → WorkerLogin
//   PUT    /logins/:userId/cookies    { cookies } → WorkerLogin
//   PUT    /logins/:userId/proxy      { proxy } → WorkerLogin（先用新代理请求一次，通了才保存）
//   DELETE /logins/:userId            → {}
//   POST   /users/lookup              { ids }（1–10 个）→ { users, missing, deferred, deferredReason }（逐个查，用小号池）
//   POST   /users/by-handle           { username } → { profile, followersCount, friendsCount }（用小号池按 handle 查一个人；查不到 404）
//   POST   /follows/collect                   { accountId, via: "alt" | "self" } → 202 { jobId }（在后台拉；不能采时当场返回错误）
//   GET    /follows/collect/:jobId            → { status: "running", startedAt, progress } | { status: "done", result } | { status: "failed", message, code }
//                                        （code 为 "protected"：对方锁推，小号看不到它的列表）
//   POST   /posts/timeline             { accountId, via, cursor } → { page, cursor, retryAt }（时间线的一页；对方锁推时 409，code 为 "protected"）
//   POST   /posts/details              { accountId, via, ids }（1–10 个）→ { posts, profiles, unavailable, failed, deferred, retryAt }（逐个查单帖）
//
// 帖子一次只拉一页、限流时立刻返回，不用后台任务。关注的采集为什么是后台任务：拉大账号加上等限流可能要几个小时，HTTP 请求等响应头一般只等几分钟，
// 一个挂几个小时的请求也经不起任何一边重启。httpWorker.collect 发起后轮询，对调用方仍是“给账号、拿列表”。
//
// 出错时返回 4xx/5xx 和 { message, code }，message 是给用户看的中文，code 多数时候为 null。

const isoSchema = z.iso.datetime({ offset: true });

/** 登录在 worker 里的一个采集账号。self 池里的账号只能采集它自己（userId 就是被采集的账号）。 */
export const workerLoginSchema = z.object({
  userId: userIdSchema,
  username: z.string().min(1),
  displayName: z.string(),
  pool: z.enum(["alt", "self"]),
  /** 代理，密码已换成 ***；完整的只存在 worker 里。 */
  proxy: z.string().nullable(),
  // 不认识的状态当作失效，不让整个列表解析失败。
  status: z.enum(["active", "rate_limited", "invalid"]).catch("invalid"),
  limitedUntil: isoSchema.nullable(),
  lastUsedAt: isoSchema.nullable(),
  addedAt: isoSchema,
});
export type WorkerLogin = z.infer<typeof workerLoginSchema>;

export const workerHealthSchema = z.object({ twscrapeVersion: z.string() });

/** 一个用户的资料。 */
export const workerProfileSchema = z.object({
  id: userIdSchema,
  username: z.string().min(1),
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
  protected: z.boolean(),
  /** 简介原文，里面的链接是 t.co 短链，原地址和显示文字在 descriptionLinks（来自 X 的 entities）。 */
  description: z.string(),
  descriptionLinks: z.array(z.object({ shortUrl: z.string().min(1), url: z.string().min(1), display: z.string().min(1) })),
  /** 认证标记：blue 蓝标、business 金标（机构）、government 灰标（政府）。 */
  verified: z.enum(["blue", "business", "government"]).nullable(),
  /** X 给的横幅地址，没带尺寸；没有为 null。 */
  bannerUrl: z.string().nullable(),
  location: z.string(),
  joinedAt: isoSchema.nullable(),
  /** X 资料里显示的数字。 */
  followersCount: z.number().int().min(0),
  followingCount: z.number().int().min(0),
  postsCount: z.number().int().min(0),
});
export type WorkerProfile = z.infer<typeof workerProfileSchema>;

/** 拉一次列表的结果。列表越靠前越晚关注，worker 负责去掉翻页时重复的 ID。 */
export const collectResultSchema = z.object({
  takenAt: isoSchema,
  account: z.object({
    id: userIdSchema,
    username: z.string().min(1),
    displayName: z.string(),
    /** 资料里显示的人数，用来判断列表是否拉全。 */
    followersCount: z.number().int().min(0),
    friendsCount: z.number().int().min(0),
  }),
  followers: z.array(userIdSchema),
  following: z.array(userIdSchema),
  /** 两个列表里每个人（和账号自己）的资料。 */
  profiles: z.array(workerProfileSchema),
});
export type CollectResult = z.infer<typeof collectResultSchema>;

/** 出错时的响应。 */
export const workerErrorSchema = z.object({ message: z.string().min(1), code: z.enum(["protected"]).nullable() });

const cookiesRequestSchema = z.strictObject(xCookiesSchema.shape);

/**
 * 添加采集账号。twscrape 查不了 cookie 属于谁，所以由调用方说明：小号池给 handle（worker 用 user_by_login 查出 ID），
 * self 池给被追踪账号的 ID（worker 用 user_by_id 查出现在的 handle）。worker 不核实 cookie 真的属于这个号。
 */
export const addLoginRequestSchema = z.discriminatedUnion("pool", [
  z.strictObject({ pool: z.literal("alt"), cookies: cookiesRequestSchema, username: handleSchema, proxy: proxySchema.nullable() }),
  z.strictObject({ pool: z.literal("self"), cookies: cookiesRequestSchema, userId: userIdSchema, proxy: proxySchema.nullable() }),
]);
export type AddLoginRequest = z.infer<typeof addLoginRequestSchema>;

/** 采集进度。资料里的人数（reported）拉完资料后才有；updatedAt 很久不动，多半是在等限流。 */
export const collectProgressSchema = z.object({
  phase: z.enum(["profile", "followers", "following"]),
  followers: z.number().int().min(0),
  following: z.number().int().min(0),
  reported: z.object({ followers: z.number().int().min(0), following: z.number().int().min(0) }).nullable(),
  updatedAt: isoSchema,
}) satisfies z.ZodType<CollectProgress>;

export const LOOKUP_BATCH = 10;
export const lookupRequestSchema = z.strictObject({ ids: z.array(userIdSchema).min(1).max(LOOKUP_BATCH) });
/** 查到的、X 上没有的、这次没查成的（原因在 deferredReason），三组合起来正好是请求里的 ids。 */
export const lookupResultSchema = z.object({
  users: z.array(workerProfileSchema),
  missing: z.array(userIdSchema),
  deferred: z.array(userIdSchema),
  deferredReason: z.string().nullable(),
});
export type LookupResult = z.infer<typeof lookupResultSchema>;

/** 按 handle 查一个人（添加被追踪的账号时用）。 */
export const userByHandleRequestSchema = z.strictObject({ username: handleSchema });
export const userByHandleResultSchema = z.object({
  profile: workerProfileSchema,
  followersCount: z.number().int().min(0),
  friendsCount: z.number().int().min(0),
});
export type UserByHandleResult = z.infer<typeof userByHandleResultSchema>;

export const collectJobStartedSchema = z.object({ jobId: z.string().regex(/^[0-9a-f]{32}$/) });

export const collectJobSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("running"), startedAt: isoSchema, progress: collectProgressSchema }),
  z.object({ status: z.literal("done"), result: collectResultSchema }),
  z.object({ status: z.literal("failed"), message: z.string().min(1), code: z.enum(["protected"]).nullable() }),
]);

export const replaceCookiesRequestSchema = z.strictObject({ cookies: cookiesRequestSchema });
export const setProxyRequestSchema = z.strictObject({ proxy: proxySchema.nullable() });
export const collectRequestSchema = z.strictObject({ accountId: userIdSchema, via: z.enum(["alt", "self"]) satisfies z.ZodType<CollectVia> });

// ---- 帖子（docs/posts.md）。帖子 ID 和用户 ID 格式一样，都用 userIdSchema ----

const postIdSchema = userIdSchema;
const linkSchema = z.object({ shortUrl: z.string().min(1), url: z.string().min(1), display: z.string().min(1) });

/** 帖子自己的一个媒体。url 是要下载的那个版本：视频是码率最高的，图片是原地址（下载时加 name=orig）。 */
export const workerMediaSchema = z.object({
  xMediaId: z.string().nullable(),
  kind: z.enum(["photo", "video", "gif"]),
  url: z.string().min(1),
  altText: z.string().nullable(),
  width: z.number().int().min(0).nullable(),
  height: z.number().int().min(0).nullable(),
});

/** 一条有自己内容的帖子（转发不算）。可以既是回复又带引用。 */
export const workerPostSchema = z.object({
  id: postIdSchema,
  authorId: userIdSchema,
  replyToId: postIdSchema.nullable(),
  replyToUserId: userIdSchema.nullable(),
  quotedId: postIdSchema.nullable(),
  text: z.string(),
  links: z.array(linkSchema),
  postedAt: isoSchema,
  media: z.array(workerMediaSchema),
  /** 直接作为条目拿到的；false 是嵌在转发、引用里带出来的，可能缺字段。 */
  direct: z.boolean(),
  /** twscrape 解析后的完整数据，JSON 字符串。里面的 ID 是超过 2^53 的数字，不要直接 JSON.parse 后用。 */
  payload: z.string().min(1),
});
export type WorkerPost = z.infer<typeof workerPostSchema>;

/** 时间线上的一条。转发的 id 是转发自己的 ID，postId 是原帖。pinned：只因为置顶才出现在这一页。 */
export const timelineItemSchema = z.object({
  id: postIdSchema,
  kind: z.enum(["post", "repost"]),
  postId: postIdSchema,
  at: isoSchema,
  pinned: z.boolean(),
});

export const GAP_REASONS = ["collapsed", "parse", "repost"] as const;
export const timelinePageSchema = z.object({
  items: z.array(timelineItemSchema),
  posts: z.array(workerPostSchema),
  profiles: z.array(workerProfileSchema),
  /** 提到、但没拿到内容的帖子。 */
  missing: z.array(z.object({ id: postIdSchema, reason: z.enum(GAP_REASONS) })),
});
export type TimelinePage = z.infer<typeof timelinePageSchema>;

/** retryAt 有值：小号都在限流，这次没拉成。否则 cursor 为 null 就是翻到头了（page 也可能为 null）。 */
export const timelineResultSchema = z.object({
  page: timelinePageSchema.nullable(),
  cursor: z.string().min(1).nullable(),
  retryAt: isoSchema.nullable(),
});
export type TimelineResult = z.infer<typeof timelineResultSchema>;

export const postDetailsResultSchema = z.object({
  posts: z.array(workerPostSchema),
  profiles: z.array(workerProfileSchema),
  /** X 明确说看不到的；别的查不到都在 failed 里。 */
  unavailable: z.array(postIdSchema),
  failed: z.array(z.object({ id: postIdSchema, message: z.string().min(1) })),
  deferred: z.array(postIdSchema),
  retryAt: isoSchema.nullable(),
});
export type PostDetailsResult = z.infer<typeof postDetailsResultSchema>;

const viaSchema = z.enum(["alt", "self"]) satisfies z.ZodType<CollectVia>;
export const timelineRequestSchema = z.strictObject({ accountId: userIdSchema, via: viaSchema, cursor: z.string().min(1).nullable() });
export const DETAILS_BATCH = 10;
export const postDetailsRequestSchema = z.strictObject({ accountId: userIdSchema, via: viaSchema, ids: z.array(postIdSchema).min(1).max(DETAILS_BATCH) });

export interface WorkerClient {
  health(): Promise<{ twscrapeVersion: string }>;
  listLogins(): Promise<WorkerLogin[]>;
  addLogin(req: AddLoginRequest): Promise<WorkerLogin>;
  replaceCookies(userId: string, cookies: XCookies): Promise<WorkerLogin>;
  setProxy(userId: string, proxy: string | null): Promise<WorkerLogin>;
  deleteLogin(userId: string): Promise<void>;
  /** 逐个查一批人的资料（最多 LOOKUP_BATCH 个）。 */
  lookupUsers(ids: string[]): Promise<LookupResult>;
  /** 用小号池按 handle 查一个人（资料和人数）；查不到抛 WorkerRejected(404)。 */
  userByHandle(username: string): Promise<UserByHandleResult>;
  /** 用 via 指定的池拉一次列表，期间每次查到新进度就调用 onProgress。worker 那边失败时抛 WorkerRejected（对方锁推时 code 为 "protected"）。 */
  collect(accountId: string, via: CollectVia, onProgress?: (p: CollectProgress) => void): Promise<CollectResult>;
  /** 拉时间线的一页。cursor 是上一页给的，null 从最新的开始。 */
  timeline(accountId: string, via: CollectVia, cursor: string | null): Promise<TimelineResult>;
  /** 逐个查单帖（最多 DETAILS_BATCH 条）。 */
  postDetails(accountId: string, via: CollectVia, ids: string[]): Promise<PostDetailsResult>;
}

/** 连不上 worker（没运行、超时）。 */
export class WorkerUnreachable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkerUnreachable";
  }
}

/** worker 拒绝了请求（cookie 无效、登录的不是这个号、被限流等），message 直接给用户看。code 为 "protected"：对方锁推，小号看不到。 */
export class WorkerRejected extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: "protected" | null = null,
  ) {
    super(message);
    this.name = "WorkerRejected";
  }
}

const onlyCookies = ({ authToken, ct0 }: XCookies): XCookies => ({ authToken, ct0 });

const SHORT_TIMEOUT_MS = 30_000;
/** 比 worker 自己的上限（posts.py 的 TIMEOUT_S，90 秒）长，再留出排在另一个请求后面的时间。 */
const POSTS_TIMEOUT_MS = 200_000;

export interface HttpWorkerOptions {
  /** 查采集进度的间隔。 */
  pollMs?: number;
  /** 查进度时连续连不上多少次就放弃（worker 短暂重启时，任务本来也没了，会查到 404）。 */
  maxUnreachablePolls?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 连不上时给人看的原因。 */
function unreachableReason(e: unknown): string {
  const err = e as { name?: string; code?: string; cause?: { name?: string } };
  if (err.name === "AbortError" && err.cause?.name === "TimeoutError") return "超时";
  if (err.code === "ENOENT" || err.code === "ECONNREFUSED") return "没有在运行";
  return err.code ?? String(e);
}

/** 经 Unix socket 访问 worker。 */
export function httpWorker(socketPath: string, options: HttpWorkerOptions = {}): WorkerClient {
  const pollMs = options.pollMs ?? 10_000;
  const maxUnreachable = options.maxUnreachablePolls ?? 6;
  const sleep = options.sleep ?? defaultSleep;
  async function call<T>(method: string, path: string, schema: z.ZodType<T>, body?: unknown, timeoutMs = SHORT_TIMEOUT_MS): Promise<T> {
    let res: RawResponse;
    try {
      res = await sendOverSocket(socketPath, method, path, body, timeoutMs);
    } catch (e) {
      throw new WorkerUnreachable(`连不上采集服务 ${socketPath}（${unreachableReason(e)}）。`);
    }
    const json = (() => {
      try {
        return JSON.parse(res.text) as unknown;
      } catch {
        return undefined;
      }
    })();
    if (res.status < 200 || res.status >= 300) {
      const error = workerErrorSchema.safeParse(json);
      throw new WorkerRejected(res.status, error.success ? error.data.message : `采集服务返回了错误（HTTP ${res.status}）。`, error.success ? error.data.code : null);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new Error(`采集服务返回的数据格式不对（${method} ${path}）：${z.prettifyError(parsed.error)}`);
    return parsed.data;
  }
  const enc = encodeURIComponent;
  return {
    health: () => call("GET", "/health", workerHealthSchema),
    listLogins: () => call("GET", "/logins", z.array(workerLoginSchema)),
    // 请求体在这里按协议重新组装再校验，不原样转发调用方给的对象（cookie 只取两项，免得别的东西跟着发出去）。
    addLogin: (req) => call("POST", "/logins", workerLoginSchema, addLoginRequestSchema.parse({ ...req, cookies: onlyCookies(req.cookies) })),
    replaceCookies: (userId, cookies) =>
      call("PUT", `/logins/${enc(userId)}/cookies`, workerLoginSchema, replaceCookiesRequestSchema.parse({ cookies: onlyCookies(cookies) })),
    setProxy: (userId, proxy) => call("PUT", `/logins/${enc(userId)}/proxy`, workerLoginSchema, setProxyRequestSchema.parse({ proxy })),
    deleteLogin: async (userId) => {
      await call("DELETE", `/logins/${enc(userId)}`, z.unknown());
    },
    // 一批 10 个逐个查，每个一两秒；所有账号都被限流时 worker 立刻返回，所以 90 秒够了。
    lookupUsers: (ids) => call("POST", "/users/lookup", lookupResultSchema, lookupRequestSchema.parse({ ids }), 90_000),
    userByHandle: (username) => call("POST", "/users/by-handle", userByHandleResultSchema, userByHandleRequestSchema.parse({ username })),
    async collect(accountId, via, onProgress) {
      const { jobId } = await call("POST", "/follows/collect", collectJobStartedSchema, collectRequestSchema.parse({ accountId, via }));
      let unreachable = 0;
      for (;;) {
        await sleep(pollMs);
        let job: z.infer<typeof collectJobSchema>;
        try {
          job = await call("GET", `/follows/collect/${jobId}`, collectJobSchema);
        } catch (e) {
          if (e instanceof WorkerUnreachable && ++unreachable < maxUnreachable) continue;
          throw e;
        }
        unreachable = 0;
        if (job.status === "done") return job.result;
        if (job.status === "failed") throw new WorkerRejected(502, job.message, job.code);
        onProgress?.(job.progress);
      }
    },
    timeline: (accountId, via, cursor) =>
      call("POST", "/posts/timeline", timelineResultSchema, timelineRequestSchema.parse({ accountId, via, cursor }), POSTS_TIMEOUT_MS),
    postDetails: (accountId, via, ids) =>
      call("POST", "/posts/details", postDetailsResultSchema, postDetailsRequestSchema.parse({ accountId, via, ids }), POSTS_TIMEOUT_MS),
  };
}
