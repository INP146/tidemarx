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
  proxy: null,
  status: "active",
  limitedUntil: null,
  lastUsedAt: "2026-01-01T00:00:00Z",
  addedAt: "2026-01-01T00:00:00.000Z",
};

/** 起一个按“方法 路径”依次回预设响应的服务；每个路径的最后一个响应会一直重复。记下收到的请求。 */
function script(routes: Record<string, [number, unknown][]>): Promise<{ url: string; requests: string[] }> {
  const requests: string[] = [];
  return new Promise((resolve) => {
    server = createServer((req, res) => {
      const key = `${req.method} ${req.url}`;
      requests.push(key);
      const queue = routes[key];
      const [status, body] = (queue && queue.length > 1 ? queue.shift() : queue?.[0]) ?? [404, { message: "not found" }];
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    }).listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, requests }));
  });
}

const JOB = "0123456789abcdef0123456789abcdef";
const result = {
  takenAt: "2026-12-15T09:00:00Z",
  account: { id: "100", username: "me", displayName: "Me", followersCount: 2, friendsCount: 0 },
  followers: ["12", "11"],
  following: [],
  profiles: [],
};
const progress = (followers: number) => ({ phase: "followers", followers, following: 0, reported: { followers: 2, following: 0 }, updatedAt: "2026-12-15T09:00:00Z" });
const running = (followers: number): [number, unknown] => [200, { status: "running", startedAt: "2026-12-15T09:00:00Z", progress: progress(followers) }];
const noWait = { pollMs: 0, sleep: async () => {} };

describe("httpWorker.collect", () => {
  it("starts a job, reports progress while polling, and returns the result", async () => {
    const { url, requests } = await script({
      "POST /collect": [[202, { jobId: JOB }]],
      [`GET /collect/${JOB}`]: [running(0), running(1), [200, { status: "done", result }]],
    });
    const seen: number[] = [];
    expect(await httpWorker(url, noWait).collect("100", (p) => seen.push(p.followers))).toEqual(result);
    expect(seen).toEqual([0, 1]);
    expect(requests).toEqual(["POST /collect", ...Array(3).fill(`GET /collect/${JOB}`)]);
  });

  it("turns a failed job into the worker's message", async () => {
    const { url } = await script({
      "POST /collect": [[202, { jobId: JOB }]],
      [`GET /collect/${JOB}`]: [[200, { status: "failed", message: "@me 的 cookie 失效了" }]],
    });
    await expect(httpWorker(url, noWait).collect("100")).rejects.toEqual(new WorkerRejected(502, "@me 的 cookie 失效了"));
  });

  it("passes on a refusal to start", async () => {
    const { url } = await script({ "POST /collect": [[409, { message: "@me 正在采集" }]] });
    await expect(httpWorker(url, noWait).collect("100")).rejects.toEqual(new WorkerRejected(409, "@me 正在采集"));
  });

  it("gives up when the job disappears because the worker restarted", async () => {
    const { url } = await script({
      "POST /collect": [[202, { jobId: JOB }]],
      [`GET /collect/${JOB}`]: [running(0), [404, { message: "采集服务里没有这次采集（可能重启过）" }]],
    });
    await expect(httpWorker(url, noWait).collect("100")).rejects.toThrow("可能重启过");
  });

  it("rides out a short outage while polling, but not a long one", async () => {
    const { url } = await script({ "POST /collect": [[202, { jobId: JOB }]], [`GET /collect/${JOB}`]: [[200, { status: "done", result }]] });
    let outage = 2;
    let polls = 0;
    // 前两次查进度时把服务停掉（模拟连不上），之后恢复。
    const flaky = httpWorker(url, {
      pollMs: 0,
      sleep: async () => {
        polls++;
      },
    });
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(input).includes("/collect/") && outage > 0) {
        outage--;
        throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
      }
      return real(input, init);
    }) as typeof fetch;
    try {
      expect(await flaky.collect("100")).toEqual(result);
      expect(polls).toBe(3);
      outage = 99;
      await expect(httpWorker(url, { ...noWait, maxUnreachablePolls: 3 }).collect("100")).rejects.toBeInstanceOf(WorkerUnreachable);
    } finally {
      globalThis.fetch = real;
    }
  });
});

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
