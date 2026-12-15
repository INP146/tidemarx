import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listSync } from "tar";
import { afterEach, expect, it } from "vitest";
import { fillInstaller, githubRepository, packReproducible, type PackFile, sha256 } from "./release";

const tmp: string[] = [];
afterEach(() => {
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const file = (p: string, text: string): PackFile => ({ path: p, data: Buffer.from(text) });
const files = [file("package.json", "{}\n"), file("dist/server/cli.js", "console.log(1)\n"), file("collector/src/a.py", "x = 1\n")];
const when = new Date("2026-01-01T00:00:00Z");

it("packs the same content into identical bytes regardless of order", () => {
  const a = packReproducible(files, "x-follower-1.0.0", when);
  const b = packReproducible([...files].reverse(), "x-follower-1.0.0", when);
  expect(sha256(a)).toBe(sha256(b));
  expect(sha256(packReproducible(files, "x-follower-1.0.0", new Date("2026-01-02T00:00:00Z")))).not.toBe(sha256(a));
});

it("puts everything under one top directory with normalized entries", () => {
  const archive = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "xf-rel-")), "a.tar.gz");
  tmp.push(path.dirname(archive));
  fs.writeFileSync(archive, packReproducible(files.slice(0, 2), "x-follower-1.0.0", when));
  const entries: { path: string; type: string; mode: number; mtime: number | undefined; uid: number | undefined }[] = [];
  listSync({ file: archive, onEntry: (e) => entries.push({ path: e.path, type: e.type, mode: e.mode ?? 0, mtime: e.mtime?.getTime(), uid: e.uid }) });
  expect(entries.map((e) => e.path)).toEqual([
    "x-follower-1.0.0/",
    "x-follower-1.0.0/dist/",
    "x-follower-1.0.0/dist/server/",
    "x-follower-1.0.0/dist/server/cli.js",
    "x-follower-1.0.0/package.json",
  ]);
  expect(entries.map((e) => e.mode & 0o777)).toEqual([0o755, 0o755, 0o755, 0o644, 0o644]);
  expect(entries.filter((e) => e.type === "File").map((e) => e.mtime)).toEqual([when.getTime(), when.getTime()]);
  expect(new Set(entries.map((e) => e.uid ?? 0))).toEqual(new Set([0]));
});

it("reads the GitHub repository from package.json", () => {
  expect(githubRepository("https://github.com/someone/x-follower.git")).toBe("someone/x-follower");
  expect(githubRepository("git+https://github.com/someone/x-follower")).toBe("someone/x-follower");
  expect(() => githubRepository("https://example.com/x.git")).toThrow(/不是 GitHub/);
});

it("fills the version and repository into the installer", () => {
  const filled = fillInstaller(fs.readFileSync(path.join(import.meta.dirname, "install.sh"), "utf8"), "1.2.3", "someone/x-follower");
  expect(filled).toContain('XF_VERSION="1.2.3"');
  expect(filled).toContain('XF_REPOSITORY="someone/x-follower"');
  expect(() => fillInstaller("#!/bin/sh\n", "1.2.3", "someone/x-follower")).toThrow(/找不到/);
});
