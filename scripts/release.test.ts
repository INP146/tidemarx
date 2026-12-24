import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listSync } from "tar";
import { afterEach, describe, expect, it } from "vitest";
import { check, fillInstaller, githubRepository, packReproducible, type PackFile, parseArgs, postRelease, prepare, sha256 } from "./release";
import { CHAIN_FILE, FIXTURE_FILES, fixtureDir, LIVE_SCHEMAS, NEXT, readChain, renderChain, schemaDir, STEPS_DIR, stepFile, stepTemplate } from "./releaseData";
import { TODO } from "./releaseNotes";

const tmp: string[] = [];
afterEach(() => {
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const file = (p: string, text: string): PackFile => ({ path: p, data: Buffer.from(text) });
const files = [file("package.json", "{}\n"), file("dist/server/cli.js", "console.log(1)\n"), file("collector/src/a.py", "x = 1\n")];
const when = new Date("2026-01-01T00:00:00Z");

it("packs the same content into identical bytes regardless of order", () => {
  const a = packReproducible(files, "tidemarx-1.0.0", when);
  const b = packReproducible([...files].reverse(), "tidemarx-1.0.0", when);
  expect(sha256(a)).toBe(sha256(b));
  expect(sha256(packReproducible(files, "tidemarx-1.0.0", new Date("2026-01-02T00:00:00Z")))).not.toBe(sha256(a));
});

it("puts everything under one top directory with normalized entries", () => {
  const archive = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tidemarx-rel-")), "a.tar.gz");
  tmp.push(path.dirname(archive));
  fs.writeFileSync(archive, packReproducible(files.slice(0, 2), "tidemarx-1.0.0", when));
  const entries: { path: string; type: string; mode: number; mtime: number | undefined; uid: number | undefined }[] = [];
  listSync({ file: archive, onEntry: (e) => entries.push({ path: e.path, type: e.type, mode: e.mode ?? 0, mtime: e.mtime?.getTime(), uid: e.uid }) });
  expect(entries.map((e) => e.path)).toEqual([
    "tidemarx-1.0.0/",
    "tidemarx-1.0.0/dist/",
    "tidemarx-1.0.0/dist/server/",
    "tidemarx-1.0.0/dist/server/cli.js",
    "tidemarx-1.0.0/package.json",
  ]);
  expect(entries.map((e) => e.mode & 0o777)).toEqual([0o755, 0o755, 0o755, 0o644, 0o644]);
  expect(entries.filter((e) => e.type === "File").map((e) => e.mtime)).toEqual([when.getTime(), when.getTime()]);
  expect(new Set(entries.map((e) => e.uid ?? 0))).toEqual(new Set([0]));
});

it("reads the GitHub repository from package.json", () => {
  expect(githubRepository("https://github.com/someone/tidemarx.git")).toBe("someone/tidemarx");
  expect(githubRepository("git+https://github.com/someone/tidemarx")).toBe("someone/tidemarx");
  expect(() => githubRepository("https://example.com/x.git")).toThrow(/不是 GitHub/);
});

it("fills the version and repository into the installer", () => {
  const filled = fillInstaller(fs.readFileSync(path.join(import.meta.dirname, "install.sh"), "utf8"), "1.2.3", "someone/tidemarx");
  expect(filled).toContain('TIDEMARX_VERSION="1.2.3"');
  expect(filled).toContain('TIDEMARX_REPOSITORY="someone/tidemarx"');
  expect(() => fillInstaller("#!/bin/sh\n", "1.2.3", "someone/tidemarx")).toThrow(/找不到/);
});

it("parses the release commands", () => {
  expect(parseArgs(["prepare", "0.1.0"])).toEqual({ command: "prepare", version: "0.1.0", dryRun: false, baseTag: undefined });
  expect(parseArgs(["prepare", "--base-tag", "v0.1.0", "0.2.0", "--dry-run"])).toEqual({ command: "prepare", version: "0.2.0", dryRun: true, baseTag: "v0.1.0" });
  expect(parseArgs(["check"])).toEqual({ command: "check", version: undefined, requireNotes: false });
  expect(parseArgs(["check", "v0.1.0", "--require-notes"])).toEqual({ command: "check", version: "v0.1.0", requireNotes: true });
  expect(parseArgs(["build", "--allow-unreleased"])).toEqual({ command: "build", allowDirty: false, allowUnreleased: true });
  expect(parseArgs(["post-release", "v0.1.0"])).toEqual({ command: "post-release", version: "v0.1.0" });
  expect(parseArgs(["post-release"])).toEqual({ command: "post-release", version: undefined });
  for (const bad of [[], ["publish"], ["prepare"], ["prepare", "0.1.0", "--base-tag"], ["prepare", "0.1.0", "--force"], ["check", "a", "b"], ["build", "x"], ["post-release", "--force"]]) {
    expect(parseArgs(bad), bad.join(" ")).toBeUndefined();
  }
});

/**
 * 一个最小的仓库：版本号所在的三个文件、两份表结构和迁移链（chain.ts 里只需要生成的那一段），提交过一次。
 * version 不是 0.0.0 时，迁移链按“已经发布过 version、开启了 next”布置好（冻结的表结构、夹具、步骤），和 post-release 之后一样。
 */
function repo(version = "0.0.0") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tidemarx-release-"));
  tmp.push(root);
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout;
  };
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
  write("package.json", json({ name: "tidemarx", version, repository: { type: "git", url: "https://github.com/someone/tidemarx.git" }, private: true }));
  write("package-lock.json", json({ name: "tidemarx", version, lockfileVersion: 3, requires: true, packages: { "": { name: "tidemarx", version } } }));
  write("collector/pyproject.toml", '[project]\nname = "tidemarx-worker"\nversion = "0.0.0"\n');
  write("schema.sql", "CREATE TABLE a (x);\n");
  write(LIVE_SCHEMAS["worker.sql"], "CREATE TABLE IF NOT EXISTS logins (user_id TEXT PRIMARY KEY);\n");
  const released = version === "0.0.0" ? [] : [version];
  write(CHAIN_FILE, `import type { Chain } from "./elsewhere";\n\n${renderChain([...released, NEXT])}`);
  for (const v of released) {
    write(`${schemaDir(v)}/tidemarx.sql`, "CREATE TABLE a (x);\n");
    write(`${schemaDir(v)}/worker.sql`, "CREATE TABLE IF NOT EXISTS logins (user_id TEXT PRIMARY KEY);\n");
    write(stepFile(v, NEXT), stepTemplate(v, NEXT));
    fakeFixture(root, v);
  }
  git("init", "-q");
  git("config", "user.name", "Release Test");
  git("config", "user.email", "release@example.invalid");
  git("add", ".");
  git("commit", "-qm", "initial");
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
  return { root, git, write, read, versionOf: (rel: string) => (JSON.parse(read(rel)) as { version: string }).version };
}

