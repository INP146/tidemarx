import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { currentLayout, type DataFiles, type DataLayout, openDatabase, schemaHash, UpgradeRequired } from "./db";
import { CHAIN, currentLabel, NEXT, type Step } from "./migrations/chain";

let dir: string;
let files: DataFiles;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tidemarx-"));
  files = { db: path.join(dir, "data", "tidemarx.sqlite"), workerDb: path.join(dir, "data", "worker", "worker.db"), backups: path.join(dir, "data", "backups") };
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const A = "CREATE TABLE a (x);";
const W = "CREATE TABLE IF NOT EXISTS logins (user_id TEXT PRIMARY KEY);";
const layout = (versions: string[], steps: Step[] = [], schema = A, workerSchema = W): DataLayout => ({ chain: { versions, steps }, schema, workerSchema });
const unreleased = layout([NEXT]);
const at = (iso: string) => () => new Date(iso);

const versionOf = (file = files.db) => {
  const db = new Database(file, { readonly: true });
  try {
    return db.prepare("SELECT version FROM data_version").pluck().get();
  } finally {
    db.close();
  }
};
const columns = (file: string, table: string) => {
  const db = new Database(file, { readonly: true });
  try {
    return (db.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);
  } finally {
    db.close();
  }
};
/** worker 按它的表结构建 worker.db，并添加一个采集账号（worker 由 Python 建库，这里照做）。 */
const makeWorker = (sql = W, extra = "INSERT INTO logins (user_id) VALUES ('1800000000000000001')") => {
  fs.mkdirSync(path.dirname(files.workerDb), { recursive: true });
  const db = new Database(files.workerDb);
  db.exec(sql);
  db.exec(extra);
  db.close();
};
const create = (l: DataLayout) => openDatabase(files, { layout: l }).close();

it("creates the repo's schema in an empty database and records its version", () => {
  const db = openDatabase(":memory:");
  expect(db.prepare("SELECT version, schema_sha256 FROM data_version").get()).toEqual({ version: currentLabel(CHAIN), schema_sha256: schemaHash(currentLayout()) });
  expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'follow_events'").get()).toBeDefined();
  db.close();
});

it("opens a database of the same version and structure again", () => {
  create(unreleased);
  expect(versionOf()).toBe("0.0.0+next");
  const db = openDatabase(files, { layout: unreleased });
  expect(db.prepare("SELECT COUNT(*) FROM data_version").pluck().get()).toBe(1);
  db.close();
});

it("asks to rebuild before the first release when either schema changed", () => {
  create(unreleased);
  expect(() => openDatabase(files, { layout: layout([NEXT], [], "CREATE TABLE a (x, y);") })).toThrow(/schema\.sql 改过.*删掉/);
  expect(() => openDatabase(files, { layout: layout([NEXT], [], A, "CREATE TABLE logins (user_id, pool);") })).toThrow(/worker\.db/);
});

it("ignores line-ending differences in the schema", () => {
  create(layout([NEXT], [], "CREATE TABLE a (x);\nCREATE TABLE b (y);\n"));
  expect(() => openDatabase(files, { layout: layout([NEXT], [], "CREATE TABLE a (x);\r\nCREATE TABLE b (y);\r\n") }).close()).not.toThrow();
});

it("refuses a database from an older development build", () => {
  create(unreleased);
  const db = new Database(files.db);
  db.exec("DROP TABLE data_version");
  db.close();
  expect(() => openDatabase(files, { layout: unreleased })).toThrow(/更早的开发版建的/);
  fs.rmSync(path.dirname(files.db), { recursive: true });
  create(unreleased);
  new Database(files.db).exec("UPDATE data_version SET version = 'dev'");
  expect(() => openDatabase(files, { layout: unreleased })).toThrow(/dev，不在这个版本（0\.0\.0\+next）的迁移链上.*删掉/);
});

