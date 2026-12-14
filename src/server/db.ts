import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export type DB = Database.Database;

// 数据库版本（规则见 docs/architecture.md「数据库版本」和 docs/data-versioning.md）。
//
// 第一版发布前没有迁移链：表结构只有 schema.sql 这一份，改了它，开发用的数据库就删掉重建。
// 数据库里记下建库时的结构哈希，对不上就拒绝打开，免得旧结构的库到运行时才出错。
// 第一版发布时照 .local/examples（Readling）改成按应用版本的迁移链：数据版本记应用版本，
// 开发版记 `<上一版>+next`，相邻版本之间一个步骤，已发布版本冻结结构并保存夹具。

const SCHEMA_FILE = path.join(import.meta.dirname, "../../schema.sql");

/** 第一版发布前的数据版本。发布后换成应用版本。 */
export const DEV_VERSION = "dev";

/** 记录这个库的数据版本，只有一行。不放在 schema.sql 里：它记的正是 schema.sql 的哈希。 */
const DATA_VERSION_TABLE = `CREATE TABLE data_version (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  version       TEXT NOT NULL,   -- 第一版发布前是 'dev'
  schema_sha256 TEXT NOT NULL,   -- 建库时 schema.sql 的哈希
  created_at    TEXT NOT NULL
)`;

/** 表结构的哈希。先把换行统一成 \n，免得 git 在某些系统上转换换行符后误报“结构变了”。 */
export function schemaHash(sql: string): string {
  return createHash("sha256").update(sql.replace(/\r\n?/g, "\n")).digest("hex");
}

export function readSchema(file = SCHEMA_FILE): string {
  return fs.readFileSync(file, "utf8");
}

/** 发布前的规矩：开发期的数据不保留，结构变了就删掉重建。 */
const rebuildHint = (file: string) =>
  file === ":memory:" ? "" : `第一版发布前不做迁移：确认数据可以丢弃后，停掉服务，删掉 ${file}（连同 -wal、-shm），再启动会按当前结构新建。`;

/**
 * 打开数据库。空库按 schema.sql 新建并记下数据版本；已有的库必须是用同一份结构建的，否则拒绝打开。
 */
export function openDatabase(file: string, schema = readSchema()): DB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  try {
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");

    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").pluck().all() as string[];
    if (tables.length === 0) {
      db.transaction(() => {
        db.exec(schema);
        db.exec(DATA_VERSION_TABLE);
        db.prepare("INSERT INTO data_version (id, version, schema_sha256, created_at) VALUES (1, ?, ?, ?)").run(
          DEV_VERSION,
          schemaHash(schema),
          new Date().toISOString(),
        );
      })();
      return db;
    }

    if (!tables.includes("data_version")) {
      throw new Error(`数据库 ${file} 是更早的开发版建的，没有数据版本记录。${rebuildHint(file)}`);
    }
    const row = db.prepare("SELECT version, schema_sha256 FROM data_version WHERE id = 1").get() as
      | { version: string; schema_sha256: string }
      | undefined;
    if (row?.version !== DEV_VERSION) {
      // 不带着数据降级：不认识的版本不读也不写。
      throw new Error(`数据库 ${file} 的数据版本是 ${row?.version ?? "（空）"}，当前程序不认识，不读也不写。请换用对应版本的程序。`);
    }
    if (row.schema_sha256 !== schemaHash(schema)) {
      throw new Error(`数据库 ${file} 是用另一份表结构建的（之后 schema.sql 改过）。${rebuildHint(file)}`);
    }
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}
