// 发布脚本（流程见 docs/release.md）。脚本负责准备和校验，从不提交、打 tag 或推送。
//
//   npm run release -- prepare <版本> [--dry-run] [--base-tag <tag>]
//   npm run release -- check [tag] [--require-notes]
//   npm run release -- build [--allow-dirty] [--allow-unreleased]
//
// 版本号只记在 package.json（锁文件里的两处由 npm version 跟着改），格式和比较见 src/server/commands/version.ts。
// post-release 和数据库的版本机制一起做（见 docs/TODO.md）；在那之前 check 拒绝任何要发布的版本（dataVersioningErrors）。
//
// build：构建与平台无关的发布物 dist/release/tidemarx-<版本>.tar.gz、安装脚本 install.sh 和 SHA256SUMS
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
import { compareVersions, isVersion, UNRELEASED_VERSION } from "../src/server/commands/version";
import { type AIConfig, generate as generateWithAi, loadConfig, validateBaseTag } from "./releaseAi";
import { draftNotes, notesErrors, notesFile, tag, TODO } from "./releaseNotes";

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

/** 发布物根目录里记下版本和提交的文件，tidemarx status 读它（src/server/paths.ts 的 RELEASE_FILE）。开发时没有这个文件。 */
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

interface PackageJson {
  version?: string;
  repository?: { url?: string };
}

function readPackage(root: string): PackageJson {
  return JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as PackageJson;
}

/** "v1.2.3" 或 "1.2.3" → "1.2.3"；不是版本号就报错。 */
export function normalizeVersion(text: string): string {
  const version = text.startsWith("v") ? text.slice(1) : text;
  if (!isVersion(version)) throw new Error(`不是版本号：${text}（应为 X.Y.Z 或 X.Y.Z-rcN）`);
  return version;
}

/** 已经合进 HEAD 的发布 tag 的版本，从旧到新。 */
function mergedReleaseVersions(root: string): string[] {
  const r = spawnSync("git", ["tag", "--merged", "HEAD", "--list", "v*"], { cwd: root, encoding: "utf8" });
  if (r.status !== 0) return [];
  return r.stdout.split("\n").map((t) => t.trim().slice(1)).filter(isVersion).sort(compareVersions);
}

/**
 * 数据库的版本机制（docs/data-versioning.md）对得上没有。还没做：在那之前发布出去的库只记着 dev，
 * 以后的版本接不上迁移链，所以任何要发布的版本（target）都拒绝。做好后换成核对迁移链、冻结的结构、夹具和 tag。
 */
export function dataVersioningErrors(_root: string, target: string | undefined): string[] {
  if (target === undefined) return [];
  return [`数据库还没有版本机制（src/server/db.ts 仍记 dev，见 docs/TODO.md），不能发布 ${tag(target)}`];
}

export interface CheckOptions {
  /** 要发布的版本（tag 或版本号）：要求和 package.json 一致。 */
  version?: string | undefined;
  /** 要求发布说明已经写完、审阅过。 */
  requireNotes?: boolean;
  /** 测试时替换。 */
  dataVersioning?: typeof dataVersioningErrors;
}

