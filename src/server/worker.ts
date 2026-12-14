import { z } from "zod";
import { handleSchema, type XCookies, xCookiesSchema } from "../shared/collector";
import { userIdSchema } from "../shared/userId";

// Node 访问 Python worker（twscrape）的唯一入口。worker 只监听 127.0.0.1，只由 Node 访问。
// 协议只在这里定义；worker 那边用 pydantic 写对应的模型（collector/src/x_follower_worker/protocol.py），
// 两边用同一份 JSON 样例（collector/contract/）做契约测试（见 docs/architecture.md「以后的数据源」）。
// worker 的响应是外部输入，一律用 zod 校验，多出来的字段忽略；请求在发出前也校验，并且不允许多余字段。
//
//   GET    /health                    → { twscrapeVersion }
//   GET    /logins                    → WorkerLogin[]
//   POST   /logins                    { pool: "lookup", cookies, username } | { pool: "self", cookies, userId } → WorkerLogin
//   PUT    /logins/:userId/cookies    { cookies } → WorkerLogin
//   DELETE /logins/:userId            → {}
//   POST   /collect                   { accountId } → CollectResult（同步返回，大账号可能要几分钟）
//
// 出错时返回 4xx/5xx 和 { message }，message 是给用户看的中文。

const isoSchema = z.iso.datetime({ offset: true });

/** 登录在 worker 里的一个采集账号。self 池里的账号只能采集它自己（userId 就是被采集的账号）。 */
export const workerLoginSchema = z.object({
  userId: userIdSchema,
  username: z.string().min(1),
  displayName: z.string(),
  pool: z.enum(["lookup", "self"]),
  // 不认识的状态当作失效，不让整个列表解析失败。
  status: z.enum(["active", "rate_limited", "invalid"]).catch("invalid"),
  limitedUntil: isoSchema.nullable(),
  lastUsedAt: isoSchema.nullable(),
  addedAt: isoSchema,
});
export type WorkerLogin = z.infer<typeof workerLoginSchema>;

export const workerHealthSchema = z.object({ twscrapeVersion: z.string() });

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
  z.strictObject({ pool: z.literal("lookup"), cookies: cookiesRequestSchema, username: handleSchema }),
  z.strictObject({ pool: z.literal("self"), cookies: cookiesRequestSchema, userId: userIdSchema }),
]);
export type AddLoginRequest = z.infer<typeof addLoginRequestSchema>;

export const replaceCookiesRequestSchema = z.strictObject({ cookies: cookiesRequestSchema });
export const collectRequestSchema = z.strictObject({ accountId: userIdSchema });

export interface WorkerClient {
  health(): Promise<{ twscrapeVersion: string }>;
  listLogins(): Promise<WorkerLogin[]>;
  addLogin(req: AddLoginRequest): Promise<WorkerLogin>;
  replaceCookies(userId: string, cookies: XCookies): Promise<WorkerLogin>;
  deleteLogin(userId: string): Promise<void>;
  collect(accountId: string): Promise<CollectResult>;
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
/** 拉一个大账号要翻很多页，还要照 twscrape 的节奏等，给足时间。 */
const COLLECT_TIMEOUT_MS = 60 * 60_000;

/** 通过 HTTP 访问 worker。 */
export function httpWorker(baseUrl: string): WorkerClient {
  async function call<T>(method: string, path: string, schema: z.ZodType<T>, body?: unknown, timeoutMs = SHORT_TIMEOUT_MS): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${baseUrl}${path}`, {
        method,
        signal: AbortSignal.timeout(timeoutMs),
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
    } catch (e) {
      const reason = e instanceof Error && e.name === "TimeoutError" ? "超时" : ((e as { cause?: { code?: string } }).cause?.code ?? String(e));
      throw new WorkerUnreachable(`连不上采集服务 ${baseUrl}（${reason}）。`);
    }
    const json = (await res.json().catch(() => undefined)) as unknown;
    if (!res.ok) {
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
    deleteLogin: async (userId) => {
      await call("DELETE", `/logins/${enc(userId)}`, z.unknown());
    },
    collect: (accountId) => call("POST", "/collect", collectResultSchema, collectRequestSchema.parse({ accountId }), COLLECT_TIMEOUT_MS),
  };
}
