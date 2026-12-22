import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AvailableRelease } from "../shared/update";
import { createApi } from "./app";
import { createAuth } from "./auth";
import { createCollector } from "./collector";
import { type DB, openDatabase } from "./db";
import { createProfiles } from "./profiles";
import { homePaths } from "./paths";
import { createUpdater, githubNewestRelease, runInstaller, type UpdaterOptions } from "./updates";
import { FakeWorker } from "./worker/testing/fakeWorker";

const RELEASE = { version: "0.1.0", commit: "abc", repository: "someone/tidemarx" };
const newer = (version: string): AvailableRelease => ({ version, publishedAt: "2026-12-01T00:00:00Z", url: `https://github.com/someone/tidemarx/releases/tag/v${version}`, notes: "- 改了一些东西。" });

/** 假的 GitHub 和安装：latest 是查到的最新正式版，installs 记下装了什么，restarts 记下退出了几次。 */
function setup(overrides: Partial<UpdaterOptions> = {}) {
  const fake = {
    latest: newer("0.2.0") as AvailableRelease | null,
    fetchError: null as Error | null,
    fetches: 0,
    channels: [] as string[],
    installs: [] as string[],
    installError: null as Error | null,
    restarts: 0,
  };
  const updater = createUpdater({
    release: RELEASE,
    supervised: true,
    channel: "stable",
    fetchLatest: async (repository, channel) => {
      expect(repository).toBe("someone/tidemarx");
      fake.channels.push(channel);
      fake.fetches++;
      if (fake.fetchError) throw fake.fetchError;
      return fake.latest;
    },
    install: async (_repository, version, onLine) => {
      fake.installs.push(version);
      onLine(`下载 ${version} …`);
      onLine("切换到 " + version);
      if (fake.installError) throw fake.installError;
    },
    restart: () => fake.restarts++,
    now: () => new Date("2026-12-18T00:00:00.000Z"),
    restartDelayMs: 0,
    ...overrides,
  });
  return { updater, fake };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

describe("checking", () => {
  it("offers a newer release, and nothing when this one is the latest or newer", async () => {
    const { updater, fake } = setup();
    expect(updater.status()).toMatchObject({ current: "0.1.0", checkedAt: null, available: null, state: { kind: "idle" } });
    expect((await updater.check()).available).toEqual(newer("0.2.0"));
    expect(updater.status().checkedAt).toBe("2026-12-18T00:00:00.000Z");
    fake.latest = newer("0.1.0");
    expect((await updater.check()).available).toBeNull();
    fake.latest = null;
    expect((await updater.check()).available).toBeNull();
  });

  it("offers the release to a release candidate of it", async () => {
    const { updater } = setup({ release: { ...RELEASE, version: "0.2.0-rc3" } });
    expect((await updater.check()).available?.version).toBe("0.2.0");
  });

  it("asks for the channel set in config.env, and offers a newer release candidate on the prerelease channel", async () => {
    const { updater, fake } = setup({ release: { ...RELEASE, version: "0.2.0-rc1" }, channel: "prerelease" });
    fake.latest = newer("0.2.0-rc2");
    const s = await updater.check();
    expect(fake.channels).toEqual(["prerelease"]);
    expect(s).toMatchObject({ channel: "prerelease", available: { version: "0.2.0-rc2" } });
  });

  it("reports a failed check and keeps what it knew", async () => {
    const { updater, fake } = setup();
    await updater.check();
    fake.fetchError = new Error("连不上 GitHub");
    const s = await updater.check();
    expect(s.checkError).toBe("连不上 GitHub");
    expect(s.available?.version).toBe("0.2.0");
    fake.fetchError = null;
    expect((await updater.check()).checkError).toBeNull();
  });

  it("asks GitHub once for checks made at the same time", async () => {
    const { updater, fake } = setup();
    await Promise.all([updater.check(), updater.check(), updater.check()]);
    expect(fake.fetches).toBe(1);
  });

  it("neither checks nor installs in development", async () => {
    const { updater, fake } = setup({ release: undefined });
    expect(await updater.check()).toMatchObject({ current: null, available: null, checkedAt: null });
    expect(fake.fetches).toBe(0);
    expect(() => updater.install("0.2.0")).toThrow(/开发环境/);
  });
});

describe("installing", () => {
  it("installs the latest release, then exits for the service to start it", async () => {
    const { updater, fake } = setup();
    await updater.check();
    expect(updater.install("0.2.0").state).toMatchObject({ kind: "installing", version: "0.2.0" });
    expect(() => updater.install("0.2.0")).toThrow(/正在安装 v0\.2\.0/);
    await updater.settled();
    expect(updater.status().state).toEqual({ kind: "installed", version: "0.2.0", restarting: true });
    expect(fake.installs).toEqual(["0.2.0"]);
    await tick();
    expect(fake.restarts).toBe(1);
    expect(() => updater.install("0.2.0")).toThrow(/已经装好了，服务正在重启/);
  });

  it("only installs when run in the foreground, and says to restart", async () => {
    const { updater, fake } = setup({ supervised: false });
    await updater.check();
    updater.install("0.2.0");
    await updater.settled();
    await tick();
    expect(updater.status().state).toEqual({ kind: "installed", version: "0.2.0", restarting: false });
    expect(fake.restarts).toBe(0);
  });

  it("installs only the latest release it found", async () => {
    const { updater, fake } = setup();
    expect(() => updater.install("0.2.0")).toThrow(/只能更新到查到的最新版本/);
    await updater.check();
    expect(() => updater.install("0.1.5")).toThrow(/只能更新到查到的最新版本 v0\.2\.0/);
    expect(() => updater.install("0.1.0")).toThrow(/只能更新到查到的最新版本/);
    expect(fake.installs).toEqual([]);
  });

  it("shows a failed install with its output and lets it run again", async () => {
    const { updater, fake } = setup();
    await updater.check();
    fake.installError = new Error("安装脚本失败（退出码 1）");
    updater.install("0.2.0");
    await updater.settled();
    expect(updater.status().state).toEqual({ kind: "failed", version: "0.2.0", message: "安装脚本失败（退出码 1）", log: ["下载 0.2.0 …", "切换到 0.2.0"] });
    expect(fake.restarts).toBe(0);
    fake.installError = null;
    updater.install("0.2.0");
    await updater.settled();
    expect(updater.status().state.kind).toBe("installed");
  });
});

describe("running the installer", () => {
  let home: string;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "tidemarx-update-"));
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  /** 假的 install.sh：打印收到的参数和环境，按 code 退出。 */
  const fakeScript = (code: number) => async (_repository: string, _version: string | undefined, dir: string) => {
    const file = path.join(dir, "install.sh");
    fs.writeFileSync(file, `echo "args: $*"\necho "home: $TIDEMARX_HOME color: \${NO_COLOR:-}"\necho "to stderr" >&2\nprintf 'no newline at the end'\nexit ${code}\n`);
    return file;
  };

  it("runs this version's installer without restarting the service, and keeps its output", async () => {
    const paths = homePaths(home);
    const lines: string[] = [];
    await runInstaller(paths, "someone/tidemarx", "0.2.0", (l) => lines.push(l), fakeScript(0));
    // stdout 和 stderr 之间谁先到不一定，只比较各自的顺序。
    expect(lines.filter((l) => l !== "to stderr")).toEqual(["下载 0.2.0 的安装脚本 …", "args: --version 0.2.0 --no-restart", `home: ${home} color: 1`, "no newline at the end"]);
    expect(lines).toContain("to stderr");
    expect(fs.readFileSync(paths.updateLog, "utf8")).toBe(`${lines.join("\n")}\n`);
  });

  it("fails when the installer does, pointing at the log", async () => {
    const paths = homePaths(home);
    await expect(runInstaller(paths, "someone/tidemarx", "0.2.0", () => {}, fakeScript(1))).rejects.toThrow(/退出码 1.*update\.log/);
    await expect(
      runInstaller(paths, "someone/tidemarx", "0.2.0", () => {}, async () => {
        throw new Error("安装脚本的哈希和 SHA256SUMS 对不上");
      }),
    ).rejects.toThrow(/哈希/);
  });
});

