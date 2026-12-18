import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as p from "@clack/prompts";
import { MIN_PASSWORD_LENGTH } from "../auth";
import type { Paths } from "../paths";
import { queryStatus, type ServerStatus } from "./control";
import { passwordIsSet, setPassword } from "./password";
import { readReleaseInfo } from "./releaseInfo";
import { installService, LAUNCHD_LOGIN_HINT, ServiceError, serviceManager } from "./service";
import { color, displayWidth, fail, padEnd } from "./ui";

// tidemarx setup：第一次装完的引导（设计见 docs/install.md“第一次设置”）。安装脚本在终端里第一次安装完成时自动运行它，
// 之后也可以单独再跑。依次：设置登录密码 → 装成后台服务并等它起来 → 在浏览器里打开登录页 → 说明接下来怎么用。
// 每一步都是已有命令（password、service install）的同一段代码，这里只负责问和串起来。只在终端里运行。

export interface SetupOptions {
  /** false 时不自动打开浏览器，只给出网址（--no-browser）。 */
  browser: boolean;
}

/**
 * 能不能在这台机器上打开浏览器：返回要执行的命令，不能时 undefined。
 * 经 SSH 登录的（常开的机器常是这样）、没有图形界面的 Linux 都不开，只给网址。
 */
export function browserOpener(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, has: (cmd: string) => boolean): string | undefined {
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return undefined;
  if (platform === "darwin") return "open";
  if (platform === "linux" && (env.DISPLAY || env.WAYLAND_DISPLAY) && has("xdg-open")) return "xdg-open";
  return undefined;
}

