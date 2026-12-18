// 用本机已登录的 AI CLI（claude 或 codex）起草发布说明（流程见 docs/release.md“发布说明”）。
// Agent 在仓库里自己读文档、看上一个 tag 以来的提交和差异，直接填写模板。不需要 API key。
// 只读 .env 里的 RELEASE_AI_* 三个键，不执行 .env，也不把别的键放进环境变量。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { isVersion, UNRELEASED_VERSION } from "../src/server/commands/version";
import { notesErrors, tag, TODO } from "./releaseNotes";

export const ENV_KEYS = ["RELEASE_AI_PROVIDER", "RELEASE_AI_MODEL", "RELEASE_AI_TIMEOUT_SECONDS"] as const;
const PROVIDERS = ["none", "codex", "claude"] as const;

export interface AIConfig {
  provider: (typeof PROVIDERS)[number];
  model: string;
  /** 秒。 */
  timeout: number;
}

/** 读 .env 里的发布设置；shell 里已经设了的同名变量优先。没有 .env 时是 none（只生成模板）。 */
export function loadConfig(root: string, env: NodeJS.ProcessEnv = process.env): AIConfig {
  const file = path.join(root, ".env");
  const fromFile = fs.existsSync(file) ? parseEnv(fs.readFileSync(file, "utf8")) : {};
  const value = (key: (typeof ENV_KEYS)[number]) => env[key] ?? fromFile[key];
  const provider = (value("RELEASE_AI_PROVIDER") ?? "none").trim().toLowerCase();
  if (!(PROVIDERS as readonly string[]).includes(provider)) throw new Error("RELEASE_AI_PROVIDER 必须是 codex、claude 或 none");
  const timeoutText = (value("RELEASE_AI_TIMEOUT_SECONDS") ?? "600").trim();
  const timeout = /^\d+$/.test(timeoutText) ? Number(timeoutText) : NaN;
  if (!(timeout > 0)) throw new Error("RELEASE_AI_TIMEOUT_SECONDS 必须是正整数");
  return { provider: provider as AIConfig["provider"], model: (value("RELEASE_AI_MODEL") ?? "").trim(), timeout };
}

function git(root: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", timeout: 30_000 });
  if (r.error) throw new Error(`git ${args[0]} 没有运行成功；没有修改任何文件`);
  if (r.status !== 0) throw new Error(`git ${args[0]} 失败；确认比较基准 tag 存在并且在 HEAD 的历史里`);
  return r.stdout;
}

/** 比较基准：默认是上一个版本的 tag；首次发布没有上一个版本，按整个仓库起草（undefined）。 */
export function resolveBaseTag(previous: string | undefined, baseTag?: string): string | undefined {
  const resolved = baseTag ?? (previous === undefined ? undefined : tag(previous));
  if (resolved === undefined) return undefined;
  if (!resolved.startsWith("v") || !isVersion(resolved.slice(1)) || resolved === tag(UNRELEASED_VERSION)) {
    throw new Error("--base-tag 必须是完整的发布 tag，例如 v0.1.0 或 v0.1.0-rc1");
  }
  return resolved;
}

/** 比较基准存在、并且在 HEAD 的历史里；在写任何文件之前检查。 */
export function validateBaseTag(root: string, previous: string | undefined, baseTag?: string): string | undefined {
  const resolved = resolveBaseTag(previous, baseTag);
  if (resolved === undefined) {
    git(root, "rev-parse", "--verify", "HEAD");
    return undefined;
  }
  const commit = git(root, "rev-parse", "--verify", `refs/tags/${resolved}^{commit}`).trim();
  git(root, "merge-base", "--is-ancestor", commit, "HEAD");
  return resolved;
}

export function makePrompt(version: string, baseTag: string | undefined, target: string, previous: string | undefined): string {
  const common = `保持标题、章节结构和“安装与更新”一节的内容；保留顶部的 ${TODO} 审阅标记，拿不准的内容也用 ${TODO} 标出。
本次只修改 ${target}，完成后简述你写了什么。`;
  if (baseTag === undefined) {
    return `在当前 tidemarx 仓库中为首个版本 ${tag(version)} 编写中文发布说明，直接编辑 ${target}。
先阅读 AGENTS.md、docs/release.md、docs/install.md 以及 docs/ 下的设计文档，按需阅读 src/、collector/ 的源码和测试，
核对当前工作区实际已经实现的能力（含未提交的改动）。
在模板中填写“主要变更”（按用户能感知的功能梳理：导入 X 的账号数据归档、用小号定时采集、新增/取关/取关后又关注的记录和筛选、
概览的指标和图表、关注者和正在关注的列表、网页登录、安装和后台服务），说明自动采集走非官方接口（twscrape）可能让 X 账号受限、
默认关闭；以及“升级与兼容”（系统要求、数据放在哪里、以后怎么升级）。按实际代码判断，不要写没有实现的功能。
${common}
`;
  }
  const from = previous === undefined ? baseTag : tag(previous);
  return `在当前 tidemarx 仓库中为 ${tag(version)} 编写中文发布说明，直接编辑 ${target}。
先阅读 AGENTS.md、docs/release.md、docs/install.md 和 docs/releases/ 里以前的发布说明。
自行查看 ${baseTag} 到当前工作区的 Git 提交和差异（含未提交的改动），按需阅读源码、测试和设计文档。
在模板中填写“主要变更”（把用户能感知的新功能、改进和问题修复组织清楚；自动采集的行为变了要写明）以及“升级与兼容”
（逐项检查从 ${from} 升级时：数据库结构 schema.sql 和迁移步骤、家目录的布局、config.env 的键、tidemarx 的命令、
运行时版本 runtime.env 和 collector/.python-version、worker 的依赖，有没有需要用户做的事或回滚限制；没有就明确说用 tidemarx update 升级即可、数据保留）。
按实际代码判断，不要臆测。
${common}
`;
}

