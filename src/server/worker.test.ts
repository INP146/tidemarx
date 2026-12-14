import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { httpWorker, WorkerRejected, WorkerUnreachable } from "./worker";

// 用一个真的本地 HTTP 服务充当 worker，验证 Node 这边怎么处理它的响应。

let server: Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

/** 起一个只回固定响应的服务，返回它的地址。 */
function respond(status: number, body: unknown): Promise<string> {
  return new Promise((resolve) => {
    server = createServer((_req, res) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    }).listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`));
  });
}

const login = {
  userId: "900",
  username: "spare",
  displayName: "Spare",
  pool: "lookup",
  status: "active",
  limitedUntil: null,
  lastUsedAt: "2026-01-01T00:00:00Z",
  addedAt: "2026-01-01T00:00:00.000Z",
};

describe("httpWorker", () => {
  it("reads a valid response", async () => {
    const w = httpWorker(await respond(200, [login]));
    expect(await w.listLogins()).toEqual([login]);
  });

  it("treats an unknown login status as invalid instead of failing the whole list", async () => {
    const w = httpWorker(await respond(200, [{ ...login, status: "suspended" }]));
    expect((await w.listLogins())[0]!.status).toBe("invalid");
  });

  it("passes the worker's message through when it refuses", async () => {
    const w = httpWorker(await respond(400, { message: "这份 cookie 登录不上" }));
    await expect(w.health()).rejects.toEqual(new WorkerRejected(400, "这份 cookie 登录不上"));
  });

  it("rejects a response of the wrong shape", async () => {
    const w = httpWorker(await respond(200, { followers: [1, 2] }));
    await expect(w.collect("100")).rejects.toThrow("采集服务返回的数据格式不对");
  });

  it("reports a worker that is not running", async () => {
    const url = await respond(200, {});
    await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
    await expect(httpWorker(url).health()).rejects.toBeInstanceOf(WorkerUnreachable);
  });
});
