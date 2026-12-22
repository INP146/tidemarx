import type { CollectProgress, CollectVia, XCookies } from "../../../shared/collector";
import {
  type AddLoginRequest,
  type CollectResult,
  type LookupResult,
  type PostDetailsResult,
  type TimelineResult,
  type UserByHandleResult,
  type WorkerClient,
  type WorkerLogin,
  type WorkerProfile,
  WorkerRejected,
  WorkerUnreachable,
} from "../worker";

/** 和 worker 一样遮住代理的密码。 */
const redact = (proxy: string | null) => proxy?.replace(/(:\/\/[^\s:@/]+):[^\s@/]*@/, "$1:***@") ?? null;

/** 测试用的 worker：账号存在内存里，拉列表的结果由测试指定。 */
export class FakeWorker implements WorkerClient {
  logins: WorkerLogin[] = [];
  /** 设为 true 时，所有调用都像连不上一样失败。 */
  down = false;
  /** X 上存在的用户：addLogin 按 handle 或 ID 在这里查（不区分大小写，和 X 一样）。 */
  users = [{ userId: "900", username: "spare", displayName: "Spare" }];
  /** collect 的结果：按账号给出，或者给一个函数（可以抛错，也可以用 onProgress 报进度）。 */
  collectFor = new Map<string, CollectResult | ((onProgress: (p: CollectProgress) => void) => CollectResult | Promise<CollectResult>)>();
  collectCalls: { accountId: string; via: CollectVia }[] = [];
  /** 查资料：X 上查得到的人；limited 设为 true 时像所有小号都被限流一样，全部 deferred。 */
  known = new Map<string, WorkerProfile>();
  limited = false;
  lookupCalls: string[][] = [];
  byHandleCalls: string[] = [];
  /** 时间线：按账号给一个函数，参数是游标；单帖：给一个函数，参数是 ID。都可以抛错。 */
  timelineFor = new Map<string, (cursor: string | null) => TimelineResult | Promise<TimelineResult>>();
  detailsFor: (ids: string[]) => PostDetailsResult | Promise<PostDetailsResult> = (ids) => ({
    posts: [], profiles: [], unavailable: [], failed: ids.map((id) => ({ id, message: "没有内容" })), deferred: [], retryAt: null,
  });
  timelineCalls: { accountId: string; via: CollectVia; cursor: string | null }[] = [];
  detailCalls: string[][] = [];

  private check() {
    if (this.down) throw new WorkerUnreachable("连不上采集服务（ECONNREFUSED）。");
  }

  async health() {
    this.check();
    return { twscrapeVersion: "0.21.1" };
  }

  async listLogins() {
    this.check();
    return this.logins;
  }

  async addLogin(req: AddLoginRequest) {
    this.check();
    const who =
      req.pool === "self" ? this.users.find((u) => u.userId === req.userId) : this.users.find((u) => u.username.toLowerCase() === req.username.toLowerCase());
    if (!who) throw new WorkerRejected(404, req.pool === "self" ? `X 上找不到 ID 为 ${req.userId} 的账号` : `X 上找不到 @${req.username}`);
    if (this.logins.some((l) => l.userId === who.userId)) throw new WorkerRejected(409, `@${who.username} 已经添加过了`);
    const login: WorkerLogin = { ...who, pool: req.pool, proxy: redact(req.proxy), status: "active", limitedUntil: null, lastUsedAt: null, addedAt: "2026-01-01T00:00:00.000Z" };
    this.logins.push(login);
    return login;
  }

  async replaceCookies(userId: string, _cookies: XCookies) {
    this.check();
    const login = this.logins.find((l) => l.userId === userId);
    if (!login) throw new WorkerRejected(404, "没有这个采集账号");
    login.status = "active";
    return login;
  }

  async setProxy(userId: string, proxy: string | null) {
    this.check();
    const login = this.logins.find((l) => l.userId === userId);
    if (!login) throw new WorkerRejected(404, "没有这个采集账号");
    login.proxy = redact(proxy);
    return login;
  }

  async deleteLogin(userId: string) {
    this.check();
    this.logins = this.logins.filter((l) => l.userId !== userId);
  }

  async lookupUsers(ids: string[]): Promise<LookupResult> {
    this.check();
    this.lookupCalls.push(ids);
    if (this.limited) return { users: [], missing: [], deferred: ids, deferredReason: "小号都被限流或失效了" };
    return {
      users: ids.flatMap((id) => this.known.get(id) ?? []),
      missing: ids.filter((id) => !this.known.has(id)),
      deferred: [],
      deferredReason: null,
    };
  }

  async userByHandle(username: string): Promise<UserByHandleResult> {
    this.check();
    this.byHandleCalls.push(username);
    const found = [...this.known.values()].find((p) => p.username.toLowerCase() === username.toLowerCase());
    if (!found) throw new WorkerRejected(404, `X 上找不到 @${username}。`);
    return { profile: found, followersCount: 311, friendsCount: 102 };
  }

  async timeline(accountId: string, via: CollectVia, cursor: string | null) {
    this.check();
    this.timelineCalls.push({ accountId, via, cursor });
    const f = this.timelineFor.get(accountId);
    return f ? f(cursor) : { page: null, cursor: null, retryAt: null };
  }

  async postDetails(_accountId: string, _via: CollectVia, ids: string[]) {
    this.check();
    this.detailCalls.push(ids);
    return this.detailsFor(ids);
  }

  async collect(accountId: string, via: CollectVia, onProgress: (p: CollectProgress) => void = () => {}) {
    this.check();
    this.collectCalls.push({ accountId, via });
    const r = this.collectFor.get(accountId);
    if (!r) throw new WorkerRejected(400, "没有可以采集这个账号的登录");
    return typeof r === "function" ? r(onProgress) : r;
  }
}

/** 一个被追踪账号自己的登录（self 池）。 */
export const selfLogin = (userId: string, username: string): WorkerLogin => ({
  userId,
  username,
  displayName: username,
  pool: "self",
  proxy: null,
  status: "active",
  limitedUntil: null,
  lastUsedAt: null,
  addedAt: "2026-01-01T00:00:00.000Z",
});

/** 小号池里的一个号。 */
export const altLogin = (userId: string, username: string): WorkerLogin => ({ ...selfLogin(userId, username), pool: "alt" });
