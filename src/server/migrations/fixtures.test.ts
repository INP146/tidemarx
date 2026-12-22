import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { currentLayout, openDatabase } from "../db";
import { CHAIN, currentLabel } from "./chain";
import { versionsWithFixtures } from "./fixtureVersions";
import {
  comparableFacts,
  dataFiles,
  describeSchema,
  type Facts,
  FACTS_FILE,
  FIXTURE_DB,
  FIXTURES_DIR,
  readFacts,
  WORKER_DIR,
  WORKER_LOGINS_FILE,
  writeFixture,
} from "./testing/fixture";

// 兜底检查（docs/data-versioning.md）：每个已发布版本的真实数据都能升级到当前版本，
// 升级后的结构和按当前表结构新建的一致，现行代码读出来的和当时记下的一样。

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tidemarx-fixture-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

// 刚 prepare 完、还没 post-release 时，末尾的版本还没有夹具，它就是这份代码，由下面现写的一份核对。
const settled = versionsWithFixtures(CHAIN.versions);

/** 按当前的两份表结构新建的库，作为比较的基准。 */
function freshSchemas() {
  const files = dataFiles(path.join(tmp, "fresh"));
  openDatabase(files).close();
  fs.mkdirSync(path.dirname(files.workerDb), { recursive: true });
  const worker = new Database(files.workerDb);
  worker.exec(currentLayout().workerSchema);
  worker.close();
  return files;
}

function schemaOf(file: string) {
  const db = new Database(file, { readonly: true });
  try {
    return describeSchema(db);
  } finally {
    db.close();
  }
}

/** 把一份夹具复制到临时的 data/ 里，用现行代码升级并核对。 */
async function upgradeAndVerify(fixtureDir: string, version: string) {
  const dataDir = path.join(tmp, "data");
  fs.cpSync(fixtureDir, dataDir, { recursive: true });
  const files = dataFiles(dataDir);
  const db = openDatabase(files, { migrate: true });
  try {
    expect(db.prepare("SELECT version FROM data_version").pluck().get()).toBe(currentLabel());
    const facts = JSON.parse(fs.readFileSync(path.join(fixtureDir, FACTS_FILE), "utf8")) as Facts;
    const [expected, actual] = comparableFacts(version, facts, await readFacts(db));
    expect(actual).toEqual(expected);
  } finally {
    db.close();
  }
  const fresh = freshSchemas();
  expect(schemaOf(files.db)).toEqual(schemaOf(fresh.db));
  if (fs.existsSync(files.workerDb)) {
    expect(schemaOf(files.workerDb)).toEqual(schemaOf(fresh.workerDb));
    const logins = JSON.parse(fs.readFileSync(path.join(fixtureDir, WORKER_LOGINS_FILE), "utf8")) as Record<string, string>[];
    const worker = new Database(files.workerDb, { readonly: true });
    try {
      const rows = worker.prepare("SELECT user_id, pool, username, display_name FROM logins ORDER BY user_id").all();
      expect(rows).toEqual(logins.map(({ user_id, pool, username, display_name }) => ({ user_id, pool, username, display_name })));
    } finally {
      worker.close();
    }
  }
}

it("keeps a fixture for every settled released version", () => {
  for (const version of settled) {
    const dir = path.join(FIXTURES_DIR, version);
    for (const file of [FIXTURE_DB, FACTS_FILE, WORKER_LOGINS_FILE, path.join(WORKER_DIR, "worker.db")]) {
      expect(fs.existsSync(path.join(dir, file)), `${version}/${file}`).toBe(true);
    }
  }
});

for (const version of settled) {
  it(`upgrades the data of ${version} to this version`, async () => {
    await upgradeAndVerify(path.join(FIXTURES_DIR, version), version);
  });
}

