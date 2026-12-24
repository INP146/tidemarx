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
    expect(resolveHome({ TIDEMARX_HOME: "/srv/tidemarx" })).toBe("/srv/tidemarx");
  });
});

it("puts everything under the home directory", () => {
  const p = homePaths("/srv/tidemarx");
  expect(p).toEqual({
    home: "/srv/tidemarx",
    db: "/srv/tidemarx/data/tidemarx.sqlite",
    workerData: "/srv/tidemarx/data/worker",
    workerDb: "/srv/tidemarx/data/worker/worker.db",
    media: "/srv/tidemarx/data/media",
    backups: "/srv/tidemarx/data/backups",
    workerSocket: "/srv/tidemarx/run/worker.sock",
    serverSocket: "/srv/tidemarx/run/server.sock",
    logs: "/srv/tidemarx/logs",
    serviceLog: "/srv/tidemarx/logs/server.log",
    updateLog: "/srv/tidemarx/logs/update.log",
    config: "/srv/tidemarx/config.env",
    launcher: "/srv/tidemarx/bin/tidemarx",
  });
});
