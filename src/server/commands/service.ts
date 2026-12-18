import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { queryStatus, type ServerStatus } from "./control";
import { type Paths, resolveHome } from "../paths";
import type { ServiceAction } from "../cli";
import { readReleaseInfo, refuseInDevelopment } from "./releaseInfo";
import { cmd, color, fail, hint, ok, warn as uiWarn } from "./ui";

// tidemarx service install|uninstall|start|stop|restart：把服务装成当前用户的后台服务（设计见 docs/install.md“统一的命令”）。
// 都以当前用户身份运行，不需要 root。
// - macOS：~/Library/LaunchAgents 下的 LaunchAgent，launchctl bootstrap 到 gui/<uid>。只在该用户登录后运行。
// - Linux：systemd 用户服务（~/.config/systemd/user），enable --now；开了 linger 才会不登录也开机运行。
// 服务运行家目录里的 bin/tidemarx start，输出写到 logs/server.log。停止时只给 Node 发 SIGTERM，由 Node 收拾 worker。
// 生成配置文件是纯函数（render*），执行命令经过可替换的 run，测试里换成记录命令的假实现。

export type Run = (cmd: string, args: string[]) => { status: number; stdout: string; stderr: string };

const realRun: Run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? (r.error ? String(r.error) : "") };
};

/** 服务名：默认家目录是 tidemarx；别的家目录加上路径的短哈希，几份安装（比如试装）互不冲突。 */
export function serviceName(home: string, defaultHome = resolveHome({})): string {
  if (home === defaultHome) return "tidemarx";
  return `tidemarx-${createHash("sha256").update(home).digest("hex").slice(0, 8)}`;
}

/**
 * 后台服务启动 tidemarx 时设的环境变量。有它说明退出后会被 launchd / systemd 拉起来：网页上的更新装好以后，
 * 服务以非零退出码退出，被拉起时就用上了新版本（src/server/updates.ts）。前台运行的没有它。
 */
