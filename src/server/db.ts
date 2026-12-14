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
 * 打开数据库并应用未执行的迁移。版本记在 SQLite 的 user_version 里。
 * 文件数据库在迁移前先用 VACUUM INTO 备份一份；数据库版本比代码新时拒绝打开（不带数据降级）。
 */
export function openDatabase(file: string, migrations = readMigrations()): DB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  const current = db.pragma("user_version", { simple: true }) as number;
  const latest = migrations.length;
  if (current > latest) {
    db.close();
    throw new Error(`数据库版本 ${current} 比代码支持的 ${latest} 新，请更新程序`);
  }
  const pending = migrations.slice(current);
  if (pending.length === 0) return db;

  if (file !== ":memory:" && current > 0) {
    db.prepare("VACUUM INTO ?").run(`${file}.bak-v${current}-${Date.now()}`);
  }
  for (const m of pending) {
    db.transaction(() => {
      db.exec(m.sql);
      db.pragma(`user_version = ${m.version}`);
    })();
  }
  return db;
}
