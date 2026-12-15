// npm 脚本开头核对开发环境（package.json 里的 pre 脚本调用）：Node 和 uv 必须是 runtime.env 里固定的版本，
// 也就是 scripts/dev-setup.sh 装在 .dev/tools 里的那份。不对就退出，不带着别的版本继续跑：
// 原生模块按固定的 Node 安装，换个版本轻则加载失败，重则行为不同。设计见 docs/install.md“开发环境”。
// 只用 Node 自带的模块，任何版本的 Node 都能跑这个检查。
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const manifest = new Map(
  readFileSync(new URL("../runtime.env", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => /^[A-Za-z]/.test(line))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).trim()]),
);

const problems = [];
const node = manifest.get("NODE_VERSION");
if (process.versions.node !== node) problems.push(`Node 是 ${process.versions.node}，应为 ${node}（${process.execPath}）`);

const uv = manifest.get("UV_VERSION");
const uvOut = spawnSync("uv", ["--version"], { encoding: "utf8" });
const uvVersion = uvOut.status === 0 ? /^uv (\S+)/.exec(uvOut.stdout)?.[1] : undefined;
if (uvVersion !== uv) problems.push(uvVersion ? `uv 是 ${uvVersion}，应为 ${uv}` : `找不到 uv，应为 ${uv}`);

// 没 source dev-env.sh 时 X_FOLLOWER_HOME 是空的，服务会用 ~/.x-follower（装好的那份），开发时不能碰它。
if (!process.env.X_FOLLOWER_HOME) problems.push("没有设 X_FOLLOWER_HOME（开发时是仓库里的 .dev/home）");

if (problems.length > 0) {
  console.error(["开发环境没准备好：", ...problems.map((p) => `  - ${p}`)].join("\n"));
  console.error("先在当前 shell 里执行 source scripts/dev-env.sh；还不行就运行 scripts/dev-setup.sh。");
  process.exit(1);
}