it("neither reads nor writes data of a newer version", () => {
  const step = (from: string, to: string): Step => ({ from, to, up: () => {} });
  create(layout(["0.1.0", "0.2.0"], [step("0.1.0", "0.2.0")]));
  expect(() => openDatabase(files, { layout: layout(["0.1.0", NEXT], [step("0.1.0", NEXT)]), migrate: true })).toThrow(/0\.2\.0 写的，比这个程序（0\.1\.0\+next）新/);
  expect(versionOf()).toBe("0.2.0");
  // 开发版的数据也比它的上一个正式版新。
  fs.rmSync(path.dirname(files.db), { recursive: true });
  create(layout(["0.1.0", NEXT], [step("0.1.0", NEXT)]));
  expect(() => openDatabase(files, { layout: layout(["0.1.0"]), migrate: true })).toThrow(/0\.1\.0\+next 写的/);
});

it("refuses a released version whose structure was changed by hand", () => {
  create(layout(["0.1.0"]));
  expect(() => openDatabase(files, { layout: layout(["0.1.0"], [], "CREATE TABLE a (x, y);") })).toThrow(/和 0\.1\.0 版的不一致/);
});

// ---- 升级 ----

const A2 = "CREATE TABLE a (x, y DEFAULT 0);";
const W2 = "CREATE TABLE IF NOT EXISTS logins (user_id TEXT PRIMARY KEY, pool TEXT);";
const addColumns: Step = {
  from: "0.1.0",
  to: NEXT,
  up: ({ db, hasWorker }) => {
    db.exec("ALTER TABLE a ADD COLUMN y DEFAULT 0");
    if (hasWorker) db.exec("ALTER TABLE worker.logins ADD COLUMN pool TEXT");
  },
};
const v1 = layout(["0.1.0"]);
const v2 = layout(["0.1.0", NEXT], [addColumns], A2, W2);

it("leaves an old database alone unless asked to upgrade it", () => {
  create(v1);
  expect(() => openDatabase(files, { layout: v2 })).toThrow(UpgradeRequired);
  expect(() => openDatabase(files.db, { layout: v2, migrate: true })).toThrow(/tidemarx service restart/);
  expect(versionOf()).toBe("0.1.0");
});

it("backs up, then upgrades the web and worker databases in one go", () => {
  create(v1);
  makeWorker();
  fs.writeFileSync(path.join(path.dirname(files.workerDb), "accounts-alt.db"), "");
  const seen: string[] = [];
  const db = openDatabase(files, { layout: v2, migrate: true, now: at("2026-12-18T10:20:30.456Z"), onMigrating: (from, to) => seen.push(`${from}→${to}`) });
  expect(seen).toEqual(["0.1.0→0.1.0+next"]);
  expect(db.prepare("SELECT version, schema_sha256 FROM data_version").get()).toEqual({ version: "0.1.0+next", schema_sha256: schemaHash(v2) });
  expect(db.prepare("SELECT from_version, to_version, migrated_at FROM migration_history").all()).toEqual([
    { from_version: "0.1.0", to_version: "0.1.0+next", migrated_at: "2026-12-18T10:20:30.456Z" },
  ]);
  expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
  expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
  expect(db.prepare("PRAGMA database_list").all()).toHaveLength(1);
  db.close();
  expect(columns(files.db, "a")).toEqual(["x", "y"]);
  expect(columns(files.workerDb, "logins")).toEqual(["user_id", "pool"]);

  const backup = path.join(files.backups, "0.1.0-20261218T102030.456Z");
  expect(fs.readdirSync(backup).sort()).toEqual(["tidemarx.sqlite", "worker"]);
  expect(fs.readdirSync(path.join(backup, "worker")).sort()).toEqual(["accounts-alt.db", "worker.db"]);
  expect(versionOf(path.join(backup, "tidemarx.sqlite"))).toBe("0.1.0");
  expect(columns(path.join(backup, "worker", "worker.db"), "logins")).toEqual(["user_id"]);
  // 再打开就是同一个版本，不再升级。
  openDatabase(files, { layout: v2 }).close();
});

it("upgrades without worker.db, which the worker then creates in the current shape", () => {
  create(v1);
  openDatabase(files, { layout: v2, migrate: true }).close();
  expect(columns(files.db, "a")).toEqual(["x", "y"]);
  expect(fs.existsSync(files.workerDb)).toBe(false);
});

