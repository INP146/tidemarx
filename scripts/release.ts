// 发布脚本（流程见 docs/release.md）。从不提交、打 tag 或推送。
//
//   npm run release -- build [--allow-dirty]
//
// 现在只有 build；prepare、check、post-release 和版本机制一起做（见 docs/TODO.md）。
//
// build：构建与平台无关的发布物 dist/release/x-follower-<版本>.tar.gz、安装脚本 install.sh 和 SHA256SUMS
// （内容见 docs/install.md“发布物”）。install.sh 由 scripts/install.sh 填上版本和仓库得到。
// 同一个提交构建两次结果逐字节相同：文件来自 git 跟踪的文件和构建输出，条目从内存写入（不受磁盘上的权限、
// 时间影响），按路径排序，权限统一，mtime 用提交时间，不写属主（node-tar 的“Reproducible archives”做法）。
// gzip 的字节还取决于 zlib，构建用的 Node 版本固定在 runtime.env，所以同一份 Node 构建出的结果相同。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSync, extractSync, WriteEntry } from "tar";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT_DIR = path.join(ROOT, "dist", "release");

/** 发布物里来自源码的部分（git 跟踪的文件）。运行时要用的才放：安装时 npm ci、uv sync，启动服务和 worker。 */
export const SOURCE_PATHS = [
  "package.json",
  "package-lock.json",
  "schema.sql",
  "runtime.env",
  "scripts/runtime.sh",
  "collector/.python-version",
  "collector/pyproject.toml",
  "collector/uv.lock",
  "collector/src",
];

/** 构建输出（npm run build）。 */
export const BUILD_DIRS = ["dist/web", "dist/server"];

/** 发布物根目录里记下版本和提交的文件，x-follower status 读它（src/server/paths.ts 的 RELEASE_FILE）。开发时没有这个文件。 */
export const RELEASE_FILE = "release.json";