/** PATH 里有没有这个命令。 */
function onPath(cmd: string, env = process.env): boolean {
  return (env.PATH ?? "").split(":").some((dir) => {
    try {
      fs.accessSync(path.join(dir, cmd), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

/** 在这台机器上打开的网址：监听所有网卡（0.0.0.0、::）时换成 127.0.0.1，免得浏览器打不开、登录 cookie 也存不住。 */
export function localUrl(url: string): string {
  const u = new URL(url);
  if (u.hostname === "0.0.0.0" || u.hostname === "[::]") u.hostname = "127.0.0.1";
  return u.origin;
}

function openBrowser(command: string, url: string) {
  const child = spawn(command, [url], { detached: true, stdio: "ignore" });
  child.on("error", () => {}); // 打不开就算了，网址已经写在屏幕上
  child.unref();
}

class Cancelled extends Error {}

/** clack 的提示在按 Ctrl-C / Esc 时返回取消标记，统一变成异常。 */
function answered<T>(value: T | symbol): Exclude<T, symbol> {
  if (p.isCancel(value)) throw new Cancelled();
  return value as Exclude<T, symbol>;
}

async function askPassword(had: boolean): Promise<string> {
  const pw = answered(
    await p.password({
      message: had ? "新的登录密码" : "设置网页的登录密码",
      mask: "•",
      validate: (v) => ((v ?? "").length < MIN_PASSWORD_LENGTH ? `至少 ${MIN_PASSWORD_LENGTH} 个字符` : undefined),
    }),
  );
  answered(
    await p.password({
      message: "再输一次",
      mask: "•",
      clearOnError: true,
      validate: (v) => (v !== pw ? "两次输入的不一样" : undefined),
    }),
  );
  return pw;
}

/** 第 1 步：密码。返回是否有可用的密码（没有时后面的总结里提醒）。 */
async function passwordStep(paths: Paths): Promise<boolean> {
  let had: boolean;
  try {
    had = passwordIsSet(paths);
  } catch (e) {
    // 比如数据是旧版本的，要由新版本的服务先升级（db.ts 的 UpgradeRequired）。
    p.log.warn(`现在读不了数据库，先跳过设置密码：${e instanceof Error ? e.message : String(e)}\n服务起来以后执行 ${color.cyan("tidemarx password")}。`);
    return false;
  }
  if (had && !answered(await p.confirm({ message: "已经设过登录密码，要重设吗？", initialValue: false, active: "重设", inactive: "沿用" }))) {
    p.log.info("沿用已有的密码。");
    return true;
  }
  const pw = await askPassword(had);
  await setPassword(paths, pw);
  p.log.success(had ? "已重设密码，已有的登录全部失效。" : "已设置密码。");
  return true;
}

/** 第 2 步：后台服务。返回运行中的服务（没有运行就是 undefined）和是否出了错。 */
async function serviceStep(paths: Paths): Promise<{ server?: ServerStatus; failed: boolean; launchd: boolean }> {
  const running = await queryStatus(paths.serverSocket).catch(() => undefined);
  if (!readReleaseInfo()) {
    p.log.info(`开发环境不装后台服务，用 ${color.cyan("npm run dev")} 运行。`);
    return { server: running, failed: false, launchd: false };
  }
  const warnings: string[] = [];
  const m = serviceManager(paths, { warn: (w) => warnings.push(w) });
  const launchd = m.kind === "launchd";
  if (running) {
    p.log.success(m.installed() ? `后台服务已经在运行（${m.kind}：${m.name}）。` : `服务正在前台运行（PID ${running.pid}），没有改动。`);
    return { server: running, failed: false, launchd: launchd && m.installed() };
  }

  let action: "install" | "restart" = "install";
  if (m.installed()) {
    action = "restart";
  } else {
    const yes = answered(
      await p.confirm({
        message: `装成后台服务吗？${launchd ? "登录后" : "开机后"}自动运行，不用一直开着终端。`,
        initialValue: true,
        active: "装",
        inactive: "先不装",
      }),
    );
    if (!yes) {
      p.log.info(`之后用 ${color.cyan("tidemarx start")} 在前台运行，或者 ${color.cyan("tidemarx service install")} 装成后台服务。`);
      return { failed: false, launchd: false };
    }
  }

  const s = p.spinner();
  s.start(action === "install" ? "安装并启动后台服务" : "启动后台服务");
  try {
    const server = await installService(paths, m, action);
    s.stop(`后台服务在运行（${m.kind}：${m.name}）`);
    for (const w of warnings) p.log.warn(w);
    return { server, failed: false, launchd };
  } catch (e) {
    if (!(e instanceof ServiceError)) throw e;
    s.error("后台服务没有起来");
    p.log.error(e.message);
    return { failed: true, launchd };
  }
}

export async function setup(paths: Paths, options: SetupOptions): Promise<number> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    fail("setup 要在终端里运行。不在终端里时分别执行 tidemarx password 和 tidemarx service install。");
    return 1;
  }
  p.updateSettings({ messages: { cancel: "已取消", error: "出错了" } });
  const version = readReleaseInfo()?.version;
  p.intro(color.inverse(` tidemarx ${version ?? "开发版"} `) + color.dim("  第一次设置"));

  try {
    const hasPassword = await passwordStep(paths);
    const { server, failed, launchd } = await serviceStep(paths);

    const url = server?.url ? localUrl(server.url) : undefined;
    if (url) {
      const opener = options.browser ? browserOpener(process.env, process.platform, (c) => onPath(c)) : undefined;
      if (opener) {
        openBrowser(opener, url);
        p.log.success(`已在浏览器里打开 ${color.cyan(url)}`);
      } else {
        p.log.info(`在浏览器里打开 ${color.cyan(url)}${options.browser ? color.dim("（这台机器上打不开浏览器，比如经 SSH 登录）") : ""}`);
      }
    }

    const rows: [string, string][] = [
      ...(url ? [["网页", color.cyan(url)] as [string, string]] : []),
      ["家目录", paths.home],
      ...(server ? [["日志", paths.serviceLog] as [string, string]] : []),
      ["看状态", color.cyan("tidemarx status")],
      ["重设密码", color.cyan("tidemarx password")],
      ["更新", color.cyan("tidemarx update")],
      ["所有命令", color.cyan("tidemarx help")],
    ];
    const width = Math.max(...rows.map(([l]) => displayWidth(l))) + 2;
    const lines = rows.map(([l, v]) => `${color.dim(padEnd(l, width))}${v}`);
    lines.push("", color.dim("从手机等别的设备访问，用 Cloudflare Tunnel 或负责 HTTPS 的反向代理"), color.dim(`指向${url ? ` ${url}` : "服务的端口"}（远程访问必须经 HTTPS）。`));
    if (launchd && server) lines.push(color.dim(LAUNCHD_LOGIN_HINT));
    p.note(lines.join("\n"), "接下来");

    if (failed) {
      p.outro(color.yellow("后台服务没有起来，看看上面的日志位置，修好后执行 tidemarx service install。"));
      return 1;
    }
    p.outro(hasPassword ? "设置完成。" : color.yellow("还没有设置密码，网页上登录不了：执行 tidemarx password。"));
    return 0;
  } catch (e) {
    if (!(e instanceof Cancelled)) throw e;
    p.cancel("已取消。之后可以再执行 tidemarx setup。");
    return 1;
  }
}
