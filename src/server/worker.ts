import { request as httpRequest } from "node:http";
import { z } from "zod";
import { type CollectProgress, handleSchema, proxySchema, type XCookies, xCookiesSchema } from "../shared/collector";
import { userIdSchema } from "../shared/userId";

// Node 访问 Python worker（twscrape）的唯一入口。worker 只监听一个 Unix socket（所在目录只有本用户能进），只由 Node 访问；
// 不监听 TCP 端口，所以本机别的用户的程序调不到它（见 collector/src/x_follower_worker/__main__.py、docs/install.md）。
// 协议只在这里定义；worker 那边用 pydantic 写对应的模型（collector/src/x_follower_worker/protocol.py），
// 两边用同一份 JSON 样例（collector/contract/）做契约测试（见 docs/architecture.md「以后的数据源」）。
// worker 的响应是外部输入，一律用 zod 校验，多出来的字段忽略；请求在发出前也校验，并且不允许多余字段。
//
//   GET    /health                    → { twscrapeVersion }
//   GET    /logins                    → WorkerLogin[]
//   POST   /logins                    { pool: "lookup", cookies, username, proxy } | { pool: "self", cookies, userId, proxy } → WorkerLogin
//   PUT    /logins/:userId/cookies    { cookies } → WorkerLogin
//   PUT    /logins/:userId/proxy      { proxy } → WorkerLogin（先用新代理请求一次，通了才保存）
//   DELETE /logins/:userId            → {}
//   POST   /users/lookup              { ids }（1–10 个）→ { users, missing, deferred, deferredReason }（逐个查，用查资料池）
//   POST   /collect                   { accountId } → 202 { jobId }（在后台拉；不能采时当场返回错误）
//   GET    /collect/:jobId            → { status: "running", startedAt, progress } | { status: "done", result } | { status: "failed", message }
//
// 采集为什么是后台任务：拉大账号加上等限流可能要几个小时，HTTP 请求等响应头一般只等几分钟，
// 一个挂几个小时的请求也经不起任何一边重启。httpWorker.collect 发起后轮询，对调用方仍是“给账号、拿列表”。
//
// 出错时返回 4xx/5xx 和 { message }，message 是给用户看的中文。

const isoSchema = z.iso.datetime({ offset: true });

/** 登录在 worker 里的一个采集账号。self 池里的账号只能采集它自己（userId 就是被采集的账号）。 */
export const workerLoginSchema = z.object({
  userId: userIdSchema,
  username: z.string().min(1),
  displayName: z.string(),
  pool: z.enum(["lookup", "self"]),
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
export const workerErrorSchema = z.object({ message: z.string().min(1) });

const cookiesRequestSchema = z.strictObject(xCookiesSchema.shape);

/**
 * 添加采集账号。twscrape 查不了 cookie 属于谁，所以由调用方说明：查资料池给 handle（worker 用 user_by_login 查出 ID），
 * self 池给被追踪账号的 ID（worker 用 user_by_id 查出现在的 handle）。worker 不核实 cookie 真的属于这个号。
 */
export const addLoginRequestSchema = z.discriminatedUnion("pool", [
  z.strictObject({ pool: z.literal("lookup"), cookies: cookiesRequestSchema, username: handleSchema, proxy: proxySchema.nullable() }),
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

export const collectJobStartedSchema = z.object({ jobId: z.string().regex(/^[0-9a-f]{32}$/) });

export const collectJobSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("running"), startedAt: isoSchema, progress: collectProgressSchema }),
  z.object({ status: z.literal("done"), result: collectResultSchema }),
  z.object({ status: z.literal("failed"), message: z.string().min(1) }),
]);

export const replaceCookiesRequestSchema = z.strictObject({ cookies: cookiesRequestSchema });
export const setProxyRequestSchema = z.strictObject({ proxy: proxySchema.nullable() });
export const collectRequestSchema = z.strictObject({ accountId: userIdSchema });

export interface WorkerClient {
  health(): Promise<{ twscrapeVersion: string }>;
  listLogins(): Promise<WorkerLogin[]>;
  addLogin(req: AddLoginRequest): Promise<WorkerLogin>;
  replaceCookies(userId: string, cookies: XCookies): Promise<WorkerLogin>;
  setProxy(userId: string, proxy: string | null): Promise<WorkerLogin>;
  deleteLogin(userId: string): Promise<void>;
  /** 逐个查一批人的资料（最多 LOOKUP_BATCH 个）。 */
  lookupUsers(ids: string[]): Promise<LookupResult>;
  /** 拉一次列表，期间每次查到新进度就调用 onProgress。worker 那边失败时抛 WorkerRejected。 */
  collect(accountId: string, onProgress?: (p: CollectProgress) => void): Promise<CollectResult>;
}

/** 连不上 worker（没运行、超时）。 */
export class WorkerUnreachable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkerUnreachable";
  }
}

/** worker 拒绝了请求（cookie 无效、登录的不是这个号、被限流等），message 直接给用户看。 */
export class WorkerRejected extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "WorkerRejected";
  }
}

const onlyCookies = ({ authToken, ct0 }: XCookies): XCookies => ({ authToken, ct0 });

const SHORT_TIMEOUT_MS = 30_000;

export interface HttpWorkerOptions {
  /** 查采集进度的间隔。 */
  pollMs?: number;
  /** 查进度时连续连不上多少次就放弃（worker 短暂重启时，任务本来也没了，会查到 404）。 */
  maxUnreachablePolls?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 一次 HTTP 请求的结果：连上了就有状态码和响应体（不管状态码是什么）。 */
interface RawResponse {
  status: number;
  text: string;
}

/**
 * 经 Unix socket 发一个 HTTP 请求。用 Node 自带的 node:http（原生支持 socketPath）；
 * 全局 fetch 要连 socket 得另装 undici，而它和 Node 内置的那份版本不一定一致。
 * 没收到完整响应（连不上、超时、中途断开）就 reject。
 */
function send(socketPath: string, method: string, path: string, body: unknown, timeoutMs: number): Promise<RawResponse> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        socketPath,
        method,
        path,
        headers: {
          host: "worker",
          ...(payload === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }),
        },
        signal: AbortSignal.timeout(timeoutMs),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
        res.on("close", () => {
          if (!res.complete) reject(new Error("响应没收完连接就断了"));
        });
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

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
      res = await send(socketPath, method, path, body, timeoutMs);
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
      throw new WorkerRejected(res.status, error.success ? error.data.message : `采集服务返回了错误（HTTP ${res.status}）。`);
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
    async collect(accountId, onProgress) {
      const { jobId } = await call("POST", "/collect", collectJobStartedSchema, collectRequestSchema.parse({ accountId }));
      let unreachable = 0;
      for (;;) {
        await sleep(pollMs);
        let job: z.infer<typeof collectJobSchema>;
        try {
          job = await call("GET", `/collect/${jobId}`, collectJobSchema);
        } catch (e) {
          if (e instanceof WorkerUnreachable && ++unreachable < maxUnreachable) continue;
          throw e;
        }
        unreachable = 0;
        if (job.status === "done") return job.result;
        if (job.status === "failed") throw new WorkerRejected(502, job.message);
        onProgress?.(job.progress);
      }
    },
  };
}
