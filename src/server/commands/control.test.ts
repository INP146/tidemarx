import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AlreadyRunning, ControlError, type ControlServer, listenControl, queryStatus, type ServerStatus } from "./control";

let dir: string;
let socket: string;
let open: ControlServer[];

const status = (pid: number): ServerStatus => ({
  pid,
  url: "http://127.0.0.1:8787",
  home: "/srv/tidemarx",
  startedAt: "2026-01-01T00:00:00.000Z",
  workerReady: true,
  version: "1.0.0",
  codeRoot: "/srv/tidemarx/versions/1.0.0",
});

beforeEach(() => {
  // socket 路径有长度上限，放在 /tmp 下。
  dir = fs.mkdtempSync("/tmp/xfc-");
  socket = path.join(dir, "run", "server.sock");
  open = [];
});

afterEach(async () => {
  await Promise.all(open.map((c) => c.close()));
  fs.rmSync(dir, { recursive: true, force: true });
});

async function listen(pid = 100) {
  const c = await listenControl(socket, () => status(pid));
  open.push(c);
  return c;
}

describe("control socket", () => {
  it("answers status in a private directory, and removes the socket on close", async () => {
    const c = await listen();
    expect(fs.statSync(path.dirname(socket)).mode & 0o777).toBe(0o700);
    expect(await queryStatus(socket)).toEqual(status(100));
    await c.close();
    open = [];
    expect(fs.existsSync(socket)).toBe(false);
    expect(await queryStatus(socket)).toBeUndefined();
  });

  it("refuses to start a second server in the same home", async () => {
    await listen(100);
    const second = listenControl(socket, () => status(200));
    await expect(second).rejects.toBeInstanceOf(AlreadyRunning);
    await expect(second).rejects.toThrow(/PID 100/);
  });

  it("replaces a socket left by a server that died", async () => {
    fs.mkdirSync(path.dirname(socket), { mode: 0o700 });
    const stale = net.createServer().listen(socket);
    await new Promise((r) => stale.once("listening", r));
    // 模拟进程被 kill -9：文件还在，但没人在听。Node 正常关闭时会删掉文件，所以先复制一份留下的文件。
    fs.renameSync(socket, `${socket}.keep`);
    await new Promise((r) => stale.close(r));
    fs.renameSync(`${socket}.keep`, socket);
    expect(await queryStatus(socket)).toBeUndefined();
    await listen(300);
    expect((await queryStatus(socket))?.pid).toBe(300);
  });

  it("does not overwrite a file that is not a socket", async () => {
    fs.mkdirSync(path.dirname(socket), { mode: 0o700 });
    fs.writeFileSync(socket, "not a socket");
    await expect(listenControl(socket, () => status(1))).rejects.toThrow(/不是 socket/);
    expect(fs.readFileSync(socket, "utf8")).toBe("not a socket");
  });

  it("refuses a directory other users can enter", async () => {
    fs.mkdirSync(path.dirname(socket), { mode: 0o755 });
    fs.chmodSync(path.dirname(socket), 0o755);
    await expect(listenControl(socket, () => status(1))).rejects.toBeInstanceOf(ControlError);
    expect(fs.statSync(path.dirname(socket)).mode & 0o777).toBe(0o755);
  });

  it("refuses a path too long for a socket", async () => {
    const long = path.join(dir, "x".repeat(120), "server.sock");
    await expect(listenControl(long, () => status(1))).rejects.toThrow(/太长/);
  });
});
