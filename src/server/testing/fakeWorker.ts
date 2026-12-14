import type { XCookies } from "../../shared/collector";
import { type AddLoginRequest, type CollectResult, type WorkerClient, type WorkerLogin, WorkerRejected, WorkerUnreachable } from "../worker";

/** 测试用的 worker：账号存在内存里，拉列表的结果由测试指定。 */
export class FakeWorker implements WorkerClient {
  logins: WorkerLogin[] = [];
  /** 设为 true 时，所有调用都像连不上一样失败。 */
  down = false;
  /** 下一次 addLogin 时 cookie 登录的是谁。 */
  nextIdentity = { userId: "900", username: "spare", displayName: "Spare" };
  /** collect 的结果：按账号给出，或者给一个函数（可以抛错）。 */
  collectFor = new Map<string, CollectResult | (() => CollectResult | Promise<CollectResult>)>();
  collectCalls: string[] = [];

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
    const who = this.nextIdentity;
    if (req.expectUserId && req.expectUserId !== who.userId) throw new WorkerRejected(400, `这份 cookie 登录的是 @${who.username}，不是要采集的账号`);
    if (this.logins.some((l) => l.userId === who.userId)) throw new WorkerRejected(409, `@${who.username} 已经添加过了`);
    const login: WorkerLogin = { ...who, pool: req.pool, status: "active", limitedUntil: null, lastUsedAt: null, addedAt: "2026-01-01T00:00:00.000Z" };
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

  async deleteLogin(userId: string) {
    this.check();
    this.logins = this.logins.filter((l) => l.userId !== userId);
  }

  async collect(accountId: string) {
    this.check();
    this.collectCalls.push(accountId);
    const r = this.collectFor.get(accountId);
    if (!r) throw new WorkerRejected(400, "没有可以采集这个账号的登录");
    return typeof r === "function" ? r() : r;
  }
}

/** 一个被追踪账号自己的登录（self 池）。 */
export const selfLogin = (userId: string, username: string): WorkerLogin => ({
  userId,
  username,
  displayName: username,
  pool: "self",
  status: "active",
  limitedUntil: null,
  lastUsedAt: null,
  addedAt: "2026-01-01T00:00:00.000Z",
});
