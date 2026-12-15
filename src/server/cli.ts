import { homePaths, resolveHome } from "./paths";

// x-follower 命令的入口（设计见 docs/install.md“统一的命令”）。安装后由家目录里的 bin/x-follower 用固定的 Node 调用，
// 开发时是 npm run x-follower -- <命令>（npm run dev 用的也是这里的 start）。
// 子命令自己分发，不用 commander 之类的库：命令只有几个，而它们的帮助文本（Usage、Options）是英文的，要汉化得覆盖内部格式。

export const HELP = `用法：x-follower <命令>

命令：
  start      在前台运行服务（网页和 API，带起采集服务），按 Ctrl-C 停止
  password   设置或重设网页的登录密码（已有的登录全部失效）
  status     服务是否在运行、版本、家目录、数据库大小（在运行时退出码 0，没运行时 3）
  help       显示这段说明

家目录由环境变量 X_FOLLOWER_HOME 指定，没设时是 ~/.x-follower。`;

export const COMMANDS = ["start", "password", "status"] as const;
export type Command = (typeof COMMANDS)[number];

export type Parsed = { command: Command } | { help: true } | { error: string };

export function parseCommand(argv: string[]): Parsed {
  const [first, ...rest] = argv;
  if (first === undefined) return { error: "缺少命令。" };
  if (first === "help" || first === "-h" || first === "--help") return { help: true };
  if (!(COMMANDS as readonly string[]).includes(first)) return { error: `不认识的命令：${first}` };
  if (rest.length > 0) return { error: `${first} 不接受参数：${rest.join(" ")}` };
  return { command: first as Command };
}

async function run(command: Command): Promise<number> {
  const paths = homePaths(resolveHome());
  // 各命令按需加载：status、password 不必加载服务端的全部代码。
  switch (command) {
    case "start":
      return (await import("./start")).start(paths);
    case "password":
      return (await import("./password")).password(paths);
    case "status":
      return (await import("./status")).status(paths);
  }
}

async function main(): Promise<number> {
  const parsed = parseCommand(process.argv.slice(2));
  if ("help" in parsed) {
    console.log(HELP);
    return 0;
  }
  if ("error" in parsed) {
    console.error(`${parsed.error}\n\n${HELP}`);
    return 2;
  }
  try {
    return await run(parsed.command);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main();