/** 核对版本号、tag、发布说明等是否一致，返回 package.json 的版本。有问题时把全部问题一起报出来。 */
export function check(root: string, options: CheckOptions = {}): string {
  const { requireNotes = false, dataVersioning = dataVersioningErrors } = options;
  const errors: string[] = [];
  const pkg = readPackage(root);
  const current = pkg.version ?? "";
  if (!isVersion(current)) errors.push(`package.json 的 version 不是版本号：${current || "空"}`);
  try {
    githubRepository(pkg.repository?.url);
  } catch (e) {
    errors.push((e as Error).message);
  }

  const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8")) as { version?: string; packages?: Record<string, { version?: string }> };
  if (lock.version !== current || lock.packages?.[""]?.version !== current) {
    errors.push(`package-lock.json 的版本和 package.json 的 ${current} 不一致（改版本号用 prepare，它用 npm version 一起改）`);
  }
  // worker 不单独发布，它的包版本不是 tidemarx 的版本：固定不动，免得出现第二个版本号（docs/release.md“版本号”）。
  const workerVersion = /^version\s*=\s*"([^"]*)"/m.exec(fs.readFileSync(path.join(root, "collector", "pyproject.toml"), "utf8"))?.[1];
  if (workerVersion !== UNRELEASED_VERSION) {
    errors.push(`collector/pyproject.toml 的 version 应固定为 ${UNRELEASED_VERSION}（tidemarx 的版本只记在 package.json），现在是 ${workerVersion ?? "空"}`);
  }

  let target: string | undefined;
  if (options.version !== undefined) {
    try {
      target = normalizeVersion(options.version);
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  if (isVersion(current)) {
    if (target !== undefined && target !== current) {
      errors.push(current === UNRELEASED_VERSION ? `版本号还是 ${UNRELEASED_VERSION}，先运行 prepare ${target}` : `tag ${tag(target)} 和 package.json 的版本 ${current} 不一致`);
    }
    // 开发期间版本号停在上一个已发布版本：合进来的 tag 不能比它新。
    const newer = mergedReleaseVersions(root).filter((v) => compareVersions(v, current) > 0);
    if (newer.length > 0) errors.push(`git tag ${newer.map(tag).join("、")} 已经合进 HEAD，但 package.json 的版本是 ${current}`);
  }
  if (target === undefined && requireNotes && isVersion(current) && current !== UNRELEASED_VERSION) target = current;
  if (target === undefined && requireNotes) errors.push(`版本号还是 ${UNRELEASED_VERSION}，还没有准备要发布的版本和发布说明`);

  errors.push(...dataVersioning(root, target));

  if (requireNotes && target !== undefined) {
    const file = path.join(root, notesFile(target));
    if (!fs.existsSync(file)) {
      errors.push(`缺少发布说明 ${notesFile(target)}`);
    } else {
      const notes = fs.readFileSync(file, "utf8");
      errors.push(...notesErrors(notes, target));
      if (notes.includes(TODO)) errors.push(`${notesFile(target)} 里还有 ${TODO}：审阅完删掉`);
    }
  }

  if (errors.length > 0) throw new Error(errors.join("\n"));
  return current;
}

export interface PrepareOptions {
  dryRun?: boolean;
  baseTag?: string | undefined;
  /** 测试时替换。 */
  env?: NodeJS.ProcessEnv;
  generate?: typeof generateWithAi;
  dataVersioning?: typeof dataVersioningErrors;
}

/**
 * 准备一个版本：先起草发布说明（AI 或模板），成功后才用 npm version 改 package.json 和锁文件，所以起草失败时什么都没变。
 * 返回要修改（dry-run）或已经修改的文件。
 */
export function prepare(root: string, versionText: string, options: PrepareOptions = {}): string[] {
  const { dryRun = false, env = process.env, generate = generateWithAi, dataVersioning = dataVersioningErrors } = options;
  const version = normalizeVersion(versionText);
  const current = check(root, { dataVersioning });
  if (compareVersions(version, current) <= 0) throw new Error(`新版本 ${version} 必须比现在的 ${current} 高`);
  const blockers = dataVersioning(root, version);
  if (blockers.length > 0) throw new Error(blockers.join("\n"));
  const target = notesFile(version);
  if (fs.existsSync(path.join(root, target))) throw new Error(`${target} 已经存在；为了保留它，没有修改任何文件`);
  const previous = current === UNRELEASED_VERSION ? undefined : current;
  const files = ["package.json", "package-lock.json", target];

  const config: AIConfig = loadConfig(root, env);
  if (config.provider === "none") console.log("RELEASE_AI_PROVIDER=none（没有 .env 或设成了 none）：只生成模板");
  else validateBaseTag(root, previous, options.baseTag);
  if (dryRun) {
    if (config.provider !== "none") console.log(`将调用 ${config.provider}${config.model ? `（${config.model}）` : ""} 起草发布说明（dry-run 不调用）`);
    return files;
  }

  const repository = githubRepository(readPackage(root).repository?.url);
  const template = draftNotes({ version, previous, repository, baseTag: options.baseTag, aiReview: config.provider !== "none" });
  if (config.provider === "none") {
    fs.mkdirSync(path.dirname(path.join(root, target)), { recursive: true });
    fs.writeFileSync(path.join(root, target), template);
  } else {
    generate(root, version, previous, config, { template, target, baseTag: options.baseTag });
  }
  // 最后才改版本号。npm version 同时改 package.json 和 package-lock.json；--no-git-tag-version 不提交、不打 tag。
  const r = spawnSync("npm", ["version", version, "--no-git-tag-version", "--ignore-scripts"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (r.status !== 0) throw new Error(`npm version ${version} 失败：${r.stderr.trim()}（发布说明已经写好，版本号没改）`);
  check(root, { version, dataVersioning });
  return files;
}

function build(allowDirty: boolean, allowUnreleased: boolean) {
  const dirty = run("git", ["status", "--porcelain"]).trim();
  if (dirty && !allowDirty) throw new Error(`工作区有没提交的改动，发布物要对应一个提交：\n${dirty}\n（只在本机试验时可以加 --allow-dirty）`);
  const version = check(ROOT);
  if (version === UNRELEASED_VERSION && !allowUnreleased) {
    throw new Error(`版本号还是未发布的 ${UNRELEASED_VERSION}，先 prepare（CI 和安装测试验证构建时加 --allow-unreleased）`);
  }
  const repository = githubRepository(readPackage(ROOT).repository?.url);
  const commit = run("git", ["rev-parse", "HEAD"]).trim();
  const mtime = new Date(Number(run("git", ["log", "-1", "--format=%ct"]).trim()) * 1000);

  console.log("构建前端和后端（npm run build）…");
  const b = spawnSync("npm", ["run", "build"], { cwd: ROOT, stdio: "inherit" });
  if (b.status !== 0) throw new Error("npm run build 失败");

  const name = `tidemarx-${version}`;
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
  // 按文件名排序，和 sha256sum 的输出格式一致（两个空格），install.sh 和 tidemarx update 都按这个格式找。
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
    if (help.status !== 0 || !help.stdout.includes("tidemarx")) throw new Error(`发布物里的 tidemarx help 没有正常运行：${help.stderr}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const USAGE = `用法：
  npm run release -- prepare <版本> [--dry-run] [--base-tag <tag>]
  npm run release -- check [tag] [--require-notes]
  npm run release -- build [--allow-dirty] [--allow-unreleased]`;

type Parsed =
  | { command: "prepare"; version: string; dryRun: boolean; baseTag: string | undefined }
  | { command: "check"; version: string | undefined; requireNotes: boolean }
  | { command: "build"; allowDirty: boolean; allowUnreleased: boolean };

export function parseArgs(argv: string[]): Parsed | undefined {
  const [command, ...rest] = argv;
  const flags = rest.filter((a) => a.startsWith("--"));
  const positional = rest.filter((a) => !a.startsWith("--"));
  const only = (...allowed: string[]) => flags.every((f) => allowed.includes(f));
  if (command === "prepare") {
    const i = rest.indexOf("--base-tag");
    const baseTag = i >= 0 ? rest[i + 1] : undefined;
    if (i >= 0 && (baseTag === undefined || baseTag.startsWith("--"))) return undefined;
    const args = positional.filter((a) => a !== baseTag);
    if (args.length !== 1 || !only("--dry-run", "--base-tag")) return undefined;
    return { command, version: args[0]!, dryRun: flags.includes("--dry-run"), baseTag };
  }
  if (command === "check") {
    if (positional.length > 1 || !only("--require-notes")) return undefined;
    return { command, version: positional[0], requireNotes: flags.includes("--require-notes") };
  }
  if (command === "build") {
    if (positional.length > 0 || !only("--allow-dirty", "--allow-unreleased")) return undefined;
    return { command, allowDirty: flags.includes("--allow-dirty"), allowUnreleased: flags.includes("--allow-unreleased") };
  }
  return undefined;
}

function main(argv: string[]): number {
  const parsed = parseArgs(argv);
  if (!parsed) {
    console.error(USAGE);
    return 2;
  }
  try {
    if (parsed.command === "prepare") {
      for (const file of prepare(ROOT, parsed.version, { dryRun: parsed.dryRun, baseTag: parsed.baseTag })) {
        console.log(`${parsed.dryRun ? "将修改" : "已准备"} ${file}`);
      }
      if (!parsed.dryRun) console.log(`审阅并完善发布说明，删掉全部 ${TODO}，然后运行 npm run release -- check --require-notes`);
    } else if (parsed.command === "check") {
      const version = check(ROOT, { version: parsed.version, requireNotes: parsed.requireNotes });
      console.log(`发布校验通过：${version === UNRELEASED_VERSION ? `${UNRELEASED_VERSION}（还没发布过）` : tag(version)}`);
    } else {
      build(parsed.allowDirty, parsed.allowUnreleased);
    }
    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
