import { describe, expect, it } from "vitest";
import { parseCommand } from "./cli";

describe("parseCommand", () => {
  it("accepts each command", () => {
    expect(parseCommand(["start"])).toEqual({ command: "start" });
    expect(parseCommand(["setup"])).toEqual({ command: "setup", browser: true });
    expect(parseCommand(["setup", "--no-browser"])).toEqual({ command: "setup", browser: false });
    expect(parseCommand(["setup", "--yes"])).toEqual({ error: "setup 不接受参数：--yes" });
    expect(parseCommand(["password"])).toEqual({ command: "password" });
    expect(parseCommand(["status"])).toEqual({ command: "status" });
    expect(parseCommand(["update"])).toEqual({ command: "update" });
    expect(parseCommand(["uninstall"])).toEqual({ command: "uninstall", purge: false, yes: false });
    expect(parseCommand(["uninstall", "--yes", "--purge"])).toEqual({ command: "uninstall", purge: true, yes: true });
    expect(parseCommand(["service", "install"])).toEqual({ command: "service", action: "install", ifInstalled: false });
    expect(parseCommand(["service", "stop"])).toEqual({ command: "service", action: "stop", ifInstalled: false });
    expect(parseCommand(["service", "start"])).toEqual({ command: "service", action: "start", ifInstalled: false });
    expect(parseCommand(["service", "restart", "--if-installed"])).toEqual({ command: "service", action: "restart", ifInstalled: true });
    expect(parseCommand(["update", "--version", "1.2.3"])).toEqual({ command: "update", version: "1.2.3" });
    expect(parseCommand(["update", "--version", "1.2.3-rc1"])).toEqual({ command: "update", version: "1.2.3-rc1" });
  });

  it("shows help", () => {
    for (const arg of ["help", "-h", "--help"]) expect(parseCommand([arg])).toEqual({ help: true });
  });

  it("rejects a missing or unknown command, and extra arguments", () => {
    expect(parseCommand([])).toEqual({ error: "缺少命令。" });
    expect(parseCommand(["stop"])).toEqual({ error: "不认识的命令：stop" });
    expect(parseCommand(["status", "--json"])).toEqual({ error: "status 不接受参数：--json" });
    expect(parseCommand(["uninstall", "--all"])).toEqual({ error: "uninstall 不接受参数：--all" });
    expect(parseCommand(["service"])).toEqual({ error: "service 后面要跟 install、uninstall、start、stop、restart" });
    expect(parseCommand(["service", "install", "--if-installed"])).toEqual({ error: "service install 不接受参数：--if-installed" });
    expect(parseCommand(["service", "stop", "--if-installed"])).toEqual({ error: "service stop 不接受参数：--if-installed" });
    expect(parseCommand(["update", "--version"])).toEqual({ error: "--version 后面要跟一个版本号，如 1.2.3 或 1.2.3-rc1" });
    expect(parseCommand(["update", "--version", "latest"])).toEqual({ error: "--version 后面要跟一个版本号，如 1.2.3 或 1.2.3-rc1" });
  });
});