/** 假的夹具：文件齐全就行（真的生成要跑 vitest 和 pytest，见 releaseData.ts 的 generateFixture）。 */
function fakeFixture(root: string, version: string): string {
  for (const f of FIXTURE_FILES) {
    fs.mkdirSync(path.dirname(path.join(root, fixtureDir(version), f)), { recursive: true });
    fs.writeFileSync(path.join(root, fixtureDir(version), f), "fixture\n");
  }
  return fixtureDir(version);
}

const noAi = { env: { RELEASE_AI_PROVIDER: "none" } };
const messageOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  return "";
};
/** 删掉草稿里的审阅标记，填上主要变更，当作人审阅完了。 */
const reviewNotes = (r: ReturnType<typeof repo>, version: string) => {
  const file = `docs/releases/v${version}.md`;
  r.write(
    file,
    r
      .read(file)
      .split("\n")
      .map((l) => (l.startsWith(TODO) ? "" : l))
      .join("\n")
      .replace("## 主要变更\n", "## 主要变更\n\n- 改了一些东西。\n"),
  );
};

describe("check", () => {
  it("passes on the unreleased baseline but refuses to release it", () => {
    const { root } = repo();
    expect(check(root)).toBe("0.0.0");
    expect(() => check(root, { version: "v0.1.0" })).toThrow(/先运行 prepare 0\.1\.0/);
    expect(() => check(root, { requireNotes: true })).toThrow(/还没有准备要发布的版本/);
  });

  it("catches a second copy of the version number drifting", () => {
    const { root, write, read } = repo("0.1.0");
    write("package-lock.json", read("package-lock.json").replace(/"version": "0\.1\.0"/, '"version": "0.0.9"'));
    write("collector/pyproject.toml", read("collector/pyproject.toml").replace('version = "0.0.0"', 'version = "0.1.0"'));
    const error = messageOf(() => check(root));
    expect(error).toMatch(/package-lock\.json 的版本/);
    expect(error).toMatch(/pyproject\.toml 的version 应固定为 0\.0\.0|pyproject\.toml 的 version 应固定为 0\.0\.0/);
  });

  it("keeps the version at the last release on the chain", () => {
    const { root, git, write, read } = repo("0.1.0");
    git("tag", "v0.1.0");
    expect(check(root)).toBe("0.1.0");
    write("package.json", read("package.json").replace('"version": "0.1.0"', '"version": "0.2.0"'));
    expect(messageOf(() => check(root))).toMatch(/0\.2\.0 应该是迁移链上最后一个已发布版本 0\.1\.0/);
  });

  it("requires every merged tag on the chain", () => {
    const { root, git } = repo("0.1.0");
    git("tag", "v0.1.0");
    git("tag", "v0.2.0-rc1");
    expect(messageOf(() => check(root))).toMatch(/v0\.2\.0-rc1 不在 .*迁移链上/);
  });

  it("requires a tag that matches package.json", () => {
    const { root } = repo("0.1.0");
    expect(messageOf(() => check(root, { version: "v0.1.1" }))).toMatch(/和 package\.json 的版本 0\.1\.0 不一致/);
    expect(messageOf(() => check(root, { version: "release-1" }))).toMatch(/不是版本号/);
  });

  it("finds a chain whose steps, schemas or fixtures went missing or astray", () => {
    const { root, write } = repo("0.1.0");
    fs.rmSync(path.join(root, fixtureDir("0.1.0")), { recursive: true });
    fs.rmSync(path.join(root, schemaDir("0.1.0"), "worker.sql"));
    write(`${STEPS_DIR}/0_0_9_to_0_1_0.ts`, "export {};\n");
    write(stepFile("0.1.0", NEXT), stepTemplate("0.1.0", "0.2.0"));
    const error = messageOf(() => check(root));
    expect(error).toMatch(/缺少 0\.1\.0 的数据夹具/);
    expect(error).toMatch(/缺少 0\.1\.0 冻结的表结构 .*worker\.sql/);
    expect(error).toMatch(/0_0_9_to_0_1_0\.ts 不在迁移链上/);
    expect(error).toMatch(/0_1_0_to_next\.ts 应该声明 from: "0\.1\.0", to: "next"/);
  });

  it("refuses a hand-edited chain", () => {
    const { root, write, read } = repo("0.1.0");
    write(CHAIN_FILE, read(CHAIN_FILE).replace("steps: [step_0_1_0_to_next]", "steps: []"));
    expect(messageOf(() => check(root))).toMatch(/末尾的迁移链和它的 versions 对不上/);
  });

  it("keeps the schemas and steps of a released version as they were at its tag", () => {
    const { root, git, write } = repo("0.1.0");
    git("tag", "v0.1.0");
    write(`${schemaDir("0.1.0")}/tidemarx.sql`, "CREATE TABLE a (x, y);\n");
    expect(messageOf(() => check(root))).toMatch(/tidemarx\.sql 和 v0\.1\.0 上的不一样/);
  });
});

