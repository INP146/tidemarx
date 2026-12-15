import { describe, expect, it } from "vitest";
import { parseCommand } from "./cli";

describe("parseCommand", () => {
  it("accepts each command", () => {
    expect(parseCommand(["start"])).toEqual({ command: "start" });
    expect(parseCommand(["password"])).toEqual({ command: "password" });
    expect(parseCommand(["status"])).toEqual({ command: "status" });
  });

  it("shows help", () => {
    for (const arg of ["help", "-h", "--help"]) expect(parseCommand([arg])).toEqual({ help: true });
  });

  it("rejects a missing or unknown command, and extra arguments", () => {
    expect(parseCommand([])).toEqual({ error: "缺少命令。" });
    expect(parseCommand(["stop"])).toEqual({ error: "不认识的命令：stop" });
    expect(parseCommand(["status", "--json"])).toEqual({ error: "status 不接受参数：--json" });
  });
});
