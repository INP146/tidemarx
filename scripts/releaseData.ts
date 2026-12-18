// 发布脚本里和数据版本有关的部分（规则见 docs/data-versioning.md，照 Readling 的 Tools/app_release.py 改写）：
// 迁移链（src/server/migrations/chain.ts 末尾由这里生成的一段）、步骤文件、冻结的表结构和数据夹具。
// 只读写文件，不提交、不打 tag；写之前先把要写的内容全部算好，由调用方决定什么时候落盘。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compareVersions, isVersion } from "../src/server/commands/version";
import { versionsWithFixtures } from "../src/server/migrations/fixtureVersions";
import { tag } from "./releaseNotes";

export const NEXT = "next";
export const CHAIN_FILE = "src/server/migrations/chain.ts";
export const STEPS_DIR = "src/server/migrations/steps";
export const SCHEMAS_DIR = "src/server/migrations/schemas";
export const FIXTURES_DIR = "src/server/migrations/fixtures";
/** 两份当前（开发中）的表结构，prepare 时冻结成 schemas/<版本>/ 下的同名文件。 */
export const LIVE_SCHEMAS = { "tidemarx.sql": "schema.sql", "worker.sql": "collector/src/tidemarx_worker/schema.sql" } as const;
/** 一份完整夹具里必须有的文件（src/server/migrations/testing/fixture.ts、collector/tests/test_fixture.py）。 */
export const FIXTURE_FILES = ["tidemarx.sqlite", "facts.json", "worker/worker.db", "worker-logins.json"];

const BEGIN = "// ---- 迁移链：由发布脚本生成（scripts/releaseData.ts），prepare 和 post-release 改它，不要手改 ----";
const END = "// ---- 迁移链结束 ----";

/** 版本在文件名和变量名里的写法：0.1.0-rc1 → 0_1_0_rc1。 */
const ident = (version: string) => version.replace(/[.-]/g, "_");
export const stepName = (from: string, to: string) => `${ident(from)}_to_${ident(to)}`;
export const stepFile = (from: string, to: string) => `${STEPS_DIR}/${stepName(from, to)}.ts`;
export const schemaDir = (version: string) => `${SCHEMAS_DIR}/${version}`;
export const fixtureDir = (version: string) => `${FIXTURES_DIR}/${version}`;

/** chain.ts 末尾的那一段：每个步骤的 import 和 CHAIN。 */
export function renderChain(versions: readonly string[]): string {
  const pairs = versions.slice(1).map((to, i) => [versions[i]!, to] as const);
  const imports = pairs.map(([from, to]) => `import { step as step_${stepName(from, to)} } from "./steps/${stepName(from, to)}";\n`).join("");
  return `${BEGIN}
${imports}
/** 这份代码的迁移链：已发布的版本依次排列，开发中时最后是 next；steps 是每对相邻版本之间的步骤。 */
export const CHAIN: Chain = {
  versions: ${JSON.stringify(versions).replace(/,/g, ", ")},
  steps: [${pairs.map(([from, to]) => `step_${stepName(from, to)}`).join(", ")}],
};
${END}
`;
}

/** 从 chain.ts 读出迁移链上的版本。 */
export function readChain(root: string): string[] {
  const text = fs.readFileSync(path.join(root, CHAIN_FILE), "utf8");
  const start = text.indexOf(BEGIN);
  const end = text.indexOf(END);
  if (start < 0 || end < start) throw new Error(`${CHAIN_FILE} 里找不到发布脚本生成的迁移链`);
  const m = /versions: (\[[^\]]*\])/.exec(text.slice(start, end));
  if (!m) throw new Error(`${CHAIN_FILE} 的迁移链里没有 versions`);
  return JSON.parse(m[1]!) as string[];
}