describe("prepare", () => {
  it("names next, freezes the schemas, drafts the notes, then bumps both version files", () => {
    const r = repo();
    const { root, read, versionOf } = r;
    expect(prepare(root, "0.1.0-rc1", noAi)).toEqual([
      "package.json",
      "package-lock.json",
      `${schemaDir("0.1.0-rc1")}/tidemarx.sql`,
      `${schemaDir("0.1.0-rc1")}/worker.sql`,
      CHAIN_FILE,
      "docs/releases/v0.1.0-rc1.md",
    ]);
    expect(versionOf("package.json")).toBe("0.1.0-rc1");
    expect(versionOf("package-lock.json")).toBe("0.1.0-rc1");
    expect(readChain(root)).toEqual(["0.1.0-rc1"]);
    expect(read(`${schemaDir("0.1.0-rc1")}/tidemarx.sql`)).toBe(read("schema.sql"));
    const notes = read("docs/releases/v0.1.0-rc1.md");
    expect(notes).toMatch(/^# tidemarx v0\.1\.0-rc1 发布说明\n/);
    expect(notes).toContain("https://github.com/someone/tidemarx/releases/download/v0.1.0-rc1/install.sh");
    expect(notes).toContain("tidemarx update --version 0.1.0-rc1");
    expect(() => check(root, { requireNotes: true })).toThrow(new RegExp(`还有 ${TODO}`));
    reviewNotes(r, "0.1.0-rc1");
    expect(check(root, { version: "v0.1.0-rc1", requireNotes: true })).toBe("0.1.0-rc1");
  });

  it("gives the step in development its version", () => {
    const { root, read } = repo("0.1.0");
    prepare(root, "0.2.0", noAi);
    expect(readChain(root)).toEqual(["0.1.0", "0.2.0"]);
    expect(fs.existsSync(path.join(root, stepFile("0.1.0", NEXT)))).toBe(false);
    expect(read(stepFile("0.1.0", "0.2.0"))).toContain('from: "0.1.0", to: "0.2.0"');
    expect(read(stepFile("0.1.0", "0.2.0"))).toContain("0.1.0 → 0.2.0");
    expect(read(CHAIN_FILE)).toContain('import { step as step_0_1_0_to_0_2_0 } from "./steps/0_1_0_to_0_2_0";');
  });

  it("adds an empty step when next was never opened after the last release", () => {
    const { root, git, read, write } = repo("0.1.0");
    // 像没跑 post-release 一样：链的末尾是 0.1.0。
    fs.rmSync(path.join(root, stepFile("0.1.0", NEXT)));
    write(CHAIN_FILE, `import type { Chain } from "./elsewhere";\n\n${renderChain(["0.1.0"])}`);
    git("commit", "-qam", "no next");
    prepare(root, "0.1.1", noAi);
    expect(readChain(root)).toEqual(["0.1.0", "0.1.1"]);
    expect(read(stepFile("0.1.0", "0.1.1"))).toContain('from: "0.1.0", to: "0.1.1"');
  });

  it("refuses a version that is not newer, or notes that already exist", () => {
    const { root, write, read } = repo("0.1.0");
    expect(() => prepare(root, "0.1.0", noAi)).toThrow(/必须比现在的 0\.1\.0 高/);
    expect(() => prepare(root, "0.1.0-rc2", noAi)).toThrow(/必须比现在的/);
    write("docs/releases/v0.1.1.md", "kept\n");
    expect(() => prepare(root, "0.1.1", noAi)).toThrow(/已经存在/);
    expect(read("docs/releases/v0.1.1.md")).toBe("kept\n");
  });

  it("leaves the version and the chain alone when the AI draft fails", () => {
    const { root, git, read, versionOf } = repo("0.1.0");
    git("tag", "v0.1.0");
    const chain = read(CHAIN_FILE);
    const generate = () => {
      throw new Error("claude 没有写成发布说明");
    };
    expect(() => prepare(root, "0.2.0", { env: { RELEASE_AI_PROVIDER: "claude" }, generate })).toThrow(/没有写成/);
    expect(versionOf("package.json")).toBe("0.1.0");
    expect(versionOf("package-lock.json")).toBe("0.1.0");
    expect(read(CHAIN_FILE)).toBe(chain);
    expect(fs.existsSync(path.join(root, stepFile("0.1.0", NEXT)))).toBe(true);
    expect(fs.existsSync(path.join(root, schemaDir("0.2.0")))).toBe(false);
  });

  it("hands the AI a template based on the previous release", () => {
    const { root, git, versionOf } = repo("0.1.0");
    git("tag", "v0.1.0");
    const seen: { previous?: string | undefined; template?: string; target?: string } = {};
    const generate: NonNullable<Parameters<typeof prepare>[2]>["generate"] = (r, _v, previous, _c, { template, target }) => {
      Object.assign(seen, { previous, template, target });
      fs.mkdirSync(path.dirname(path.join(r, target)), { recursive: true });
      fs.writeFileSync(path.join(r, target), template);
      return template;
    };
    prepare(root, "0.2.0", { env: { RELEASE_AI_PROVIDER: "claude" }, generate });
    expect(seen.previous).toBe("0.1.0");
    expect(seen.target).toBe("docs/releases/v0.2.0.md");
    expect(seen.template).toContain("以下草稿由本地 AI CLI 根据v0.1.0 以来的改动生成");
    expect(versionOf("package.json")).toBe("0.2.0");
  });

  it("checks the base tag in a dry run without writing anything", () => {
    const { root, read, versionOf } = repo("0.1.0");
    const before = read("package.json");
    const chain = read(CHAIN_FILE);
    expect(() => prepare(root, "0.2.0", { dryRun: true, env: { RELEASE_AI_PROVIDER: "claude" } })).toThrow(/比较基准 tag/);
    expect(prepare(root, "0.2.0", { dryRun: true, ...noAi })).toContain("docs/releases/v0.2.0.md");
    expect(read("package.json")).toBe(before);
    expect(read(CHAIN_FILE)).toBe(chain);
    expect(versionOf("package-lock.json")).toBe("0.1.0");
    expect(fs.existsSync(path.join(root, "docs"))).toBe(false);
  });
});

describe("post-release", () => {
  it("freezes the fixture on the tag and opens next; the next release names it", () => {
    const r = repo();
    const { root, git, read } = r;
    prepare(root, "0.1.0", noAi);
    reviewNotes(r, "0.1.0");
    git("add", "-A");
    git("commit", "-qm", "Release v0.1.0");
    git("tag", "v0.1.0");

    const made: string[] = [];
    const files = postRelease(root, "v0.1.0", { makeFixture: (rt, v) => (made.push(v), fakeFixture(rt, v)) });
    expect(made).toEqual(["0.1.0"]);
    expect(files).toEqual([fixtureDir("0.1.0"), stepFile("0.1.0", NEXT), CHAIN_FILE]);
    expect(readChain(root)).toEqual(["0.1.0", NEXT]);
    expect(read(stepFile("0.1.0", NEXT))).toContain('from: "0.1.0", to: "next"');
    git("add", "-A");
    git("commit", "-qm", "Open development after v0.1.0");
    expect(check(root)).toBe("0.1.0");

    // 下一版：改表结构，在开发中的步骤里写迁移，prepare 给它定版本号。
    r.write("schema.sql", "CREATE TABLE a (x, y);\n");
    r.write(stepFile("0.1.0", NEXT), read(stepFile("0.1.0", NEXT)).replace("up: () => {}", 'up: ({ db }) => db.exec("ALTER TABLE a ADD COLUMN y")'));
    prepare(root, "0.2.0", noAi);
    expect(readChain(root)).toEqual(["0.1.0", "0.2.0"]);
    expect(read(stepFile("0.1.0", "0.2.0"))).toContain("ALTER TABLE a ADD COLUMN y");
    expect(read(`${schemaDir("0.2.0")}/tidemarx.sql`)).toBe("CREATE TABLE a (x, y);\n");
    expect(read(`${schemaDir("0.1.0")}/tidemarx.sql`)).toBe("CREATE TABLE a (x);\n");
    reviewNotes(r, "0.2.0");
    expect(check(root, { version: "v0.2.0", requireNotes: true })).toBe("0.2.0");
  });

  it("runs only on the tag, with nothing uncommitted", () => {
    const { root, git, write } = repo();
    prepare(root, "0.1.0", noAi);
    git("add", "-A");
    git("commit", "-qm", "Release v0.1.0");
    const makeFixture = () => expect.unreachable("no fixture without the tag");
    expect(() => postRelease(root, "v0.1.0", { makeFixture })).toThrow(/找不到 git tag v0\.1\.0/);
    git("tag", "v0.1.0");
    write("schema.sql", "CREATE TABLE changed (x);\n");
    expect(() => postRelease(root, "v0.1.0", { makeFixture })).toThrow(/有没提交的改动|不一样/);
    git("checkout", "-q", "schema.sql");
    git("commit", "-q", "--allow-empty", "-m", "later");
    expect(() => postRelease(root, "v0.1.0", { makeFixture })).toThrow(/HEAD 不是 v0\.1\.0/);
  });

  it("keeps a fixture that is already there", () => {
    const { root, git } = repo();
    prepare(root, "0.1.0", noAi);
    fakeFixture(root, "0.1.0");
    git("add", "-A");
    git("commit", "-qm", "Release v0.1.0");
    git("tag", "v0.1.0");
    expect(postRelease(root, "v0.1.0", { makeFixture: () => expect.unreachable("kept") })).toEqual([stepFile("0.1.0", NEXT), CHAIN_FILE]);
  });
});

it("finds this repository consistent", () => {
  expect(check(path.resolve(import.meta.dirname, ".."))).toMatch(/^\d/);
});
