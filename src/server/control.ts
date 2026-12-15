import fs from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { z } from "zod";
import { sendOverSocket } from "./unixHttp";

// 服务的控制 socket（家目录里的 run/server.sock），设计见 docs/install.md“统一的命令”。两个用处：
// - 单实例锁：同一个家目录同时只能有一个服务，否则两个 Node 写同一个库、两个 worker 抢同一个 socket。
//   启动时 socket 能连上就拒绝启动；连不上（上次没清掉）就删掉重来。
// - x-follower status 经它问运行中的服务：PID、网址、采集服务是否就绪。
// 不用 PID 文件：PID 会被别的进程复用，“文件里的 PID 还活着”不等于服务还在。
// 和 worker 的 socket 在同一个目录，同样要求目录只有本用户能进（worker 那边也检查，见 __main__.py 的 prepare_socket）。

export const serverStatusSchema = z.object({
  pid: z.number().int(),
  url: z.string(),
  home: z.string(),
  startedAt: z.string(),
  workerReady: z.boolean(),
  /** 运行中的代码的版本（开发时是 null）和代码目录（真实路径，安装后是 versions/<版本>）。
   *  安装脚本据此不删掉正在运行的那个版本（scripts/install.sh 第 7 步）。 */
  version: z.string().nullable(),
  codeRoot: z.string(),
});
export type ServerStatus = z.infer<typeof serverStatusSchema>;

/** sockaddr_un.sun_path 的长度（含结尾的 \0）：macOS 104，Linux 108。 */
const MAX_SOCKET_PATH = (process.platform === "darwin" ? 104 : 108) - 1;

export class ControlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ControlError";
  }
}

/** 同一个家目录里已经有一个服务在运行。 */
export class AlreadyRunning extends ControlError {
  constructor(readonly status: ServerStatus) {
    super(`已经有一个 x-follower 在运行（PID ${status.pid}，${status.url}），家目录 ${status.home}。`);
    this.name = "AlreadyRunning";
  }
}

const notListening = (e: unknown) => ["ENOENT", "ECONNREFUSED"].includes((e as NodeJS.ErrnoException).code ?? "");

/** 问运行中的服务的状态；没有服务在运行时返回 undefined。连上了却没有正常回答就抛错。 */
export async function queryStatus(socketPath: string, timeoutMs = 5_000): Promise<ServerStatus | undefined> {
  let res;
  try {
    res = await sendOverSocket(socketPath, "GET", "/status", undefined, timeoutMs);
  } catch (e) {
    if (notListening(e)) return undefined;
    throw new ControlError(`${socketPath} 上有服务，但没有正常回答（${(e as Error).message}）。`);
  }
  const parsed = serverStatusSchema.safeParse(res.status === 200 ? JSON.parse(res.text) : undefined);
  if (!parsed.success) throw new ControlError(`${socketPath} 上的服务回答的不是 x-follower 的状态（HTTP ${res.status}）。`);
  return parsed.data;
}

function checkDirectory(dir: string) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.statSync(dir);
  if (st.uid !== process.getuid!()) throw new ControlError(`socket 所在的目录 ${dir} 不属于当前用户。`);
  if (st.mode & 0o077) {
    throw new ControlError(`socket 所在的目录 ${dir} 其他用户也能访问（权限 ${(st.mode & 0o777).toString(8)}）。给它单独一个目录，或者执行 chmod 700 ${dir}。`);
  }
}

export interface ControlServer {
  close(): Promise<void>;
}

/** 占住控制 socket 并开始回答状态。已经有服务在运行时抛 AlreadyRunning。 */
export async function listenControl(socketPath: string, getStatus: () => ServerStatus): Promise<ControlServer> {
  const bytes = Buffer.byteLength(socketPath);
  if (bytes > MAX_SOCKET_PATH) throw new ControlError(`socket 路径太长（${bytes} 字节，最多 ${MAX_SOCKET_PATH}）：${socketPath}。换一个短一点的家目录。`);
  checkDirectory(path.dirname(socketPath));
  const st = fs.lstatSync(socketPath, { throwIfNoEntry: false });
  if (st) {
    if (!st.isSocket()) throw new ControlError(`${socketPath} 已经存在，而且不是 socket，不覆盖它。`);
    const running = await queryStatus(socketPath);
    if (running) throw new AlreadyRunning(running);
    fs.rmSync(socketPath, { force: true }); // 上次退出时没清掉的，没人在听
  }

  const server: Server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/status") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(getStatus()));
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", (e: NodeJS.ErrnoException) =>
      // 检查完到监听之间被另一个同时启动的服务抢先了。
      reject(e.code === "EADDRINUSE" ? new ControlError(`另一个 x-follower 刚刚在同一个家目录里启动了（${socketPath}）。`) : e),
    );
    server.listen(socketPath, resolve);
  });
  return {
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        // Node 关闭监听时会删掉 socket 文件。
        server.close(() => resolve());
      }),
  };
}