/** 换掉 chain.ts 末尾生成的那一段，返回新的文件内容。 */
export function withChain(root: string, versions: readonly string[]): string {
  const text = fs.readFileSync(path.join(root, CHAIN_FILE), "utf8");
  const start = text.indexOf(BEGIN);
  const end = text.indexOf(END);
  if (start < 0 || end < start) throw new Error(`${CHAIN_FILE} 里找不到发布脚本生成的迁移链`);
  return text.slice(0, start) + renderChain(versions) + text.slice(end + END.length + 1);
}

/** 一个新的空步骤。开发中的步骤 to 写 "next"，prepare 时换成版本号。 */
export function stepTemplate(from: string, to: string): string {
  return `import type { Step } from "../chain";

/**
 * ${from} → ${to === NEXT ? "开发中的下一版（next）" : to}。
 * - 网页的库：没有变化。
 * - worker.db：没有变化。
 *
 * 这一版改了表结构（schema.sql 或 collector/src/tidemarx_worker/schema.sql）就在这里写怎么把 ${from} 的数据改过来：
 * 只写 SQL，照着 schemas/${from}/ 里冻结的结构写，不引用 store.ts 之类会继续变的代码（docs/data-versioning.md）。
 * 改 worker.db 时先看 hasWorker，表名前加 worker.。上面的清单跟着改，发布说明和下一个读代码的人都看它。
 */
export const step: Step = { from: "${from}", to: "${to}", up: () => {} };
`;
}

export interface FileChange {
  /** 相对仓库根目录。 */
  path: string;
  /** undefined 表示删掉。 */
  content: string | undefined;
}

export function applyChanges(root: string, changes: readonly FileChange[]): void {
  for (const c of changes) {
    const file = path.join(root, c.path);
    if (c.content === undefined) {
      fs.rmSync(file);
    } else {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, c.content);
    }
  }
}

export const fixtureComplete = (root: string, version: string) => FIXTURE_FILES.every((f) => fs.existsSync(path.join(root, fixtureDir(version), f)));

/**
 * prepare <version>：给开发中的 next 定下版本号（改链、步骤文件改名），并冻结这一版的表结构。
 * post-release 没有开启 next 时（链的末尾还是上一版），补一个空步骤。只算出要改的文件，不写。
 */
export function nameNext(root: string, previous: string | undefined, version: string): FileChange[] {
  const versions = readChain(root);
  const last = versions.at(-1)!;
  const changes: FileChange[] = [];
  let next: string[];
  if (last === NEXT) {
    next = [...versions.slice(0, -1), version];
    if (versions.length > 1) {
      const from = versions.at(-2)!;
      const old = stepFile(from, NEXT);
      const text = fs.readFileSync(path.join(root, old), "utf8");
      const declared = `to: "${NEXT}"`;
      if (text.split(declared).length !== 2) throw new Error(`${old} 里应该恰好有一处 ${declared}`);
      changes.push({ path: old, content: undefined }, { path: stepFile(from, version), content: text.replace(declared, `to: "${version}"`).replace(`${from} → 开发中的下一版（next）`, `${from} → ${version}`) });
    }
  } else if (previous !== undefined && last === previous) {
    if (!fixtureComplete(root, previous)) throw new Error(`缺少 ${previous} 的数据夹具 ${fixtureDir(previous)}；先在 ${tag(previous)} 上运行 npm run release -- post-release ${tag(previous)}`);
    next = [...versions, version];
    changes.push({ path: stepFile(previous, version), content: stepTemplate(previous, version) });
  } else {
    throw new Error(`${CHAIN_FILE} 的迁移链末尾是 ${last}，既不是 ${NEXT}，也不是上一个已发布版本 ${previous ?? "（没有）"}`);
  }
  for (const target of changes.map((c) => c.path).filter((p) => p.endsWith(`_to_${ident(version)}.ts`))) {
    if (fs.existsSync(path.join(root, target))) throw new Error(`${target} 已经存在，没法把 ${NEXT} 改成 ${version}`);
  }
  if (fs.existsSync(path.join(root, schemaDir(version)))) throw new Error(`${schemaDir(version)} 已经存在`);
  for (const [frozen, live] of Object.entries(LIVE_SCHEMAS)) {
    changes.push({ path: `${schemaDir(version)}/${frozen}`, content: fs.readFileSync(path.join(root, live), "utf8") });
  }
  changes.push({ path: CHAIN_FILE, content: withChain(root, next) });
  return changes;
}

