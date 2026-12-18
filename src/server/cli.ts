import { isVersion } from "./commands/version";
import { homePaths, resolveHome } from "./paths";

// tidemarx 命令的入口（设计见 docs/install.md“统一的命令”）。安装后由家目录里的 bin/tidemarx 用固定的 Node 调用，
// 开发时是 npm run tidemarx -- <命令>（npm run dev 用的也是这里的 start）。
// 子命令自己分发，不用 commander 之类的库：命令只有几个，而它们的帮助文本（Usage、Options）是英文的，要汉化得覆盖内部格式。

export const HELP = `用法：tidemarx <命令>

命令：
  setup [--no-browser]
             第一次设置：设密码、装成后台服务、在浏览器里打开网页（第一次安装后会自动运行）
  start      在前台运行服务（网页和 API，带起采集服务），按 Ctrl-C 停止
  password   设置或重设网页的登录密码（已有的登录全部失效）
  status     服务是否在运行、版本、家目录、数据库大小（在运行时退出码 0，没运行时 3）
  service install | uninstall | start | stop | restart
             装成当前用户的后台服务（开机或登录后自动运行，macOS 用 launchd，Linux 用 systemd 用户服务）、卸掉、
             启动、停止（不卸掉，下次登录或开机还会自动运行）、重启
  uninstall [--purge] [--yes]
             卸掉后台服务和程序，数据、日志、配置留着（重新安装接着用）；--purge 连数据一起删掉，--yes 不再确认
  update [--version X.Y.Z]
             更新到最新的正式版（config.env 设了 UPDATE_CHANNEL=prerelease 时也包括预发布），或者指定的版本；装成后台服务的会自动重启，前台运行的要自己重启
  help       显示这段说明

家目录由环境变量 TIDEMARX_HOME 指定，没设时是 ~/.tidemarx。`;

export const COMMANDS = ["setup", "start", "password", "status", "service", "update", "uninstall"] as const;
export type Command = (typeof COMMANDS)[number];

export const SERVICE_ACTIONS = ["install", "uninstall", "start", "stop", "restart"] as const;
export type ServiceAction = (typeof SERVICE_ACTIONS)[number];
export type Parsed =
  | { command: Exclude<Command, "service" | "uninstall" | "setup">; version?: string }
  | { command: "setup"; browser: boolean }
  | { command: "uninstall"; purge: boolean; yes: boolean }
  | { command: "service"; action: ServiceAction; ifInstalled: boolean }
  | { help: true }
  | { error: string };

export function parseCommand(argv: string[]): Parsed {
  const [first, ...rest] = argv;
  if (first === undefined) return { error: "缺少命令。" };
  if (first === "help" || first === "-h" || first === "--help") return { help: true };
  if (!(COMMANDS as readonly string[]).includes(first)) return { error: `不认识的命令：${first}` };
  if (first === "update" && rest[0] === "--version") {
    if (rest.length !== 2 || !isVersion(rest[1]!)) return { error: "--version 后面要跟一个版本号，如 1.2.3 或 1.2.3-rc1" };
    return { command: "update", version: rest[1] };
  }
  if (first === "service") {
    const [action, ...flags] = rest;
    if (!(SERVICE_ACTIONS as readonly (string | undefined)[]).includes(action)) return { error: `service 后面要跟 ${SERVICE_ACTIONS.join("、")}` };
    // --if-installed 给安装脚本用：更新完如果装成了后台服务就重启它，没装就什么也不做。
    if (action === "restart" && flags.length === 1 && flags[0] === "--if-installed") return { command: "service", action: "restart", ifInstalled: true };
    if (flags.length > 0) return { error: `service ${action} 不接受参数：${flags.join(" ")}` };
    return { command: "service", action: action as ServiceAction, ifInstalled: false };
  }
  if (first === "setup") {
    const unknown = rest.filter((a) => a !== "--no-browser");
    if (unknown.length > 0) return { error: `setup 不接受参数：${unknown.join(" ")}` };
    return { command: "setup", browser: !rest.includes("--no-browser") };
  }
  if (first === "uninstall") {
    const unknown = rest.filter((a) => a !== "--purge" && a !== "--yes");
    if (unknown.length > 0) return { error: `uninstall 不接受参数：${unknown.join(" ")}` };
    return { command: "uninstall", purge: rest.includes("--purge"), yes: rest.includes("--yes") };
  }
  if (rest.length > 0) return { error: `${first} 不接受参数：${rest.join(" ")}` };
  return { command: first as Exclude<Command, "service" | "uninstall" | "setup"> };
}

async function run(parsed: Exclude<Parsed, { help: true } | { error: string }>): Promise<number> {
  const paths = homePaths(resolveHome());
  // 各命令按需加载：status、password 不必加载服务端的全部代码。
  switch (parsed.command) {
    case "setup":
      return (await import("./commands/setup")).setup(paths, { browser: parsed.browser });
    case "start":
      return (await import("./commands/start")).start(paths);
    case "password":
      return (await import("./commands/password")).password(paths);
    case "status":
      return (await import("./commands/status")).status(paths);
    case "service":
      return (await import("./commands/service")).service(paths, parsed.action, { ifInstalled: parsed.ifInstalled });
    case "update":
      return (await import("./commands/update")).update(paths, parsed.version);
    case "uninstall":
      return (await import("./commands/uninstall")).uninstall(paths, { purge: parsed.purge, yes: parsed.yes });
  }
}

async function main(): Promise<number> {
  const parsed = parseCommand(process.argv.slice(2));
  if ("help" in parsed) {
    console.log(HELP);
    return 0;
  }
  // ui（picocolors）按需加载：cli.js 本身不依赖 npm 包，发布构建时在没装依赖的发布物里跑 help 自检。
  const fail = async (message: string) => (await import("./commands/ui")).fail(message);
  if ("error" in parsed) {
    await fail(parsed.error);
    console.error(`\n${HELP}`);
    return 2;
  }
  try {
    return await run(parsed);
  } catch (e) {
    await fail(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main();