function run(cmd: string, args: string[], cwd = ROOT): string {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} 失败（退出码 ${r.status}）`);
  return r.stdout;
}

function listFiles(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)));
}

export interface PackFile {
  /** 在发布物里的路径（不含顶层目录），用 / 分隔。 */
  path: string;
  data: Uint8Array;
}

/**
 * 打成可复现的 tar.gz，全部放在顶层目录 topDir 下：目录条目由文件路径推出，条目按路径排序，
 * 目录 755、文件 644，mtime 统一（portable 下目录不写 mtime），不写属主。
 */
export function packReproducible(files: PackFile[], topDir: string, mtime: Date): Buffer {
  const dirs = new Set<string>([""]);
  for (const f of files) for (let d = path.posix.dirname(f.path); d !== "."; d = path.posix.dirname(d)) dirs.add(d);
  const entries = [
    ...[...dirs].map((d) => ({ key: d === "" ? "" : `${d}/`, entry: () => new WriteEntry({ path: `${topDir}/${d === "" ? "" : `${d}/`}`, type: "Directory", mode: 0o755 }) })),
    ...files.map((f) => ({ key: f.path, entry: () => new WriteEntry({ path: `${topDir}/${f.path}`, mode: 0o644 }, f.data) })),
  ]
    .sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0))
    .map((e) => e.entry());
  const chunks = createSync({ gzip: { level: 9 }, portable: true, mtime }, entries);
  return Buffer.concat([...chunks]);
}

/** package.json 的 repository.url → GitHub 的 "<所有者>/<仓库名>"。版本号以外，仓库地址也只记在 package.json。 */
export function githubRepository(url: string | undefined): string {
  const m = /^(?:git\+)?https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(url ?? "");
  if (!m) throw new Error(`package.json 的 repository.url 不是 GitHub 仓库地址：${url}`);
  return m[1]!;
}

/** 给安装脚本填上版本和仓库。 */
export function fillInstaller(template: string, version: string, repository: string): string {
  for (const marker of ['XF_VERSION="@VERSION@"', 'XF_REPOSITORY="@REPOSITORY@"']) {
    if (!template.includes(marker)) throw new Error(`scripts/install.sh 里找不到 ${marker}`);
  }
  return template.replace('XF_VERSION="@VERSION@"', `XF_VERSION="${version}"`).replace('XF_REPOSITORY="@REPOSITORY@"', `XF_REPOSITORY="${repository}"`);
}

export const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

function build(allowDirty: boolean) {
  const dirty = run("git", ["status", "--porcelain"]).trim();
  if (dirty && !allowDirty) throw new Error(`工作区有没提交的改动，发布物要对应一个提交：\n${dirty}\n（只在本机试验时可以加 --allow-dirty）`);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as { version?: string; repository?: { url?: string } };
  const version = pkg.version;
  const repository = githubRepository(pkg.repository?.url);
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`package.json 的 version 不是 X.Y.Z：${version}`);
  const commit = run("git", ["rev-parse", "HEAD"]).trim();
  const mtime = new Date(Number(run("git", ["log", "-1", "--format=%ct"]).trim()) * 1000);

  console.log("构建前端和后端（npm run build）…");
  const b = spawnSync("npm", ["run", "build"], { cwd: ROOT, stdio: "inherit" });
  if (b.status !== 0) throw new Error("npm run build 失败");

  const name = `x-follower-${version}`;
  const read = (rel: string): PackFile => ({ path: rel, data: fs.readFileSync(path.join(ROOT, rel)) });
  const files: PackFile[] = [
    ...run("git", ["ls-files", "-z", "--", ...SOURCE_PATHS]).split("\0").filter(Boolean).map(read),
    ...BUILD_DIRS.flatMap((dir) => listFiles(path.join(ROOT, dir)).map((f) => read(path.posix.join(dir, f.split(path.sep).join("/"))))),
    {
      path: RELEASE_FILE,
      data: Buffer.from(`${JSON.stringify({ version, commit: allowDirty && dirty ? `${commit}-dirty` : commit, repository }, null, 2)}\n`),
    },
  ];

  const archive = packReproducible(files, name, mtime);
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const file = `${name}.tar.gz`;
  fs.writeFileSync(path.join(OUT_DIR, file), archive);
  const installer = Buffer.from(fillInstaller(fs.readFileSync(path.join(ROOT, "scripts", "install.sh"), "utf8"), version, repository));
  fs.writeFileSync(path.join(OUT_DIR, "install.sh"), installer, { mode: 0o755 });
  // 按文件名排序，和 sha256sum 的输出格式一致（两个空格），install.sh 和 x-follower update 都按这个格式找。
  fs.writeFileSync(path.join(OUT_DIR, "SHA256SUMS"), `${sha256(installer)}  install.sh\n${sha256(archive)}  ${file}\n`);
  verify(path.join(OUT_DIR, file), name, version);
  console.log(`已构建 ${path.relative(ROOT, path.join(OUT_DIR, file))}（sha256 ${sha256(archive)}）、install.sh 和 SHA256SUMS`);
  if (allowDirty && dirty) console.log("注意：工作区有没提交的改动（--allow-dirty），这份发布物不对应任何提交，不能发布。");
}

/** 解开发布物，确认版本对、没混进不该有的东西，并且打包后的命令能跑起来（不需要 node_modules 的 help）。 */
function verify(archive: string, topDir: string, version: string) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xf-verify-"));
  try {
    extractSync({ file: archive, cwd: tmp });
    const root = path.join(tmp, topDir);
    const info = JSON.parse(fs.readFileSync(path.join(root, RELEASE_FILE), "utf8")) as { version: string };
    if (info.version !== version) throw new Error(`发布物里的版本是 ${info.version}，应为 ${version}`);
    const bad = listFiles(root).filter((f) => /(^|\/)(node_modules|\.venv|__pycache__|\.git)(\/|$)|\.DS_Store$/.test(f));
    if (bad.length > 0) throw new Error(`发布物里混进了不该有的文件：${bad.join("、")}`);
    const help = spawnSync(process.execPath, [path.join(root, "dist", "server", "cli.js"), "help"], { encoding: "utf8" });
    if (help.status !== 0 || !help.stdout.includes("x-follower")) throw new Error(`发布物里的 x-follower help 没有正常运行：${help.stderr}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const USAGE = "用法：npm run release -- build [--allow-dirty]";

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  if (command !== "build" || rest.some((a) => a !== "--allow-dirty")) {
    console.error(USAGE);
    return 2;
  }
  try {
    build(rest.includes("--allow-dirty"));
    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
