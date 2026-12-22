import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { peekConfig } from "./config";
import { queryStatus, type ServerStatus } from "./control";
import type { Paths } from "../paths";
import { readReleaseInfo, refuseInDevelopment } from "./releaseInfo";
import { type ServiceManager, serviceManager } from "./service";

// tidemarx uninstall [--purge] [--yes]（设计见 docs/install.md“统一的命令”）：
// - 默认：卸掉后台服务，删掉代码和运行时（versions、current、bin、tools、cache、run）和 ~/.local/bin 里指向这里的链接。
//   数据（data/）、日志（logs/）、配置（config.env）留着，重新安装会接着用。能用重装恢复，所以不再确认。
// - --purge：连家目录整个删掉，包括采集账号的 cookie，恢复不了。终端里要输入确认；不是终端时必须加 --yes。
// 删之前确认这确实是 tidemarx 的家目录，免得 TIDEMARX_HOME 指错时删掉别的东西。

/** 卸载时删掉的东西（相对家目录）；其余的（data、logs、config.env）是用户的，默认留着。 */
export const CODE_ENTRIES = ["current", "versions", "bin", "tools", "cache", "run"];

export interface UninstallOptions {
  purge: boolean;
  yes: boolean;
}

export interface UninstallDeps {
  /** 是不是发布物（不是开发环境）；默认看有没有 release.json。 */
  isRelease?: boolean;
  userHome?: string;
  isTTY?: boolean;
  ask?: (question: string) => Promise<string>;
  running?: () => Promise<ServerStatus | undefined>;
  service?: () => ServiceManager;
  log?: (message: string) => void;
}

const askLine = (question: string) =>
  new Promise<string>((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });

function readLink(file: string): string | undefined {
  try {
    return fs.readlinkSync(file);
  } catch {
    return undefined;
  }
}

/** 放在家目录外面的图片和视频；配置写错了也不妨碍卸载。 */
function externalMedia(paths: Paths): string | undefined {
  try {
    const dir = peekConfig(paths.config).mediaDir;
    return dir && path.relative(paths.home, dir).startsWith("..") ? dir : undefined;
  } catch {
    return undefined;
  }
}

/** 看起来是 tidemarx 的家目录：有安装脚本建的 versions/ 或命令，并且不是用户主目录、根目录。 */
export function looksLikeHome(home: string, userHome: string): boolean {
  const resolved = path.resolve(home);
  if (resolved === path.parse(resolved).root || resolved === path.resolve(userHome)) return false;
  return fs.existsSync(path.join(resolved, "versions")) || fs.existsSync(path.join(resolved, "bin", "tidemarx"));
}

export async function uninstall(paths: Paths, options: UninstallOptions, deps: UninstallDeps = {}): Promise<number> {
  if (!(deps.isRelease ?? readReleaseInfo() !== undefined)) return refuseInDevelopment("uninstall");
  const userHome = deps.userHome ?? os.homedir();
  const log = deps.log ?? ((m: string) => console.log(m));
  const isTTY = deps.isTTY ?? Boolean(process.stdin.isTTY);
  const ask = deps.ask ?? askLine;

  if (!looksLikeHome(paths.home, userHome)) {
    console.error(`${paths.home} 看起来不是 tidemarx 的家目录（没有 versions/ 和 bin/tidemarx），什么也没删。`);
    return 1;
  }
  if (options.purge && !options.yes) {
    if (!isTTY) {
      console.error("--purge 会删掉全部数据（包括采集账号的 cookie），不在终端里运行时要加 --yes 确认。");
      return 1;
    }
    const answer = await ask(`要删掉 ${paths.home} 整个目录，包括数据库和采集账号的 cookie，恢复不了。确认请输入 purge：`);
    if (answer.trim() !== "purge") {
      log("没有删除任何东西。");
      return 1;
    }
  }

  const m = (deps.service ?? (() => serviceManager(paths)))();
  const serviceInstalled = m.installed();
  // 前台运行的（不是后台服务）先让用户停掉：删掉它正在用的代码，页面和 worker 会坏掉。
  const running = await (deps.running ?? (() => queryStatus(paths.serverSocket).catch(() => undefined)))();
  if (running && !serviceInstalled) {
    console.error(`这个家目录的服务正在前台运行（PID ${running.pid}），先停掉它再卸载。`);
    return 1;
  }
  if (serviceInstalled) {
    m.uninstall();
    log(`已卸掉后台服务 ${m.name}（${m.kind}）。`);
  }

  const link = path.join(userHome, ".local", "bin", "tidemarx");
  if (readLink(link) === paths.launcher) fs.rmSync(link, { force: true }); // 不是指向这里的（别的安装、用户自己的）不动

  const mediaDir = externalMedia(paths);
  if (mediaDir) log(`图片和视频在 ${mediaDir}（config.env 的 MEDIA_DIR），不会动它。`);
  if (options.purge) {
    fs.rmSync(paths.home, { recursive: true, force: true });
    log(`已卸载 tidemarx，并删掉了 ${paths.home}。`);
    return 0;
  }
  for (const entry of CODE_ENTRIES) fs.rmSync(path.join(paths.home, entry), { recursive: true, force: true });
  log(`已卸载 tidemarx。数据、日志和配置还在 ${paths.home}（data/、logs/、config.env），重新安装会接着用。`);
  log(`要彻底删掉，执行 rm -rf ${paths.home}。`);
  return 0;
}
