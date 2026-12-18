import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listSync } from "tar";
import { afterEach, describe, expect, it } from "vitest";
import { check, dataVersioningErrors, fillInstaller, githubRepository, packReproducible, type PackFile, parseArgs, prepare, sha256 } from "./release";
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
  const archive = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "xf-rel-")), "a.tar.gz");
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
  expect(filled).toContain('XF_VERSION="1.2.3"');
  expect(filled).toContain('XF_REPOSITORY="someone/tidemarx"');
  expect(() => fillInstaller("#!/bin/sh\n", "1.2.3", "someone/tidemarx")).toThrow(/找不到/);
});

it("parses the release commands", () => {
  expect(parseArgs(["prepare", "0.1.0"])).toEqual({ command: "prepare", version: "0.1.0", dryRun: false, baseTag: undefined });
  expect(parseArgs(["prepare", "--base-tag", "v0.1.0", "0.2.0", "--dry-run"])).toEqual({ command: "prepare", version: "0.2.0", dryRun: true, baseTag: "v0.1.0" });
  expect(parseArgs(["check"])).toEqual({ command: "check", version: undefined, requireNotes: false });
  expect(parseArgs(["check", "v0.1.0", "--require-notes"])).toEqual({ command: "check", version: "v0.1.0", requireNotes: true });
  expect(parseArgs(["build", "--allow-unreleased"])).toEqual({ command: "build", allowDirty: false, allowUnreleased: true });
  for (const bad of [[], ["publish"], ["prepare"], ["prepare", "0.1.0", "--base-tag"], ["prepare", "0.1.0", "--force"], ["check", "a", "b"], ["build", "x"]]) {
    expect(parseArgs(bad), bad.join(" ")).toBeUndefined();
  }
});

/** 一个最小的仓库：版本号所在的三个文件，提交过一次。dataVersioning 换成放行的，测发布流程本身。 */
function repo(version = "0.0.0") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "xf-release-"));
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
  git("init", "-q");
  git("config", "user.name", "Release Test");
  git("config", "user.email", "release@example.invalid");
  git("add", ".");
  git("commit", "-qm", "initial");
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
  return { root, git, write, read, versionOf: (rel: string) => (JSON.parse(read(rel)) as { version: string }).version };
}

const allowData = { dataVersioning: () => [] };
const noAi = { env: { RELEASE_AI_PROVIDER: "none" } };

describe("check", () => {
  it("passes on the unreleased baseline but refuses to release it", () => {
    const { root } = repo();
    expect(check(root, allowData)).toBe("0.0.0");
    expect(() => check(root, { ...allowData, version: "v0.1.0" })).toThrow(/先运行 prepare 0\.1\.0/);
    expect(() => check(root, { ...allowData, requireNotes: true })).toThrow(/还没有准备要发布的版本/);
  });

  it("refuses any release until the database has a version mechanism", () => {
    const { root } = repo("0.1.0");
    expect(check(root)).toBe("0.1.0");
    expect(() => check(root, { version: "v0.1.0" })).toThrow(/数据库还没有版本机制/);
    expect(dataVersioningErrors(root, undefined)).toEqual([]);
  });

  it("catches a second copy of the version number drifting", () => {
    const { root, write, read } = repo("0.1.0");
    write("package-lock.json", read("package-lock.json").replace(/"version": "0\.1\.0"/, '"version": "0.0.9"'));
    write("collector/pyproject.toml", read("collector/pyproject.toml").replace('version = "0.0.0"', 'version = "0.1.0"'));
    const error = (() => {
      try {
        check(root, allowData);
      } catch (e) {
        return (e as Error).message;
      }
    })();
    expect(error).toMatch(/package-lock\.json 的版本/);
    expect(error).toMatch(/pyproject\.toml 的 version 应固定为 0\.0\.0/);
  });

  it("keeps the version at the last release while a newer tag is merged", () => {
    const { root, git } = repo("0.1.0");
    git("tag", "v0.1.0");
    expect(check(root, allowData)).toBe("0.1.0");
    git("tag", "v0.2.0-rc1");
    expect(() => check(root, allowData)).toThrow(/v0\.2\.0-rc1 已经合进 HEAD/);
  });

  it("requires a tag that matches package.json", () => {
    const { root } = repo("0.1.0");
    expect(() => check(root, { ...allowData, version: "v0.1.1" })).toThrow(/和 package\.json 的版本 0\.1\.0 不一致/);
    expect(() => check(root, { ...allowData, version: "release-1" })).toThrow(/不是版本号/);
  });
});

