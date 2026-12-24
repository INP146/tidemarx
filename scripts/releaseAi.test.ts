import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type AIConfig, generate, loadConfig, type Runner, validateBaseTag } from "./releaseAi";
import { TODO } from "./releaseNotes";

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "tidemarx-release-ai-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("loadConfig", () => {
  it("reads only the release keys, and the shell wins over .env", () => {
    const text = 'SOMETHING_ELSE="secret-$()"\nexport RELEASE_AI_PROVIDER="claude" # chosen CLI\nRELEASE_AI_MODEL=\'literal-$(model)\'\nRELEASE_AI_TIMEOUT_SECONDS=42\n';
    fs.writeFileSync(path.join(root, ".env"), text);
    expect(loadConfig(root, {})).toEqual({ provider: "claude", model: "literal-$(model)", timeout: 42 });
    expect(loadConfig(root, { RELEASE_AI_PROVIDER: "codex" }).provider).toBe("codex");
    expect(fs.readFileSync(path.join(root, ".env"), "utf8")).toBe(text);
  });

  it("fails on settings it does not understand", () => {
    for (const line of ["RELEASE_AI_PROVIDER=unknown", "RELEASE_AI_TIMEOUT_SECONDS=0", "RELEASE_AI_TIMEOUT_SECONDS=no", "RELEASE_AI_TIMEOUT_SECONDS=1.5"]) {
      fs.writeFileSync(path.join(root, ".env"), line);
      expect(() => loadConfig(root, {}), line).toThrow();
    }
  });

  it("only writes the template without a .env", () => {
    expect(loadConfig(root, {})).toEqual({ provider: "none", model: "", timeout: 600 });
  });
});

/** 一个打过 v0.1.0、之后又有一个提交的仓库。 */
function gitRepo() {
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr);
  };
  git("init", "-q");
  git("config", "user.name", "Release Test");
  git("config", "user.email", "release@example.invalid");
  fs.writeFileSync(path.join(root, "a.txt"), "1\n");
  git("add", ".");
  git("commit", "-qm", "initial");
  git("tag", "v0.1.0");
  fs.writeFileSync(path.join(root, "a.txt"), "2\n");
  git("commit", "-qam", "change");
  return git;
}

describe("validateBaseTag", () => {
  it("defaults to the previous release and drafts the first one from the whole repository", () => {
    gitRepo();
    expect(validateBaseTag(root, "0.1.0")).toBe("v0.1.0");
    expect(validateBaseTag(root, undefined)).toBeUndefined();
    expect(validateBaseTag(root, "0.1.1", "v0.1.0")).toBe("v0.1.0");
  });

  it("stops on a missing or malformed base tag", () => {
    gitRepo();
    expect(() => validateBaseTag(root, "0.1.1")).toThrow(/tag 存在/);
    expect(() => validateBaseTag(root, "0.1.1", "0.1.0")).toThrow(/--base-tag/);
    expect(() => validateBaseTag(root, "0.1.1", "v0.0.0")).toThrow(/--base-tag/);
  });
});

const TARGET = "docs/releases/v0.2.0.md";
const TEMPLATE = `# tidemarx v0.2.0 发布说明\n\n${TODO}：人工审阅。\n\n## 主要变更\n\n${TODO}：填写变更。\n\n## 安装与更新\n\n运行 tidemarx update。\n\n## 升级与兼容\n\n数据保留。\n`;
const FILLED = TEMPLATE.replace(`${TODO}：填写变更。`, "- 变化列表可以按日期筛选。");