export interface RunResult {
  status: number | null;
  stdout: string;
  timedOut: boolean;
}
/** 运行 agent；测试时换成假的。 */
export type Runner = (command: string, args: string[], options: { cwd: string; input: string; timeoutMs: number }) => RunResult;

const spawnRunner: Runner = (command, args, { cwd, input, timeoutMs }) => {
  const r = spawnSync(command, args, { cwd, input, encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, stdio: ["pipe", "pipe", "ignore"] });
  return { status: r.status, stdout: r.stdout ?? "", timedOut: (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT" };
};

/** PATH 里的可执行文件。 */
export function which(name: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const file = path.join(dir, name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {
      // 不在这个目录
    }
  }
  return undefined;
}

/** claude -p --output-format json 失败时，结果里的 result 说明原因（如 “API Error: …”）；stderr 一律不显示。 */
function claudeFailure(result: RunResult): string | undefined | false {
  let envelope: unknown;
  try {
    envelope = JSON.parse(result.stdout);
  } catch {
    envelope = undefined;
  }
  const record = typeof envelope === "object" && envelope !== null ? (envelope as Record<string, unknown>) : undefined;
  if (result.status === 0 && record && record.is_error !== true) return false;
  return record?.result === undefined ? undefined : String(record.result);
}

/** codex exec --json 失败时，从最后的事件里找错误信息。 */
function codexFailure(stdout: string): string | undefined {
  for (const line of stdout.split("\n").reverse()) {
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof event !== "object" || event === null) continue;
    const e = event as { error?: { message?: unknown }; type?: unknown; message?: unknown };
    if (e.error && typeof e.error === "object" && e.error.message) return String(e.error.message);
    if (e.type === "error" && e.message) return String(e.message);
  }
  return undefined;
}

export interface GenerateOptions {
  template: string;
  /** 相对仓库根目录。 */
  target: string;
  baseTag?: string | undefined;
  run?: Runner;
  findExecutable?: (name: string) => string | undefined;
}

/**
 * 把模板写进 target，让 agent 填写，读回来检查格式，返回写好的内容。
 * 任何一步失败都删掉这次新建的草稿；target 已经存在时不动它，直接拒绝。
 */
export function generate(root: string, version: string, previous: string | undefined, config: AIConfig, options: GenerateOptions): string {
  const { template, target, run = spawnRunner, findExecutable = which } = options;
  if (config.provider === "none") throw new Error("RELEASE_AI_PROVIDER=none 时不调用 AI");
  const executable = findExecutable(config.provider);
  if (!executable) throw new Error(`找不到 ${config.provider} CLI；先安装并登录，或者设置 RELEASE_AI_PROVIDER=none`);
  const resolvedBase = validateBaseTag(root, previous, options.baseTag);
  const file = path.join(root, target);
  if (fs.existsSync(file) || isSymlink(file)) throw new Error(`${target} 已经存在；保留已有的发布说明`);
  const prompt = makePrompt(version, resolvedBase, target, previous);
  const label = resolvedBase ? `${resolvedBase} → ${tag(version)}` : `首次发布 ${tag(version)}`;
  const args =
    config.provider === "codex"
      ? ["-a", "never", "exec", "--sandbox", "workspace-write", "--cd", root, "--add-dir", path.dirname(file), "--ephemeral", "--color", "never", "--json"]
      : ["-p", "--output-format", "json", "--no-session-persistence", "--permission-mode", "acceptEdits", "--allowedTools", "Read", "Glob", "Grep", "Edit", "Write", "Bash(git:*)"];
  if (config.model) args.push("--model", config.model);
  if (config.provider === "codex") args.push("-");

  console.log(`正在调用 ${config.provider} 起草 ${label} 的发布说明（之后要人审阅）…`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, template);
  try {
    const result = run(executable, args, { cwd: root, input: prompt, timeoutMs: config.timeout * 1000 });
    if (result.timedOut) throw new Error(`${config.provider} 超时（${config.timeout} 秒）；没有修改版本号`);
    const reason = config.provider === "claude" ? claudeFailure(result) : result.status === 0 ? false : codexFailure(result.stdout);
    if (reason !== false) {
      const detail = reason ? `：${reason.slice(0, 200)}` : "；检查 CLI 的登录和模型设置";
      throw new Error(`${config.provider} 没有写成发布说明${detail}（没有修改版本号）`);
    }
    if (!fs.existsSync(file) || isSymlink(file)) throw new Error("Agent 没有写入发布说明");
    let content = fs.readFileSync(file, "utf8");
    if (content === template) throw new Error("Agent 没有填写发布说明的模板");
    const errors = notesErrors(content, version);
    if (errors.length > 0) throw new Error(`Agent 写的发布说明格式不对：${errors.join("；")}`);
    if (!content.includes(TODO)) {
      const newline = content.indexOf("\n");
      content = `${content.slice(0, newline)}\n\n${TODO}：审阅 AI 起草的发布说明，完成后删除此行。\n${content.slice(newline + 1)}`;
      fs.writeFileSync(file, content);
    }
    return content;
  } catch (e) {
    // 只删这次新建的草稿。
    fs.rmSync(file, { force: true });
    throw e;
  }
}

function isSymlink(file: string): boolean {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}
