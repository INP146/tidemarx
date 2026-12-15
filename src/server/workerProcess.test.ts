import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { httpWorker } from "./worker";
import { superviseWorker, type WorkerProcess, type WorkerProcessOptions } from "./workerProcess";

const FAKE = path.join(import.meta.dirname, "testing", "fakeWorkerProcess.mjs");

let dir: string;
let socket: string;
let startsFile: string;
let logs: string[];
let running: WorkerProcess[];

beforeEach(() => {
  // socket 路径有长度上限，放在 /tmp 下而不是系统默认的深层临时目录。
  dir = fs.mkdtempSync("/tmp/xfp-");
  socket = path.join(dir, "worker.sock");
  startsFile = path.join(dir, "starts");
  fs.writeFileSync(startsFile, "");
  logs = [];
  running = [];
});

afterEach(async () => {
  await Promise.all(running.map((w) => w.stop()));
  fs.rmSync(dir, { recursive: true, force: true });
});

function supervise(mode: string, overrides: Partial<WorkerProcessOptions> = {}) {
  const worker = httpWorker(socket);
  const w = superviseWorker({
    command: process.execPath,
    args: [FAKE, "--socket", socket, "--starts", startsFile, "--mode", mode],
    health: () => worker.health(),
    log: (m) => logs.push(m),
    healthPollMs: 10,
    minBackoffMs: 20,
    maxBackoffMs: 80,
    ...overrides,
  });
  running.push(w);
  w.start();
  return w;
}

const starts = () => fs.readFileSync(startsFile, "utf8").split("\n").filter(Boolean).map(Number);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(check: () => boolean, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("等待超时");
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("superviseWorker", () => {
  it("is ready once the worker answers its health check, and stops it on stop()", async () => {
    const w = supervise("normal");
    expect(w.ready).toBe(false);
    await until(() => w.ready);
    const pid = w.pid!;
    expect(alive(pid)).toBe(true);
    await w.stop();
    expect(w.ready).toBe(false);
    expect(alive(pid)).toBe(false);
    expect(starts()).toHaveLength(1);
  });

  it("restarts a worker that exits, waiting longer each time", async () => {
    const w = supervise("crash");
    await until(() => starts().length >= 4);
    await w.stop();
    expect(w.ready).toBe(false);
    expect(logs.slice(0, 3)).toEqual([
      "采集服务退出了（退出码 3），0 秒后重启。",
      "采集服务退出了（退出码 3），0 秒后重启。",
      "采集服务退出了（退出码 3），0 秒后重启。",
    ]);
    const count = starts().length;
    await new Promise((r) => setTimeout(r, 200));
    expect(starts()).toHaveLength(count); // stop() 之后不再重启
  });

  it("restarts a worker that was killed after becoming ready", async () => {
    const w = supervise("normal");
    await until(() => w.ready);
    const first = w.pid!;
    process.kill(first, "SIGKILL");
    await until(() => !w.ready);
    await until(() => w.ready && w.pid !== first);
    expect(starts()).toHaveLength(2);
    expect(logs[0]).toMatch(/被信号 SIGKILL 结束了/);
  });

  it("kills a worker that ignores SIGTERM after the stop timeout", async () => {
    const w = supervise("ignore-term", { stopTimeoutMs: 200 });
    await until(() => w.ready);
    const pid = w.pid!;
    await w.stop();
    expect(alive(pid)).toBe(false);
    expect(logs.at(-1)).toMatch(/没有退出，强制结束/);
  });

  it("keeps retrying when the worker cannot be started at all", async () => {
    const w = supervise("normal", { command: path.join(dir, "no-such-python") });
    await until(() => logs.length >= 2);
    expect(logs[0]).toMatch(/没有启动起来（ENOENT/);
    expect(w.ready).toBe(false);
  });

  it("kills and restarts a worker that never becomes ready", async () => {
    const w = supervise("normal", { health: () => Promise.reject(new Error("不健康")), readyTimeoutMs: 100 });
    await until(() => starts().length >= 2);
    expect(logs[0]).toMatch(/没有就绪，结束它重来/);
    expect(w.ready).toBe(false);
  });
});

it("the worker exits when the process that started it dies", async () => {
  // 模拟 Node 被 kill -9：中间进程带起 worker 后被 SIGKILL，管道断开，worker 应该自己退出。
  const parent = spawn(
    process.execPath,
    [
      "-e",
      `const { spawn } = require("node:child_process");
       const c = spawn(process.execPath, ${JSON.stringify([FAKE, "--socket", "SOCK", "--starts", "STARTS", "--mode", "normal"])}
         .map((a) => a === "SOCK" ? ${JSON.stringify(socket)} : a === "STARTS" ? ${JSON.stringify(startsFile)} : a),
         { stdio: ["pipe", "inherit", "inherit"], detached: true });
       setInterval(() => {}, 1000);`,
    ],
    { stdio: "ignore" },
  );
  await until(() => starts().length === 1 && fs.existsSync(socket));
  const [workerPid] = starts();
  parent.kill("SIGKILL");
  await until(() => !alive(workerPid!));
});
