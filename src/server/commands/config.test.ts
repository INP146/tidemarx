import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CONFIG_TEMPLATE, DEFAULT_CONFIG, parseConfig, peekConfig, readConfig } from "./config";

describe("parseConfig", () => {
  it("uses the defaults for the template and for an empty file", () => {
    expect(parseConfig(CONFIG_TEMPLATE)).toEqual(DEFAULT_CONFIG);
    expect(parseConfig("")).toEqual(DEFAULT_CONFIG);
  });

  it("reads PORT and HOST, and lets the environment override them", () => {
    expect(parseConfig("PORT=9000\nHOST = 0.0.0.0\n")).toEqual({ port: 9000, host: "0.0.0.0", updateChannel: "stable" });
    expect(parseConfig("PORT=9000\n", { PORT: "9100" })).toEqual({ port: 9100, host: "127.0.0.1", updateChannel: "stable" });
  });

  it("reads which releases to update to", () => {
    expect(parseConfig("UPDATE_CHANNEL=prerelease\n").updateChannel).toBe("prerelease");
    expect(parseConfig("UPDATE_CHANNEL=stable\n", { UPDATE_CHANNEL: "prerelease" }).updateChannel).toBe("prerelease");
    expect(() => parseConfig("UPDATE_CHANNEL=rc\n")).toThrow(/UPDATE_CHANNEL 应为 stable 或 prerelease/);
  });

  it("reads where to keep pictures and videos, as an absolute path", () => {
    expect(parseConfig("MEDIA_DIR=/Volumes/My Disk/media/\n").mediaDir).toBe("/Volumes/My Disk/media");
    expect(() => parseConfig("MEDIA_DIR=~/media\n")).toThrow(/绝对路径/);
    expect(() => parseConfig("MEDIA_DIR=\n")).toThrow(/绝对路径/);
  });

  it("rejects unknown keys, malformed lines and bad values", () => {
    expect(() => parseConfig("POTR=9000\n")).toThrow(/第 1 行：不认识的键 POTR/);
    expect(() => parseConfig("# ok\nPORT\n")).toThrow(/第 2 行不是“键=值”/);
    expect(() => parseConfig("PORT=http\n")).toThrow(/1–65535/);
    expect(() => parseConfig("PORT=70000\n")).toThrow(/1–65535/);
    expect(() => parseConfig("HOST=\n")).toThrow(/不能为空/);
  });
});

it("writes the template on first read and keeps the user's edits afterwards", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tidemarx-cfg-"));
  try {
    const file = path.join(dir, "config.env");
    expect(readConfig(file, {})).toEqual(DEFAULT_CONFIG);
    expect(fs.readFileSync(file, "utf8")).toBe(CONFIG_TEMPLATE);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    fs.writeFileSync(file, "PORT=9000\n");
    expect(readConfig(file, {})).toEqual({ port: 9000, host: "127.0.0.1", updateChannel: "stable" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it("peeks without writing the template", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tidemarx-cfg-"));
  try {
    const file = path.join(dir, "config.env");
    expect(peekConfig(file, { PORT: "8797" })).toEqual({ port: 8797, host: "127.0.0.1", updateChannel: "stable" });
    expect(fs.existsSync(file)).toBe(false);
    fs.writeFileSync(file, "PORT=8788\n");
    expect(peekConfig(file, {})).toEqual({ port: 8788, host: "127.0.0.1", updateChannel: "stable" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