/** post-release：发布以后开启下一版的 next（空步骤）。只算出要改的文件，不写。 */
export function openNext(root: string, version: string): FileChange[] {
  const versions = readChain(root);
  if (versions.at(-1) !== version) throw new Error(`${CHAIN_FILE} 的迁移链末尾应该是 ${version}，现在是 ${versions.at(-1)}`);
  return [
    { path: stepFile(version, NEXT), content: stepTemplate(version, NEXT) },
    { path: CHAIN_FILE, content: withChain(root, [...versions, NEXT]) },
  ];
}

function git(root: string, ...args: string[]) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8" });
}

/** 已经合进 HEAD 的发布 tag 的版本，从旧到新。 */
export function mergedReleaseVersions(root: string): string[] {
  const r = git(root, "tag", "--merged", "HEAD", "--list", "v*");
  if (r.status !== 0) return [];
  return r.stdout.split("\n").map((t) => t.trim().slice(1)).filter(isVersion).sort(compareVersions);
}

export interface DataCheck {
  /** package.json 的版本。 */
  current: string;
  /** 要发布的版本（check <tag>、check --require-notes）。 */
  target: string | undefined;
}

/** 迁移链、步骤文件、冻结的表结构、夹具和 tag 是否一致。 */
export function dataErrors(root: string, { current, target }: DataCheck): string[] {
  let versions: string[];
  try {
    versions = readChain(root);
  } catch (e) {
    return [(e as Error).message];
  }
  const errors: string[] = [];
  const exists = (p: string) => fs.existsSync(path.join(root, p));
  const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

  if (versions.length === 0) return [`${CHAIN_FILE} 的迁移链是空的`];
  versions.forEach((v, i) => {
    if (v === NEXT ? i !== versions.length - 1 : !isVersion(v)) errors.push(`迁移链的第 ${i + 1} 项 ${v} 不对：只有最后一项可以是 ${NEXT}，其余是版本号`);
  });
  if (errors.length > 0) return errors;
  const developing = versions.at(-1) === NEXT;
  const released = developing ? versions.slice(0, -1) : versions;
  for (let i = 1; i < released.length; i++) {
    if (compareVersions(released[i - 1]!, released[i]!) >= 0) errors.push(`迁移链要严格递增：${released[i - 1]} 之后是 ${released[i]}`);
  }
  const text = read(CHAIN_FILE);
  if (!text.includes(renderChain(versions))) errors.push(`${CHAIN_FILE} 末尾的迁移链和它的 versions 对不上（这一段由发布脚本生成，不要手改）`);

  // 每对相邻版本恰好一个步骤，首尾对上；没有链上以外的步骤。
  const expected = new Set<string>();
  versions.slice(1).forEach((to, i) => {
    const from = versions[i]!;
    const file = stepFile(from, to);
    expected.add(path.basename(file));
    if (!exists(file)) errors.push(`缺少迁移步骤 ${file}`);
    else if (!read(file).includes(`from: "${from}", to: "${to}"`)) errors.push(`${file} 应该声明 from: "${from}", to: "${to}"`);
  });
  const stepsDir = path.join(root, STEPS_DIR);
  for (const f of fs.existsSync(stepsDir) ? fs.readdirSync(stepsDir) : []) {
    if (!expected.has(f)) errors.push(`${STEPS_DIR}/${f} 不在迁移链上`);
  }

  // 已发布版本冻结的表结构；刚 prepare 完（链的末尾是正式版本）时，当前的表结构就是它。
  for (const v of released) {
    for (const frozen of Object.keys(LIVE_SCHEMAS)) {
      if (!exists(`${schemaDir(v)}/${frozen}`)) errors.push(`缺少 ${v} 冻结的表结构 ${schemaDir(v)}/${frozen}`);
    }
  }
  if (!developing) {
    const last = versions.at(-1)!;
    for (const [frozen, live] of Object.entries(LIVE_SCHEMAS)) {
      const f = `${schemaDir(last)}/${frozen}`;
      if (exists(f) && read(f) !== read(live)) errors.push(`${live} 和 ${last} 冻结的 ${f} 不一样：发布以后改表结构要先开启 ${NEXT}（post-release）`);
    }
  }
  // 夹具：已发布、并且已经收尾的版本都要有。
  for (const v of versionsWithFixtures(versions)) {
    if (!fixtureComplete(root, v)) errors.push(`缺少 ${v} 的数据夹具 ${fixtureDir(v)}（在 ${tag(v)} 上运行 post-release 生成）`);
  }

  // 版本号：开发期间停在链上最后一个已发布版本；还没发布过时是 0.0.0。
  const lastReleased = released.at(-1);
  if (isVersion(current) && current !== (lastReleased ?? "0.0.0")) {
    errors.push(lastReleased ? `package.json 的版本 ${current} 应该是迁移链上最后一个已发布版本 ${lastReleased}` : `package.json 的版本 ${current} 应该是 0.0.0：迁移链上还没有已发布的版本（改版本号用 prepare）`);
  }
  if (target !== undefined && versions.at(-1) !== target) {
    errors.push(`要发布的 ${target} 不是迁移链的末尾 ${versions.at(-1)}${developing ? `，先运行 prepare ${target}` : ""}`);
  }

  // 每个合进来的 tag 都在链上，它冻结的表结构和步骤和 tag 上的一样。
  for (const v of mergedReleaseVersions(root)) {
    const at = released.indexOf(v);
    if (at < 0) {
      errors.push(`git tag ${tag(v)} 不在 ${CHAIN_FILE} 的迁移链上`);
      continue;
    }
    const frozen = [...Object.keys(LIVE_SCHEMAS).map((f) => `${schemaDir(v)}/${f}`), ...(at > 0 ? [stepFile(released[at - 1]!, v)] : [])];
    for (const f of frozen) {
      const same = git(root, "diff", "--quiet", tag(v), "--", f);
      const atTag = git(root, "cat-file", "-e", `${tag(v)}:${f}`);
      if (atTag.status !== 0 || same.status !== 0) errors.push(`${f} 和 ${tag(v)} 上的不一样：已发布版本的表结构和步骤不能再改`);
    }
  }
  return errors;
}