describe("prepare", () => {
  it("drafts the notes from the template, then bumps both version files", () => {
    const { root, read, write, versionOf } = repo();
    expect(prepare(root, "0.1.0-rc1", { ...allowData, ...noAi })).toEqual(["package.json", "package-lock.json", "docs/releases/v0.1.0-rc1.md"]);
    expect(versionOf("package.json")).toBe("0.1.0-rc1");
    expect(versionOf("package-lock.json")).toBe("0.1.0-rc1");
    const notes = read("docs/releases/v0.1.0-rc1.md");
    expect(notes).toMatch(/^# tidemarx v0\.1\.0-rc1 发布说明\n/);
    expect(notes).toContain("https://github.com/someone/tidemarx/releases/download/v0.1.0-rc1/install.sh");
    expect(notes).toContain("tidemarx update --version 0.1.0-rc1");
    expect(() => check(root, { ...allowData, requireNotes: true })).toThrow(new RegExp(`还有 ${TODO}`));
    write(
      "docs/releases/v0.1.0-rc1.md",
      notes
        .split("\n")
        .map((l) => (l.startsWith(TODO) ? "" : l))
        .join("\n")
        .replace("## 主要变更\n", "## 主要变更\n\n- 第一个版本。\n"),
    );
    expect(check(root, { ...allowData, version: "v0.1.0-rc1", requireNotes: true })).toBe("0.1.0-rc1");
  });

  it("refuses a version that is not newer, or notes that already exist", () => {
    const { root, write, read } = repo("0.1.0");
    expect(() => prepare(root, "0.1.0", { ...allowData, ...noAi })).toThrow(/必须比现在的 0\.1\.0 高/);
    expect(() => prepare(root, "0.1.0-rc2", { ...allowData, ...noAi })).toThrow(/必须比现在的/);
    write("docs/releases/v0.1.1.md", "kept\n");
    expect(() => prepare(root, "0.1.1", { ...allowData, ...noAi })).toThrow(/已经存在/);
    expect(read("docs/releases/v0.1.1.md")).toBe("kept\n");
  });

  it("changes nothing while the database cannot be released", () => {
    const { root, versionOf } = repo();
    expect(() => prepare(root, "0.1.0", noAi)).toThrow(/数据库还没有版本机制/);
    expect(versionOf("package.json")).toBe("0.0.0");
    expect(fs.existsSync(path.join(root, "docs/releases"))).toBe(false);
  });

  it("leaves the version alone when the AI draft fails", () => {
    const { root, git, versionOf } = repo("0.1.0");
    git("tag", "v0.1.0");
    const generate = () => {
      throw new Error("claude 没有写成发布说明");
    };
    expect(() => prepare(root, "0.2.0", { ...allowData, env: { RELEASE_AI_PROVIDER: "claude" }, generate })).toThrow(/没有写成/);
    expect(versionOf("package.json")).toBe("0.1.0");
    expect(versionOf("package-lock.json")).toBe("0.1.0");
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
    prepare(root, "0.2.0", { ...allowData, env: { RELEASE_AI_PROVIDER: "claude" }, generate });
    expect(seen.previous).toBe("0.1.0");
    expect(seen.target).toBe("docs/releases/v0.2.0.md");
    expect(seen.template).toContain("以下草稿由本地 AI CLI 根据v0.1.0 以来的改动生成");
    expect(versionOf("package.json")).toBe("0.2.0");
  });

  it("checks the base tag in a dry run without writing anything", () => {
    const { root, read, versionOf } = repo("0.1.0");
    const before = read("package.json");
    expect(() => prepare(root, "0.2.0", { ...allowData, dryRun: true, env: { RELEASE_AI_PROVIDER: "claude" } })).toThrow(/比较基准 tag/);
    expect(prepare(root, "0.2.0", { ...allowData, dryRun: true, ...noAi })).toContain("docs/releases/v0.2.0.md");
    expect(read("package.json")).toBe(before);
    expect(versionOf("package-lock.json")).toBe("0.1.0");
    expect(fs.existsSync(path.join(root, "docs"))).toBe(false);
  });
});

it("finds this repository consistent", () => {
  expect(check(path.resolve(import.meta.dirname, ".."))).toMatch(/^\d/);
});
