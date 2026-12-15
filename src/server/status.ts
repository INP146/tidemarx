import fs from "node:fs";
import { queryStatus, type ServerStatus } from "./control";
import { CODE_ROOT, type Paths, RELEASE_FILE } from "./paths";

// x-follower status：服务是否在运行、版本、家目录、数据库大小。不打开数据库（服务没运行时也不建库），
// 运行中的服务经控制 socket 问（control.ts）。退出码照 LSB 的 status 约定：在运行 0，没运行 3。

export interface StatusReport {
  home: string;
  version: string | undefined;
  codeRoot: string;
  server: ServerStatus | undefined;
  db: { file: string; bytes: number | undefined };
}

/** 发布物里的版本号（构建时写进 release.json，来自 package.json 的 version）；开发时没有这个文件，是 undefined。 */
export function codeVersion(file = RELEASE_FILE): string | undefined {
  if (!fs.existsSync(file)) return undefined;
  const info = JSON.parse(fs.readFileSync(file, "utf8")) as { version?: unknown };
  return typeof info.version === "string" ? info.version : undefined;
}

/** 数据库连同 WAL 文件一共多大；还没建时是 undefined。 */
function databaseBytes(file: string): number | undefined {
  const main = fs.statSync(file, { throwIfNoEntry: false });
  if (!main) return undefined;
  return ["", "-wal", "-shm"].reduce((sum, suffix) => sum + (fs.statSync(file + suffix, { throwIfNoEntry: false })?.size ?? 0), 0);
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
    ? `运行中（PID ${r.server.pid}${r.server.url ? `，${r.server.url}` : "，还没开始监听"}，采集服务${r.server.workerReady ? "就绪" : "没有就绪"}，启动于 ${formatLocalTime(r.server.startedAt)}）`
    : "没有运行";
  const db = r.db.bytes === undefined ? `${r.db.file}（还没有建）` : `${r.db.file}（${formatBytes(r.db.bytes)}）`;
  return [
    `服务    ${server}`,
    `版本    ${r.version ?? `开发版（代码在 ${r.codeRoot}）`}`,
    `家目录  ${r.home}`,
    `数据库  ${db}`,
  ].join("\n");
}

export async function status(paths: Paths): Promise<number> {
  const server = await queryStatus(paths.serverSocket);
  console.log(
    formatStatus({
      home: paths.home,
      version: codeVersion(),
      codeRoot: CODE_ROOT,
      server,
      db: { file: paths.db, bytes: databaseBytes(paths.db) },
    }),
  );
  return server ? 0 : 3;
}