// 还没有收尾的已发布版本时上面一个也不跑；用这份代码现写一份，确认生成和核对本身是对的（升级是空的）。
it("verifies a fixture written by this code", async () => {
  const dir = path.join(tmp, "fixture");
  await writeFixture(dir);
  // worker 那半由 pytest 写（collector/tests/test_fixture.py）；这里按当前的表结构建一个，登记一个号。
  fs.mkdirSync(path.join(dir, WORKER_DIR));
  const worker = new Database(path.join(dir, WORKER_DIR, "worker.db"));
  worker.exec(currentLayout().workerSchema);
  const login = { user_id: "1800000000000000900", pool: "alt", username: "fixture_alt", display_name: "Fixture Alt", added_at: "2026-03-01T00:00:00+00:00" };
  worker.prepare("INSERT INTO logins VALUES (@user_id, @pool, @username, @display_name, @added_at)").run(login);
  worker.close();
  fs.writeFileSync(path.join(dir, WORKER_LOGINS_FILE), JSON.stringify([login]));

  const facts = JSON.parse(fs.readFileSync(path.join(dir, FACTS_FILE), "utf8")) as Facts;
  // 夹具覆盖到了想覆盖的情况：取关后又关注、两种来源、试跑和定时采集、成功和失败、密码能用。
  expect(facts.passwordWorks).toBe(true);
  expect(facts.timeZone).toBe("Asia/Tokyo");
  const me = facts.accounts.find((a) => a.username === "fixture_me")!;
  expect(me.snapshots.some((s) => s.follower.refollowed.length > 0)).toBe(true);
  expect(new Set(facts.accounts.flatMap((a) => a.snapshots.map((s) => s.source)))).toEqual(new Set(["archive", "graphql"]));
  expect(facts.runs.map((r) => `${r.purpose}:${r.status}`).sort()).toEqual(["scheduled:failed", "scheduled:ok", "scheduled:partial", "trial:ok"]);
  expect(facts.autoCollect.map((a) => `${a.phase}:${a.lastRun}`).sort()).toEqual(["off:null", "on:failed"]);
  expect(facts.profiles.every(Boolean)).toBe(true);
  // 每张表都有数据，以后的迁移步骤才能在真实形状的数据上跑到。
  const db = new Database(path.join(dir, FIXTURE_DB), { readonly: true });
  const tables = describeSchema(db).flatMap((o) => ("table" in o ? [o.table] : []));
  expect(tables.length).toBeGreaterThan(5);
  for (const table of tables) expect(db.prepare(`SELECT COUNT(*) FROM "${table}"`).pluck().get(), table).toBeGreaterThan(0);
  db.close();

  await upgradeAndVerify(dir, currentLabel());
});

it("notices data that an upgrade lost", async () => {
  const dir = path.join(tmp, "fixture");
  await writeFixture(dir);
  const db = new Database(path.join(dir, FIXTURE_DB));
  db.exec("DELETE FROM profiles WHERE user_id = (SELECT user_id FROM handle_observations WHERE username = 'fixture_follower')");
  db.close();
  await expect(upgradeAndVerify(dir, currentLabel())).rejects.toThrow();
});

it("notices a structure that differs from a fresh database", () => {
  const a = new Database(":memory:");
  const b = new Database(":memory:");
  a.exec("CREATE TABLE t (x TEXT NOT NULL); CREATE INDEX t_x ON t (x);");
  b.exec("CREATE TABLE t (x TEXT); CREATE INDEX t_x ON t (x);");
  expect(describeSchema(a)).not.toEqual(describeSchema(b));
  // ALTER TABLE 加的列和直接新建的一样。
  const c = new Database(":memory:");
  const d = new Database(":memory:");
  c.exec("CREATE TABLE t (x TEXT NOT NULL); ALTER TABLE t ADD COLUMN y INTEGER DEFAULT 0; CREATE INDEX t_x ON t (x);");
  d.exec("CREATE TABLE t (x TEXT NOT NULL, y INTEGER DEFAULT 0);\nCREATE INDEX t_x ON t (x);");
  expect(describeSchema(c)).toEqual(describeSchema(d));
  for (const db of [a, b, c, d]) db.close();
});

// post-release 在 tag 上设 TIDEMARX_WRITE_FIXTURE=<目录> 运行这一条，写出这个版本的夹具（worker 那半由 pytest 写）。
it.runIf(process.env.TIDEMARX_WRITE_FIXTURE)("writes this version's fixture when asked", async () => {
  await writeFixture(process.env.TIDEMARX_WRITE_FIXTURE!);
});
