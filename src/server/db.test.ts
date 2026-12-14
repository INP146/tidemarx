import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openDatabase, readMigrations } from "./db";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "x-follower-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const m = (version: number, sql: string) => ({ version, name: `${version}`, sql });

it("applies every migration in the repo to an empty database", () => {
  const db = openDatabase(":memory:");
  expect(db.pragma("user_version", { simple: true })).toBe(readMigrations().length);
  db.close();
});

it("applies only pending migrations and backs up the file first", () => {
  const file = path.join(dir, "db.sqlite");
  openDatabase(file, [m(1, "CREATE TABLE a (x);")]).close();
  const db = openDatabase(file, [m(1, "CREATE TABLE a (x);"), m(2, "CREATE TABLE b (y);")]);
  expect(db.pragma("user_version", { simple: true })).toBe(2);
  db.close();
  expect(fs.readdirSync(dir).some((f) => f.startsWith("db.sqlite.bak-v1-"))).toBe(true);
});

it("refuses to open a database newer than the code", () => {
  const file = path.join(dir, "db.sqlite");
  openDatabase(file, [m(1, "CREATE TABLE a (x);"), m(2, "CREATE TABLE b (y);")]).close();
  expect(() => openDatabase(file, [m(1, "CREATE TABLE a (x);")])).toThrow(/比代码支持的 1 新/);
});

it("rolls back a failing migration and leaves the version unchanged", () => {
  const file = path.join(dir, "db.sqlite");
  expect(() => openDatabase(file, [m(1, "CREATE TABLE a (x); SELECT * FROM missing;")])).toThrow();
  const db = openDatabase(file, []);
  expect(db.pragma("user_version", { simple: true })).toBe(0);
  expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'a'").get()).toBeUndefined();
  db.close();
});

it("rejects gaps in migration numbering", () => {
  fs.writeFileSync(path.join(dir, "0001_a.sql"), "");
  fs.writeFileSync(path.join(dir, "0003_c.sql"), "");
  expect(() => readMigrations(dir)).toThrow(/不连续/);
});
