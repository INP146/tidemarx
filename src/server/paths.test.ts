import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { homePaths, resolveHome } from "./paths";

describe("resolveHome", () => {
  it("defaults to ~/.x-follower", () => {
    expect(resolveHome({})).toBe(path.join(os.homedir(), ".x-follower"));
    expect(resolveHome({ X_FOLLOWER_HOME: "" })).toBe(path.join(os.homedir(), ".x-follower"));
  });

  it("resolves a relative X_FOLLOWER_HOME against the current directory", () => {
    expect(resolveHome({ X_FOLLOWER_HOME: ".local/try/a" })).toBe(path.join(process.cwd(), ".local/try/a"));
    expect(resolveHome({ X_FOLLOWER_HOME: "/srv/xf" })).toBe("/srv/xf");
  });
});

it("puts everything under the home directory", () => {
  const p = homePaths("/srv/xf");
  expect(p).toEqual({
    home: "/srv/xf",
    db: "/srv/xf/data/x-follower.sqlite",
    workerData: "/srv/xf/data/worker",
    workerSocket: "/srv/xf/run/worker.sock",
    serverSocket: "/srv/xf/run/server.sock",
    logs: "/srv/xf/logs",
    serviceLog: "/srv/xf/logs/server.log",
    config: "/srv/xf/config.env",
    launcher: "/srv/xf/bin/x-follower",
  });
});