export const SERVICE_ENV = "TIDEMARX_SERVICE";
export const startedByService = (env: NodeJS.ProcessEnv = process.env) => env[SERVICE_ENV] === "1";

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function renderLaunchdPlist(o: { label: string; launcher: string; log: string }): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- tidemarx 的后台服务，由 tidemarx service install 生成，卸掉用 tidemarx service uninstall。 -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(o.label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(o.launcher)}</string>
    <string>start</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>${SERVICE_ENV}</key>
    <string>1</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <!-- 非正常退出才重启；tidemarx 收到 SIGTERM 正常退出时是 0。 -->
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ExitTimeOut</key>
  <integer>15</integer>
  <key>StandardOutPath</key>
  <string>${xml(o.log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(o.log)}</string>
</dict>
</plist>
`;
}

/** systemd 的配置里路径不好转义（% 是占位符，append: 后面不能有空白），遇到这些字符直接拒绝。 */
function systemdPath(p: string): string {
  if (/[\s"'\\%]/.test(p)) throw new Error(`家目录的路径里有空白、引号、反斜杠或 %，systemd 的配置写不了：${p}`);
  return p;
}

export function renderSystemdUnit(o: { name: string; launcher: string; log: string }): string {
  return `# tidemarx 的后台服务，由 tidemarx service install 生成，卸掉用 tidemarx service uninstall。
[Unit]
Description=tidemarx (${o.name})
After=network-online.target

[Service]
ExecStart=${systemdPath(o.launcher)} start
Environment=${SERVICE_ENV}=1
Restart=on-failure
RestartSec=5
# 停止时只给主进程（Node）发 SIGTERM，由它停掉 worker；超时后再结束剩下的进程。
KillMode=mixed
TimeoutStopSec=15
StandardOutput=append:${systemdPath(o.log)}
StandardError=append:${systemdPath(o.log)}

[Install]
WantedBy=default.target
`;
}

export interface ServiceManager {
  kind: "launchd" | "systemd";
  name: string;
  file: string;
  installed(): boolean;
  install(): void;
  uninstall(): void;
  /** 停止，但不卸掉：配置还在，下次登录（launchd）或开机（systemd）还会自动运行。 */
  stop(): void;
  restart(): void;
}

export class ServiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServiceError";
  }
}

function must(r: ReturnType<Run>, what: string, hint = "") {
  if (r.status !== 0) throw new ServiceError(`${what}失败：${(r.stderr || r.stdout).trim()}${hint ? `\n${hint}` : ""}`);
}

export interface ServiceOptions {
  platform?: NodeJS.Platform;
  userHome?: string;
  uid?: number;
  user?: string;
  env?: NodeJS.ProcessEnv;
  run?: Run;
  defaultHome?: string;
  /** 不影响结果的提醒（Linux 上没能打开 linger）。默认打到终端；setup 收集起来放在等待动画之后显示。 */
  warn?: (message: string) => void;
}

export function serviceManager(paths: Paths, o: ServiceOptions = {}): ServiceManager {
  const platform = o.platform ?? process.platform;
  const userHome = o.userHome ?? os.homedir();
  const uid = o.uid ?? process.getuid!();
  const run = o.run ?? realRun;
  const name = serviceName(paths.home, o.defaultHome);
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.mkdirSync(paths.logs, { recursive: true });
    fs.writeFileSync(file, text, { mode: 0o644 });
  };

  if (platform === "darwin") {
    const file = path.join(userHome, "Library", "LaunchAgents", `${name}.plist`);
    const domain = `gui/${uid}`;
    const loaded = () => run("launchctl", ["print", `${domain}/${name}`]).status === 0;
    const bootout = () => {
      if (!loaded()) return;
      must(run("launchctl", ["bootout", `${domain}/${name}`]), "停止服务（launchctl bootout）");
      // bootout 返回时服务还会在 launchd 里留一小会儿（实测几百毫秒，macOS 26）。这时 bootstrap 会失败，
      // 而且看上去“已加载”的是正在卸掉的旧实例，等它卸完就什么都不剩了。所以等它真的不见了再往下走。
      for (let waited = 0; loaded(); waited += 200) {
        if (waited >= 20_000) throw new ServiceError(`服务 ${name} 停止后 20 秒还没从 launchd 里卸掉。`);
        sleepSync(200);
      }
    };
    const bootstrap = () => {
      must(
        run("launchctl", ["bootstrap", domain, file]),
        "加载服务（launchctl bootstrap）",
        "LaunchAgent 要在这个用户登录了图形界面时才能加载（只用 SSH 登录时不行）。",
      );
    };
    return {
      kind: "launchd",
      name,
      file,
      installed: () => fs.existsSync(file),
      install() {
        bootout();
        write(file, renderLaunchdPlist({ label: name, launcher: paths.launcher, log: paths.serviceLog }));
        bootstrap();
      },
      uninstall() {
        bootout();
        fs.rmSync(file, { force: true });
      },
      // 只从 launchd 里卸掉，plist 留着：下次登录时照常加载（RunAtLoad）。
      stop: bootout,
      // 重启时也按这个版本重新写配置：更新以后服务的配置跟着新版本（比如加了环境变量）。
      restart() {
        bootout();
        write(file, renderLaunchdPlist({ label: name, launcher: paths.launcher, log: paths.serviceLog }));
        bootstrap();
      },
    };
  }

  if (platform === "linux") {
    const env = o.env ?? process.env;
    const configHome = env.XDG_CONFIG_HOME || path.join(userHome, ".config");
    const file = path.join(configHome, "systemd", "user", `${name}.service`);
    const user = o.user ?? os.userInfo().username;
    const systemctl = (...args: string[]) => run("systemctl", ["--user", ...args]);
    return {
      kind: "systemd",
      name,
      file,
      installed: () => fs.existsSync(file),
      install() {
        write(file, renderSystemdUnit({ name, launcher: paths.launcher, log: paths.serviceLog }));
        must(systemctl("daemon-reload"), "重新载入 systemd 用户服务（systemctl --user daemon-reload）", "需要这个用户的 systemd 实例在运行（用这个用户登录，而不是 sudo/su 切换过来）。");
        must(systemctl("enable", `${name}.service`), "设为开机启动（systemctl --user enable）");
        must(systemctl("restart", `${name}.service`), "启动服务（systemctl --user restart）");
        // 不登录也运行要开 linger；给自己的用户开一般不需要 root，不行就提示。
        if (run("loginctl", ["show-user", user, "--property=Linger", "--value"]).stdout.trim() !== "yes") {
          const r = run("loginctl", ["enable-linger", user]);
          if (r.status !== 0) {
            (o.warn ?? uiWarn)(`没能打开 linger（${(r.stderr || r.stdout).trim()}）：现在只在 ${user} 登录时运行。要开机就运行，执行 sudo loginctl enable-linger ${user}。`);
          }
        }
      },
      uninstall() {
        if (fs.existsSync(file)) systemctl("disable", "--now", `${name}.service`);
        fs.rmSync(file, { force: true });
        systemctl("daemon-reload");
      },
      // 只 stop 不 disable：下次开机（或登录）照常启动。
      stop() {
        must(systemctl("stop", `${name}.service`), "停止服务（systemctl --user stop）");
      },
      restart() {
        write(file, renderSystemdUnit({ name, launcher: paths.launcher, log: paths.serviceLog }));
        must(systemctl("daemon-reload"), "重新载入 systemd 用户服务（systemctl --user daemon-reload）");
        must(systemctl("restart", `${name}.service`), "重启服务（systemctl --user restart）");
      },
    };
  }

  throw new ServiceError(`不支持的系统：${platform}`);
}


/** 等服务起来（控制 socket 能回答）。 */
async function waitUntilRunning(paths: Paths, timeoutMs = 20_000): Promise<ServerStatus | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const s = await queryStatus(paths.serverSocket).catch(() => undefined);
    if (s?.url) return s;
    await new Promise((r) => setTimeout(r, 300));
  }
  return undefined;
}

/** 等服务停下（控制 socket 不再回答）；20 秒后还在运行就返回它的状态。 */
async function waitUntilStopped(paths: Paths, timeoutMs = 20_000): Promise<ServerStatus | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const s = await queryStatus(paths.serverSocket).catch(() => undefined);
    if (!s || Date.now() >= deadline) return s;
    await new Promise((r) => setTimeout(r, 300));
  }
}

/**
 * 装上（或重启）后台服务，等它起来。service install/restart 和 setup 共用。
 * 失败抛 ServiceError（消息可以直接给用户看）。
 */
export async function installService(paths: Paths, m: ServiceManager, action: "install" | "restart"): Promise<ServerStatus> {
  if (action === "restart") {
    m.restart();
  } else {
    if (!fs.existsSync(paths.launcher)) throw new ServiceError(`没有 ${paths.launcher}：后台服务要用安装脚本装好的命令。`);
    // 前台已经有一个在跑（不是这个后台服务）时不装：同一个家目录只能运行一个，装上的服务会一直启动失败。
    if (!m.installed() && (await queryStatus(paths.serverSocket).catch(() => undefined))) {
      throw new ServiceError("这个家目录的服务正在前台运行。先停掉它（Ctrl-C），再装成后台服务。");
    }
    m.install();
  }
  const s = await waitUntilRunning(paths);
  if (!s) throw new ServiceError(`后台服务 ${m.name} 没有在 20 秒内起来，看看日志：${paths.serviceLog}`);
  return s;
}

export const LAUNCHD_LOGIN_HINT = "LaunchAgent 只在你登录后运行；常开的 Mac 要打开自动登录。";

export async function service(paths: Paths, action: ServiceAction, options: { ifInstalled?: boolean } = {}, o: ServiceOptions = {}): Promise<number> {
  if (!readReleaseInfo()) return refuseInDevelopment(`service ${action}`);
  try {
    const m = serviceManager(paths, o);
    if (action === "uninstall") {
      if (!m.installed()) {
        hint("没有装成后台服务。");
        return 0;
      }
      m.uninstall();
      ok(`已卸掉后台服务 ${m.name}（${m.kind}）。数据还在 ${paths.home}。`);
      return 0;
    }
    if (action === "stop") {
      if (!m.installed()) {
        const running = await queryStatus(paths.serverSocket).catch(() => undefined);
        if (running) {
          fail(`没有装成后台服务；正在运行的（PID ${running.pid}）是前台运行的，在运行它的终端里按 Ctrl-C 停止。`);
          return 1;
        }
        hint("没有装成后台服务。");
        return 0;
      }
      m.stop();
      const still = await waitUntilStopped(paths);
      if (still) {
        fail(`后台服务 ${m.name} 已停止，但这个家目录还有一个 tidemarx 在运行（PID ${still.pid}），可能是前台运行的，在运行它的终端里按 Ctrl-C 停止。`);
        return 1;
      }
      ok(`已停止后台服务 ${m.name}（${m.kind}）。`);
      hint(`服务还装着，下次登录或开机会自动运行。再启动用 ${cmd("tidemarx service start")}，不想让它再运行用 ${cmd("tidemarx service uninstall")}。`);
      return 0;
    }
    if ((action === "restart" || action === "start") && !m.installed()) {
      if (options.ifInstalled) return 0;
      fail(`没有装成后台服务，先执行 ${cmd("tidemarx service install")}。`);
      return 1;
    }
    if (action === "start") {
      const running = await queryStatus(paths.serverSocket).catch(() => undefined);
      if (running) {
        ok(`已经在运行（PID ${running.pid}）：${color.cyan(running.url || "还没开始监听")}`);
        return 0;
      }
    }
    // start 和 restart 走同一条路：按这个版本重新写配置再加载（launchd）/ restart（systemd），没在运行时就是启动。
    const s = await installService(paths, m, action === "start" ? "restart" : action);
    ok(`后台服务 ${m.name}（${m.kind}）在运行：${color.cyan(s.url)}`);
    hint(`日志在 ${paths.serviceLog}`);
    if (m.kind === "launchd") hint(`提示：${LAUNCHD_LOGIN_HINT}`);
    return 0;
  } catch (e) {
    if (!(e instanceof ServiceError)) throw e;
    fail(e.message);
    return 1;
  }
}