/**
 * 在 tag 上用这一版的代码生成夹具：网页那半由 vitest、worker 那半由 pytest 写进一个临时目录，完整了再放到 fixtures/<版本>/。
 */
export function generateFixture(root: string, version: string): string {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), `tidemarx-fixture-${version}-`));
  try {
    const env = { ...process.env, TIDEMARX_WRITE_FIXTURE: staging };
    const runs: [string, string[]][] = [
      ["npx", ["vitest", "run", "src/server/migrations/fixtures.test.ts", "-t", "writes this version's fixture when asked"]],
      ["uv", ["run", "--project", "collector", "--frozen", "pytest", "-q", "collector/tests/test_fixture.py"]],
    ];
    for (const [cmd, args] of runs) {
      const r = spawnSync(cmd, args, { cwd: root, env, stdio: "inherit" });
      if (r.status !== 0) throw new Error(`生成夹具失败：${cmd} ${args.join(" ")}`);
    }
    const missing = FIXTURE_FILES.filter((f) => !fs.existsSync(path.join(staging, f)));
    if (missing.length > 0) throw new Error(`生成的夹具不完整，缺少 ${missing.join("、")}`);
    fs.writeFileSync(
      path.join(staging, "GENERATE.md"),
      `# ${version} 的数据夹具\n\n在 \`${tag(version)}\` 上由 \`npm run release -- post-release ${tag(version)}\` 用当时的代码生成并冻结，不要手改（docs/data-versioning.md）。\n`,
    );
    const dest = path.join(root, fixtureDir(version));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(staging, dest, { recursive: true });
    return fixtureDir(version);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
