import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { ServerStatus } from "./control";
import { homePaths, type Paths } from "../paths";
import type { ServiceManager } from "./service";
import { looksLikeHome, uninstall, type UninstallDeps } from "./uninstall";

let user: string;
let paths: Paths;
let logs: string[];
let serviceState: { installed: boolean; uninstalled: number };

/** 一个装好的家目录：代码、运行时、数据、日志、配置，以及 ~/.local/bin 里的链接。 */
beforeEach(() => {
  user = fs.mkdtempSync(path.join(os.tmpdir(), "tidemarx-un-"));
  paths = homePaths(path.join(user, ".tidemarx"));
  for (const d of ["versions/1.0.0", "bin", "tools/node", "cache", "run", "data/worker", "logs"]) fs.mkdirSync(path.join(paths.home, d), { recursive: true });
  fs.symlinkSync("versions/1.0.0", path.join(paths.home, "current"));
  fs.writeFileSync(paths.launcher, "#!/bin/sh\n");
  fs.writeFileSync(paths.db, "db");
  fs.writeFileSync(paths.config, "PORT=9000\n");
  fs.mkdirSync(path.join(user, ".local", "bin"), { recursive: true });
  fs.symlinkSync(paths.launcher, path.join(user, ".local", "bin", "tidemarx"));
  logs = [];
  serviceState = { installed: false, uninstalled: 0 };
});
afterEach(() => {
  fs.rmSync(user, { recursive: true, force: true });
});

function deps(extra: Partial<UninstallDeps> = {}): UninstallDeps {
  const service = (): ServiceManager => ({
    kind: "launchd",
    name: "tidemarx",
    file: "/dev/null",
    installed: () => serviceState.installed,
    install: () => {},
    stop: () => {},
    restart: () => {},
    uninstall: () => {
      serviceState.uninstalled++;
      serviceState.installed = false;
    },
  });
  return { isRelease: true, userHome: user, isTTY: false, running: async () => undefined, service, log: (m) => logs.push(m), ...extra };
}

const exists = (rel: string) => fs.existsSync(path.join(paths.home, rel));

it("removes the program and keeps data, logs and config", async () => {
  serviceState.installed = true;
  expect(await uninstall(paths, { purge: false, yes: false }, deps())).toBe(0);
  expect(serviceState.uninstalled).toBe(1);
  for (const gone of ["current", "versions", "bin", "tools", "cache", "run"]) expect(exists(gone)).toBe(false);
  expect(fs.readFileSync(paths.db, "utf8")).toBe("db");
  expect(exists("logs")).toBe(true);
  expect(fs.readFileSync(paths.config, "utf8")).toBe("PORT=9000\n");
  expect(fs.existsSync(path.join(user, ".local", "bin", "tidemarx"))).toBe(false);
});

it("leaves a ~/.local/bin/tidemarx that belongs to something else", async () => {
  const link = path.join(user, ".local", "bin", "tidemarx");
  fs.rmSync(link);
  fs.symlinkSync("/opt/other/tidemarx", link);
  await uninstall(paths, { purge: false, yes: false }, deps());
  expect(fs.readlinkSync(link)).toBe("/opt/other/tidemarx");
});

it("purges the whole home only with confirmation", async () => {
  expect(await uninstall(paths, { purge: true, yes: false }, deps())).toBe(1); // 不是终端，又没有 --yes
  expect(exists("data")).toBe(true);
  expect(await uninstall(paths, { purge: true, yes: false }, deps({ isTTY: true, ask: async () => "y" }))).toBe(1);
  expect(exists("data")).toBe(true);
  expect(await uninstall(paths, { purge: true, yes: false }, deps({ isTTY: true, ask: async () => "purge\n" }))).toBe(0);
  expect(fs.existsSync(paths.home)).toBe(false);
});

it("leaves pictures and videos kept outside the home, and says where they are", async () => {
  const outside = path.join(paths.home, "..", "elsewhere");
  fs.mkdirSync(outside);
  fs.writeFileSync(paths.config, `MEDIA_DIR=${outside}\n`);
  const said: string[] = [];
  expect(await uninstall(paths, { purge: true, yes: true }, deps({ log: (m) => said.push(m) }))).toBe(0);
  expect(fs.existsSync(outside)).toBe(true);
  expect(said.join("\n")).toContain(path.resolve(outside));
});

it("purges with --yes when not in a terminal", async () => {
  expect(await uninstall(paths, { purge: true, yes: true }, deps())).toBe(0);
  expect(fs.existsSync(paths.home)).toBe(false);
});

it("refuses while the server runs in the foreground", async () => {
  const running = async (): Promise<ServerStatus> => ({ pid: 42, url: "", home: paths.home, startedAt: "", workerReady: true, version: "1.0.0", codeRoot: "" });
  expect(await uninstall(paths, { purge: false, yes: false }, deps({ running }))).toBe(1);
  expect(exists("versions")).toBe(true);
});

it("refuses a directory that is not an tidemarx home, and a development checkout", async () => {
  expect(looksLikeHome(user, user)).toBe(false); // 用户主目录
  expect(looksLikeHome("/", user)).toBe(false);
  const other = path.join(user, "documents");
  fs.mkdirSync(other);
  expect(await uninstall(homePaths(other), { purge: true, yes: true }, deps())).toBe(1);
  expect(fs.existsSync(other)).toBe(true);
  expect(await uninstall(paths, { purge: true, yes: true }, deps({ isRelease: false }))).toBe(1);
  expect(fs.existsSync(paths.home)).toBe(true);
});
