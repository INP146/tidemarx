import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type DB, migrationHash, openDatabase, readMigrations } from "./db";

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "x-follower-"));
  file = path.join(dir, "db.sqlite");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const m = (version: number, sql: string) => ({ version, name: `000${version}_m.sql`, sql });
const A = m(1, "CREATE TABLE a (x);");
const B = m(2, "CREATE TABLE b (y);");
const appliedVersions = (db: DB) => db.prepare("SELECT version FROM schema_migrations").pluck().all();

it("applies every migration in the repo to an empty database", () => {
  const db = openDatabase(":memory:");
  expect(appliedVersions(db)).toHaveLength(readMigrations().length);
  db.close();
});

it("applies only pending migrations and backs up the file first", () => {
  openDatabase(file, [A]).close();
  const db = openDatabase(file, [A, B]);
  expect(appliedVersions(db)).toEqual([1, 2]);
  db.close();
  expect(fs.readdirSync(dir).some((f) => f.startsWith("db.sqlite.bak-v1-"))).toBe(true);
});

it("opens again without changes when nothing is pending", () => {
  openDatabase(file, [A, B]).close();
  const db = openDatabase(file, [A, B]);
  expect(appliedVersions(db)).toEqual([1, 2]);
  db.close();
  expect(fs.readdirSync(dir).some((f) => f.includes(".bak-"))).toBe(false);
});

it("refuses to open a database newer than the code", () => {
  openDatabase(file, [A, B]).close();
  expect(() => openDatabase(file, [A])).toThrow(/请更新程序/);
});

it("refuses to open when an applied migration was edited afterwards", () => {
  openDatabase(file, [A, B]).close();
  expect(() => openDatabase(file, [A, m(2, "CREATE TABLE b (y, z);")])).toThrow(/0002_m\.sql 在执行过之后被改过/);
});

it("ignores line-ending differences in migration files", () => {
  openDatabase(file, [m(1, "CREATE TABLE a (x);\nCREATE TABLE b (y);\n")]).close();
  expect(() => openDatabase(file, [m(1, "CREATE TABLE a (x);\r\nCREATE TABLE b (y);\r\n")]).close()).not.toThrow();
  expect(migrationHash("a\r\nb")).toBe(migrationHash("a\nb"));
});

it("refuses a database that has tables but no migration records", () => {
  const raw = openDatabase(file, []);
  raw.exec("CREATE TABLE legacy (x)");
  raw.close();
  expect(() => openDatabase(file, [A])).toThrow(/已有表（legacy）/);
});

it("rolls back a failing migration and records nothing", () => {
  expect(() => openDatabase(file, [m(1, "CREATE TABLE a (x); SELECT * FROM missing;")])).toThrow();
  const db = openDatabase(file, []);
  expect(appliedVersions(db)).toEqual([]);
  expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'a'").get()).toBeUndefined();
  db.close();
});

it("rejects gaps in migration numbering", () => {
  fs.writeFileSync(path.join(dir, "0001_a.sql"), "");
  fs.writeFileSync(path.join(dir, "0003_c.sql"), "");
  expect(() => readMigrations(dir)).toThrow(/不连续/);
});
