import fs from "node:fs";
import { queryStatus, type ServerStatus } from "./control";
import { CODE_ROOT, type Paths } from "../paths";
import { readReleaseInfo } from "./releaseInfo";
import { serviceManager } from "./service";
import { color, table } from "./ui";

// tidemarx status：服务是否在运行、版本、家目录、数据库大小。不打开数据库（服务没运行时也不建库），
// 运行中的服务经控制 socket 问（control.ts）。退出码照 LSB 的 status 约定：在运行 0，没运行 3。

export interface StatusReport {
  home: string;
  version: string | undefined;
  codeRoot: string;
  server: ServerStatus | undefined;
  /** 后台服务：装了是“launchd：tidemarx”这样的描述，没装是 undefined。 */
  service: string | undefined;
  db: { file: string; bytes: number | undefined };
}

/** 数据库连同 WAL 文件一共多大；还没建时是 undefined。 */
function databaseBytes(file: string): number | undefined {
  const main = fs.statSync(file, { throwIfNoEntry: false });
  if (!main) return undefined;
  return ["", "-wal", "-shm"].reduce((sum, suffix) => sum + (fs.statSync(file + suffix, { throwIfNoEntry: false })?.size ?? 0), 0);
}

function installedService(paths: Paths): string | undefined {
  try {
    const m = serviceManager(paths);
    return m.installed() ? `${m.kind}：${m.name}` : undefined;
  } catch {
    return undefined;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

/** 本地时间，到秒：2026-01-02 03:04:05。 */
export function formatLocalTime(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function formatStatus(r: StatusReport): string {
  const server = r.server
    ? [
        `${color.green("●")} 运行中  ${r.server.url ? color.cyan(r.server.url) : "还没开始监听"}`,
        color.dim(`PID ${r.server.pid} · 采集服务${r.server.workerReady ? "就绪" : "没有就绪"} · 启动于 ${formatLocalTime(r.server.startedAt)}`),
        ...(r.server.version !== (r.version ?? null) ? [color.yellow(`正在运行的是 ${r.server.version ?? "开发版"}，重启后才用上 ${r.version ?? "开发版"}`)] : []),
      ]
    : [`${color.dim("○")} 没有运行`, color.dim(r.version === undefined ? "开发时用 npm run dev 运行" : r.service ? "后台服务装了却没有在运行：用 tidemarx service start 启动；不是自己停掉的就看看 logs/server.log" : "tidemarx start 在前台运行，或者 tidemarx service install 装成后台服务")];
  const db = r.db.bytes === undefined ? `${r.db.file}${color.dim("（还没有建）")}` : `${r.db.file}${color.dim(`（${formatBytes(r.db.bytes)}）`)}`;
  return table([
    ["服务", server.join("\n")],
    ["版本", r.version ?? `开发版${color.dim(`（代码在 ${r.codeRoot}）`)}`],
    ["后台服务", r.service ? `已安装${color.dim(`（${r.service}）`)}` : "没有安装"],
    ["家目录", r.home],
    ["数据库", db],
  ]);
}

export async function status(paths: Paths): Promise<number> {
  const server = await queryStatus(paths.serverSocket);
  console.log(
    formatStatus({
      home: paths.home,
      version: readReleaseInfo()?.version,
      codeRoot: CODE_ROOT,
      server,
      service: installedService(paths),
      db: { file: paths.db, bytes: databaseBytes(paths.db) },
    }),
  );
  return server ? 0 : 3;
}
