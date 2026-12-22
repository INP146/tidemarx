import fs from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { httpWorker, WorkerRejected, WorkerUnreachable } from "./worker";

// 用一个真的本地 HTTP 服务充当 worker，和真的 worker 一样听一个 Unix socket，验证 Node 这边怎么处理它的响应。

let server: Server | undefined;
let dir: string;
let socketPath: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "xfw-"));
  socketPath = path.join(dir, "worker.sock");
});
afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 起一个只回固定响应的服务，返回它的 socket 路径。 */
function respond(status: number, body: unknown): Promise<string> {
  return new Promise((resolve) => {
    server = createServer((_req, res) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    }).listen(socketPath, () => resolve(socketPath));
  });
}

const login = {
  userId: "900",
  username: "spare",
  displayName: "Spare",
  pool: "alt",
  proxy: null,
  status: "active",
  limitedUntil: null,
  lastUsedAt: "2026-01-01T00:00:00Z",
  addedAt: "2026-01-01T00:00:00.000Z",
};

/**
 * 起一个按“方法 路径”依次回预设响应的服务；每个路径的最后一个响应会一直重复。记下收到的请求。
 * drop(key) 返回 true 时不回响应、直接掐断连接（模拟 worker 中途挂了）。
 */
function script(
  routes: Record<string, [number, unknown][]>,
  drop: (key: string) => boolean = () => false,
): Promise<{ url: string; requests: string[] }> {
  const requests: string[] = [];
  return new Promise((resolve) => {
    server = createServer((req, res) => {
      const key = `${req.method} ${req.url}`;
      requests.push(key);
      if (drop(key)) {
        req.socket.destroy();
        return;
      }
      const queue = routes[key];
      const [status, body] = (queue && queue.length > 1 ? queue.shift() : queue?.[0]) ?? [404, { message: "not found", code: null }];
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    }).listen(socketPath, () => resolve({ url: socketPath, requests }));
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
      "POST /follows/collect": [[202, { jobId: JOB }]],
      [`GET /follows/collect/${JOB}`]: [running(0), running(1), [200, { status: "done", result }]],
    });
    const seen: number[] = [];
    expect(await httpWorker(url, noWait).collect("100", "alt", (p) => seen.push(p.followers))).toEqual(result);
    expect(seen).toEqual([0, 1]);
    expect(requests).toEqual(["POST /follows/collect", ...Array(3).fill(`GET /follows/collect/${JOB}`)]);
  });

  it("turns a failed job into the worker's message", async () => {
    const { url } = await script({
      "POST /follows/collect": [[202, { jobId: JOB }]],
      [`GET /follows/collect/${JOB}`]: [[200, { status: "failed", message: "@me 的 cookie 失效了", code: null }]],
    });
    await expect(httpWorker(url, noWait).collect("100", "alt")).rejects.toEqual(new WorkerRejected(502, "@me 的 cookie 失效了"));
  });

  it("keeps the code of a failure that needs special handling", async () => {
    const { url } = await script({
      "POST /follows/collect": [[202, { jobId: JOB }]],
      [`GET /follows/collect/${JOB}`]: [[200, { status: "failed", message: "@me 是锁推账号", code: "protected" }]],
    });
    await expect(httpWorker(url, noWait).collect("100", "alt")).rejects.toMatchObject({ status: 502, code: "protected" });
  });

  it("passes on a refusal to start", async () => {
    const { url } = await script({ "POST /follows/collect": [[409, { message: "@me 正在采集", code: null }]] });
    await expect(httpWorker(url, noWait).collect("100", "alt")).rejects.toEqual(new WorkerRejected(409, "@me 正在采集"));
  });

  it("gives up when the job disappears because the worker restarted", async () => {
    const { url } = await script({
      "POST /follows/collect": [[202, { jobId: JOB }]],
      [`GET /follows/collect/${JOB}`]: [running(0), [404, { message: "采集服务里没有这次采集（可能重启过）", code: null }]],
    });
    await expect(httpWorker(url, noWait).collect("100", "alt")).rejects.toThrow("可能重启过");
  });

  it("rides out a short outage while polling, but not a long one", async () => {
    // 前两次查进度时直接掐断连接（模拟连不上），之后恢复。
    let outage = 2;
    const { url } = await script({ "POST /follows/collect": [[202, { jobId: JOB }]], [`GET /follows/collect/${JOB}`]: [[200, { status: "done", result }]] }, (key) =>
      key.startsWith("GET /follows/collect/") && outage > 0 ? (outage--, true) : false,
    );
    let polls = 0;
    const flaky = httpWorker(url, {
      pollMs: 0,
      sleep: async () => {
        polls++;
      },
    });
    expect(await flaky.collect("100", "alt")).toEqual(result);
    expect(polls).toBe(3);
    outage = 99;
    await expect(httpWorker(url, { ...noWait, maxUnreachablePolls: 3 }).collect("100", "alt")).rejects.toBeInstanceOf(WorkerUnreachable);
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
    const w = httpWorker(await respond(400, { message: "这份 cookie 登录不上", code: null }));
    await expect(w.health()).rejects.toEqual(new WorkerRejected(400, "这份 cookie 登录不上"));
  });

  it("rejects a response of the wrong shape", async () => {
    const w = httpWorker(await respond(200, { followers: [1, 2] }));
    await expect(w.collect("100", "alt")).rejects.toThrow("采集服务返回的数据格式不对");
  });

  it("reports a worker that is not running", async () => {
    // socket 文件不存在（worker 从没启动过），以及服务停了。
    await expect(httpWorker(socketPath).health()).rejects.toThrow("没有在运行");
    const url = await respond(200, {});
    await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
    await expect(httpWorker(url).health()).rejects.toBeInstanceOf(WorkerUnreachable);
  });

  it("sends the JSON body and reads a non-ASCII response intact", async () => {
    let received = "";
    await new Promise<void>((resolve) => {
      server = createServer((req, res) => {
        req.setEncoding("utf8");
        req.on("data", (c: string) => (received += c));
        req.on("end", () => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ...login, displayName: "测试 🧪" }));
        });
      }).listen(socketPath, () => resolve());
    });
    const w = httpWorker(socketPath);
    const got = await w.setProxy("900", "socks5://user:p%40ss@proxy.example.com:1080");
    expect(JSON.parse(received)).toEqual({ proxy: "socks5://user:p%40ss@proxy.example.com:1080" });
    expect(got.displayName).toBe("测试 🧪");
  });
});
