import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { homePaths, resolveHome } from "./paths";

describe("resolveHome", () => {
  it("defaults to ~/.tidemarx", () => {
    expect(resolveHome({})).toBe(path.join(os.homedir(), ".tidemarx"));
    expect(resolveHome({ TIDEMARX_HOME: "" })).toBe(path.join(os.homedir(), ".tidemarx"));
  });

  it("resolves a relative TIDEMARX_HOME against the current directory", () => {
    expect(resolveHome({ TIDEMARX_HOME: ".local/try/a" })).toBe(path.join(process.cwd(), ".local/try/a"));
    expect(resolveHome({ TIDEMARX_HOME: "/srv/xf" })).toBe("/srv/xf");
  });
});

it("puts everything under the home directory", () => {
  const p = homePaths("/srv/xf");
  expect(p).toEqual({
    home: "/srv/xf",
    db: "/srv/xf/data/tidemarx.sqlite",
    workerData: "/srv/xf/data/worker",
    workerDb: "/srv/xf/data/worker/worker.db",
    media: "/srv/xf/data/media",
    backups: "/srv/xf/data/backups",
    workerSocket: "/srv/xf/run/worker.sock",
    serverSocket: "/srv/xf/run/server.sock",
    logs: "/srv/xf/logs",
    serviceLog: "/srv/xf/logs/server.log",
    updateLog: "/srv/xf/logs/update.log",
    config: "/srv/xf/config.env",
    launcher: "/srv/xf/bin/tidemarx",
  });
});