it("runs every step in order across several releases", () => {
  const order: string[] = [];
  const s = (from: string, to: string): Step => ({ from, to, up: ({ db }) => (order.push(to), db.exec(`CREATE TABLE "t${order.length}" (x)`)) });
  create(v1);
  const chain = ["0.1.0", "0.2.0-rc1", "0.2.0", NEXT];
  openDatabase(files, { layout: layout(chain, [s("0.1.0", "0.2.0-rc1"), s("0.2.0-rc1", "0.2.0"), s("0.2.0", NEXT)]), migrate: true }).close();
  expect(order).toEqual(["0.2.0-rc1", "0.2.0", NEXT]);
  expect(versionOf()).toBe("0.2.0+next");
});

it("relabels development data when its version is released", () => {
  create(unreleased);
  openDatabase(files, { layout: layout(["0.1.0"]), migrate: true }).close();
  expect(versionOf()).toBe("0.1.0");
});

it("changes nothing when a step fails, and drops that attempt's backup", () => {
  create(v1);
  makeWorker();
  const failing: Step = {
    ...addColumns,
    up: (context) => {
      addColumns.up(context);
      throw new Error("步骤写错了");
    },
  };
  expect(() => openDatabase(files, { layout: layout(["0.1.0", NEXT], [failing], A2, W2), migrate: true })).toThrow(/步骤写错了.*数据没有改动/);
  expect(versionOf()).toBe("0.1.0");
  expect(columns(files.db, "a")).toEqual(["x"]);
  expect(columns(files.workerDb, "logins")).toEqual(["user_id"]);
  expect(fs.readdirSync(files.backups)).toEqual([]);
  // 修好以后照常升级（马上重试也行：和失败那次同一秒）。
  openDatabase(files, { layout: v2, migrate: true }).close();
  expect(versionOf()).toBe("0.1.0+next");
});

it("refuses a step that leaves broken references", () => {
  const parent = "CREATE TABLE p (id INTEGER PRIMARY KEY); CREATE TABLE c (p INTEGER REFERENCES p(id));";
  create(layout(["0.1.0"], [], parent));
  const db = new Database(files.db);
  db.exec("INSERT INTO p VALUES (1); INSERT INTO c VALUES (1);");
  db.close();
  const dropParents: Step = { from: "0.1.0", to: NEXT, up: ({ db }) => db.exec("DELETE FROM p") };
  expect(() => openDatabase(files, { layout: layout(["0.1.0", NEXT], [dropParents], parent), migrate: true })).toThrow(/外键引用不到/);
  expect(versionOf()).toBe("0.1.0");
});

it("keeps only the backup of the latest successful upgrade", () => {
  const noop = (from: string, to: string): Step => ({ from, to, up: () => {} });
  create(v1);
  openDatabase(files, { layout: layout(["0.1.0", "0.2.0"], [noop("0.1.0", "0.2.0")]), migrate: true, now: at("2026-12-01T00:00:00Z") }).close();
  openDatabase(files, { layout: layout(["0.1.0", "0.2.0", NEXT], [noop("0.1.0", "0.2.0"), noop("0.2.0", NEXT)]), migrate: true, now: at("2026-12-02T00:00:00Z") }).close();
  expect(fs.readdirSync(files.backups)).toEqual(["0.2.0-20261202T000000.000Z"]);
});

it("refuses development data migrated by an older version of the step in development", () => {
  create(v1);
  openDatabase(files, { layout: v2, migrate: true }).close();
  expect(() => openDatabase(files, { layout: layout(["0.1.0", NEXT], [addColumns], "CREATE TABLE a (x, y DEFAULT 1);", W2) })).toThrow(/开发中的迁移步骤的旧写法.*data\/backups/);
});

it("waits for another process that has the database open", () => {
  create(v1);
  makeWorker();
  const other = new Database(files.db);
  other.prepare("SELECT * FROM a").all();
  try {
    expect(() => openDatabase(files, { layout: v2, migrate: true })).toThrow(/正被别的进程打开.*数据没有改动/);
  } finally {
    other.close();
  }
  expect(versionOf()).toBe("0.1.0");
  expect(fs.readdirSync(files.backups)).toEqual([]);
  openDatabase(files, { layout: v2, migrate: true }).close();
  expect(columns(files.workerDb, "logins")).toEqual(["user_id", "pool"]);
});