describe("GitHub's releases", () => {
  const release = (tag: string, extra = {}) => ({
    tag_name: tag,
    html_url: `https://github.com/someone/tidemarx/releases/tag/${tag}`,
    published_at: "2026-12-01T00:00:00Z",
    body: `## ${tag}`,
    draft: false,
    prerelease: /-rc/.test(tag),
    ...extra,
  });
  const list = (...releases: unknown[]) => async () => ({ status: 200, body: JSON.stringify(releases) });
  // GitHub 按创建时间排，不一定是版本顺序（比如给旧版本补发了一个修复）。
  const releases = list(release("v0.2.0-rc1"), release("v0.1.1"), release("v0.2.0-rc2"), release("v0.1.0"), release("v0.3.0", { draft: true }), release("nightly"));

  it("picks the newest release on each channel", async () => {
    expect(await githubNewestRelease("a/b", "stable", releases)).toEqual({
      version: "0.1.1",
      publishedAt: "2026-12-01T00:00:00Z",
      url: "https://github.com/someone/tidemarx/releases/tag/v0.1.1",
      notes: "## v0.1.1",
    });
    expect((await githubNewestRelease("a/b", "prerelease", releases))?.version).toBe("0.2.0-rc2");
    // 正式版发了以后，预发布渠道也换到它。
    expect((await githubNewestRelease("a/b", "prerelease", list(release("v0.2.0-rc2"), release("v0.2.0"))))?.version).toBe("0.2.0");
  });

  it("asks once, without logging in", async () => {
    let asked = "";
    const get = async (url: string, headers: Record<string, string>) => {
      asked = url;
      expect(headers["User-Agent"]).toBe("tidemarx");
      return { status: 200, body: "[]" };
    };
    expect(await githubNewestRelease("someone/tidemarx", "stable", get)).toBeNull();
    expect(asked).toBe("https://api.github.com/repos/someone/tidemarx/releases?per_page=100");
  });

  it("finds nothing on the stable channel while there are only prereleases", async () => {
    expect(await githubNewestRelease("a/b", "stable", list(release("v0.1.0-rc1"), release("v0.1.0-rc2")))).toBeNull();
    // 标成预发布的，即使版本号像正式版也不算。
    expect(await githubNewestRelease("a/b", "stable", list(release("v0.2.0", { prerelease: true })))).toBeNull();
  });

  it("fails on limits and errors", async () => {
    const reply = (status: number) => async () => ({ status, body: "{}" });
    await expect(githubNewestRelease("a/b", "stable", reply(403))).rejects.toThrow(/限制了查询次数/);
    await expect(githubNewestRelease("a/b", "stable", reply(500))).rejects.toThrow(/500/);
  });
});

