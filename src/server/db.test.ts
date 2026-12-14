import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { DEV_VERSION, openDatabase, readSchema, schemaHash } from "./db";

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "x-follower-"));
  file = path.join(dir, "db.sqlite");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const A = "CREATE TABLE a (x);";

it("creates the repo's schema in an empty database and records its version", () => {
  const db = openDatabase(":memory:");
  expect(db.prepare("SELECT version, schema_sha256 FROM data_version").get()).toEqual({ version: DEV_VERSION, schema_sha256: schemaHash(readSchema()) });
  expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'events'").get()).toBeDefined();
  db.close();
});

it("opens a database built from the same schema again", () => {
  openDatabase(file, A).close();
  const db = openDatabase(file, A);
  expect(db.prepare("SELECT COUNT(*) FROM data_version").pluck().get()).toBe(1);
  db.close();
});

it("refuses a database built from a different schema, and says to rebuild it", () => {
  openDatabase(file, A).close();
  expect(() => openDatabase(file, "CREATE TABLE a (x, y);")).toThrow(/schema\.sql 改过.*删掉/);
});

it("ignores line-ending differences in the schema", () => {
  openDatabase(file, "CREATE TABLE a (x);\nCREATE TABLE b (y);\n").close();
  expect(() => openDatabase(file, "CREATE TABLE a (x);\r\nCREATE TABLE b (y);\r\n").close()).not.toThrow();
});

it("refuses a database from an older development build that has no version record", () => {
  const legacy = openDatabase(file, A);
  legacy.exec("DROP TABLE data_version; CREATE TABLE schema_migrations (version)");
  legacy.close();
  expect(() => openDatabase(file, A)).toThrow(/更早的开发版建的/);
});

it("neither reads nor writes data of a version it does not know", () => {
  const db = openDatabase(file, A);
  db.prepare("UPDATE data_version SET version = '0.2.0'").run();
  db.close();
  expect(() => openDatabase(file, A)).toThrow(/0\.2\.0.*不读也不写/);
});

it("leaves an empty database empty when the schema fails", () => {
  expect(() => openDatabase(file, "CREATE TABLE a (x); SELECT * FROM missing;")).toThrow();
  const db = openDatabase(file, A);
  expect(db.prepare("SELECT version FROM data_version").pluck().get()).toBe(DEV_VERSION);
  db.close();
});
