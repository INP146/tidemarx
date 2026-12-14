import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export type DB = Database.Database;

const MIGRATIONS_DIR = path.join(import.meta.dirname, "../../migrations");
const MIGRATION_FILE = /^(\d{4})_[a-z0-9_]+\.sql$/;

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** 迁移内容的哈希。先把换行统一成 \n，免得 git 在某些系统上转换换行符后误报“被改过”。 */
export function migrationHash(sql: string): string {
  return createHash("sha256").update(sql.replace(/\r\n?/g, "\n")).digest("hex");
}

/** 读 migrations/ 下的 SQL 文件。编号必须从 1 开始连续，否则直接报错，不猜测。 */
export function readMigrations(dir = MIGRATIONS_DIR): Migration[] {
  const migrations = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .map((name) => {
      const m = MIGRATION_FILE.exec(name);
      if (!m) throw new Error(`迁移文件名不合规：${name}（应为 0001_xxx.sql）`);
      return { version: Number(m[1]), name, sql: fs.readFileSync(path.join(dir, name), "utf8") };
    })
    .sort((a, b) => a.version - b.version);
  migrations.forEach((m, i) => {
    if (m.version !== i + 1) throw new Error(`迁移编号不连续：期望 ${i + 1}，实际 ${m.name}`);
  });
  return migrations;
}

/**
 * 打开数据库并应用未执行的迁移。
 * - 执行过哪些迁移只记在 schema_migrations 表里（版本、文件名、内容哈希）。
 * - 已执行的迁移文件内容变了（哈希对不上）就拒绝打开：数据库不会重跑它，表结构会和代码对不上。
 * - 数据库里的迁移比代码多（旧代码打开新数据）就拒绝打开，不带着数据降级。
 * - 文件数据库在执行新迁移前先用 VACUUM INTO 备份。
 */
export function openDatabase(file: string, migrations = readMigrations()): DB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  try {
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version    INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      sha256     TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )`);

    const applied = db
      .prepare("SELECT version, name, sha256 FROM schema_migrations ORDER BY version")
      .all() as { version: number; name: string; sha256: string }[];
    if (applied.length === 0) {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('schema_migrations', 'sqlite_sequence')")
        .pluck()
        .all() as string[];
      if (tables.length > 0) {
        throw new Error(
          `数据库 ${file} 里已有表（${tables.join("、")}），却没有迁移记录，可能是早期开发版本建的。确认数据可以丢弃后删掉它重建。`,
        );
      }
    }
    if (applied.length > migrations.length) {
      throw new Error(
        `数据库已执行到迁移 ${applied.at(-1)!.name}，比代码里的 ${migrations.length} 个迁移新，请更新程序`,
      );
    }
    applied.forEach((row, i) => {
      const m = migrations[i]!;
      if (row.version !== m.version || row.sha256 !== migrationHash(m.sql)) {
        throw new Error(
          `迁移 ${m.name} 在执行过之后被改过（数据库里记录的是 ${row.name}，哈希不一致），` +
            `数据库的表结构和代码对不上。开发期间：删掉数据库文件 ${file} 重建；` +
            `已发布后：恢复原文件，改动写成新的迁移。`,
        );
      }
    });

    const pending = migrations.slice(applied.length);
    if (pending.length > 0 && file !== ":memory:" && applied.length > 0) {
      db.prepare("VACUUM INTO ?").run(`${file}.bak-v${applied.length}-${Date.now()}`);
    }
    const record = db.prepare("INSERT INTO schema_migrations (version, name, sha256, applied_at) VALUES (?, ?, ?, ?)");
    for (const m of pending) {
      db.transaction(() => {
        db.exec(m.sql);
        record.run(m.version, m.name, migrationHash(m.sql), new Date().toISOString());
      })();
    }
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}