describe("routes", () => {
  let db: DB;
  beforeEach(() => {
    db = openDatabase(":memory:");
  });
  afterEach(() => db.close());

  function api(updater = setup().updater) {
    const worker = new FakeWorker();
    const auth = createAuth(db, { secureCookie: "never" });
    const app = new Hono().route("/api", createApi(db, createCollector(db, worker), createProfiles(db, worker), auth, { updater }));
    const cookie = `${auth.cookieName}=${auth.createSession()}`;
    return (path: string, init: RequestInit & { anonymous?: boolean } = {}) => {
      const headers = new Headers(init.headers);
      if (!init.anonymous) headers.set("cookie", cookie);
      return app.request(`/api${path}`, { ...init, headers });
    };
  }
  const json = { "content-type": "application/json", "sec-fetch-site": "same-origin" };

  it("checks and installs from the page, after logging in", async () => {
    const { updater, fake } = setup();
    const request = api(updater);
    expect((await request("/update", { anonymous: true })).status).toBe(401);
    expect(await (await request("/update/check", { method: "POST", headers: json })).json()).toMatchObject({ available: { version: "0.2.0" } });
    const wrong = await request("/update/install", { method: "POST", headers: json, body: JSON.stringify({ version: "9.9.9" }) });
    expect(wrong.status).toBe(409);
    expect(await wrong.json()).toMatchObject({ error: "not-latest" });
    const res = await request("/update/install", { method: "POST", headers: json, body: JSON.stringify({ version: "0.2.0" }) });
    expect(await res.json()).toMatchObject({ state: { kind: "installing", version: "0.2.0" } });
    await updater.settled();
    expect(await (await request("/update")).json()).toMatchObject({ state: { kind: "installed", restarting: true } });
    expect(fake.installs).toEqual(["0.2.0"]);
  });

  it("refuses an install sent from another site", async () => {
    const { updater, fake } = setup();
    await updater.check();
    const res = await api(updater)("/update/install", {
      method: "POST",
      headers: { "content-type": "text/plain", "sec-fetch-site": "cross-site", origin: "https://evil.example" },
      body: JSON.stringify({ version: "0.2.0" }),
    });
    expect(res.status).toBe(403);
    expect(fake.installs).toEqual([]);
  });
});