describe("generate", () => {
  beforeEach(() => {
    gitRepo();
  });

  const config = (provider: AIConfig["provider"]): AIConfig => ({ provider, model: "custom-model", timeout: 42 });
  const run = (provider: AIConfig["provider"], runner: Runner) =>
    generate(root, "0.2.0", "0.1.0", config(provider), { template: TEMPLATE, target: TARGET, run: runner, findExecutable: (name) => `/bin/${name}` });
  const file = () => path.join(root, TARGET);
  const ok = (stdout = JSON.stringify({ is_error: false })) => ({ status: 0, stdout, timedOut: false });

  it("lets the agent fill in the template inside the repository", () => {
    for (const provider of ["codex", "claude"] as const) {
      const calls: Parameters<Runner>[] = [];
      expect(
        run(provider, (...call) => {
          calls.push(call);
          expect(fs.readFileSync(file(), "utf8")).toBe(TEMPLATE);
          fs.writeFileSync(file(), FILLED);
          return ok();
        }),
      ).toBe(FILLED);
      const [command, args, options] = calls[0]!;
      expect(command).toBe(`/bin/${provider}`);
      expect(options.cwd).toBe(root);
      expect(options.timeoutMs).toBe(42_000);
      expect(options.input).toContain(TARGET);
      expect(options.input).toContain("v0.1.0");
      expect(args).toContain("custom-model");
      if (provider === "codex") {
        expect(args[args.indexOf("--sandbox") + 1]).toBe("workspace-write");
        expect(args[args.indexOf("--cd") + 1]).toBe(root);
      } else {
        expect(args).toEqual(expect.arrayContaining(["Read", "Write", "Bash(git:*)"]));
      }
      fs.rmSync(file());
    }
  });

  it("puts the review marker back when the agent drops it", () => {
    const content = run("codex", () => {
      fs.writeFileSync(file(), FILLED.replace(`${TODO}：人工审阅。\n\n`, ""));
      return ok("done");
    });
    expect(content).toContain(TODO);
    expect(content.startsWith("# tidemarx v0.2.0 发布说明\n")).toBe(true);
  });

  it("reports why claude failed without showing stderr", () => {
    expect(() => run("claude", () => ({ status: 1, stdout: JSON.stringify({ is_error: true, result: "API Error: EPROTO: The TLS handshake failed." }), timedOut: false }))).toThrow(
      /API Error: EPROTO/,
    );
    expect(fs.existsSync(file())).toBe(false);
  });

  it("reports why codex failed", () => {
    const event = { type: "turn.failed", error: { message: '404 Not Found: Model "old-model" is not supported' } };
    expect(() => run("codex", () => ({ status: 1, stdout: `${JSON.stringify(event)}\n`, timedOut: false }))).toThrow(/404 Not Found: Model "old-model"/);
    expect(fs.existsSync(file())).toBe(false);
  });

  it("removes failed or malformed drafts", () => {
    const outcomes: Record<string, [AIConfig["provider"], () => ReturnType<Runner>]> = {
      "no change": ["codex", () => ok("done")],
      "wrong title": ["codex", () => (fs.writeFileSync(file(), "wrong title\n"), ok("done"))],
      "empty section": ["codex", () => (fs.writeFileSync(file(), "# tidemarx v0.2.0 发布说明\n\n## 主要变更\n"), ok("done"))],
      "exit code": ["codex", () => ({ status: 1, stdout: "{}", timedOut: false })],
      timeout: ["codex", () => ({ status: null, stdout: "", timedOut: true })],
      "claude error": ["claude", () => (fs.writeFileSync(file(), FILLED), { status: 0, stdout: JSON.stringify({ is_error: true }), timedOut: false })],
    };
    for (const [name, [provider, runner]] of Object.entries(outcomes)) {
      expect(() => run(provider, runner), name).toThrow();
      expect(fs.existsSync(file()), name).toBe(false);
    }
  });

  it("never replaces existing notes", () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), "kept\n");
    expect(() => run("codex", () => expect.unreachable("the agent should not run"))).toThrow(/已经存在/);
    expect(fs.readFileSync(file(), "utf8")).toBe("kept\n");
  });

  it("stops before writing when the CLI is missing", () => {
    expect(() => generate(root, "0.2.0", "0.1.0", config("claude"), { template: TEMPLATE, target: TARGET, findExecutable: () => undefined })).toThrow(/找不到 claude CLI/);
    expect(fs.existsSync(file())).toBe(false);
  });
});
