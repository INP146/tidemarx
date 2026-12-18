import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { CHAIN, type Chain, compareDataVersions, currentLabel, isDataVersion, NEXT, stepsFrom } from "./migrations/chain";
import { type DataFiles, migrate } from "./migrations/migrate";
import { SCHEMA_FILE, WORKER_SCHEMA_FILE } from "./paths";

export type DB = Database.Database;
export type { DataFiles };

// 打开网页的数据库，必要时按迁移链升级整个 data/ 目录（规则见 docs/data-versioning.md、docs/architecture.md「数据库版本」）。
//
// 数据版本和结构哈希记在 data_version 表里。打开已有的库时：
// - 版本比这份代码新：不读也不写（不带着数据降级）。
// - 版本相同：结构哈希必须和现在的 schema.sql、worker 的 schema.sql 一致。
// - 版本更旧：只有 tidemarx start 可以升级（migrate），其他命令拒绝，提示先启动新版本的服务。

/** 这份代码的数据布局：迁移链和两份当前的表结构。测试时换成别的。 */
export interface DataLayout {
  chain: Chain;
  /** 网页的库（schema.sql）。 */
  schema: string;
  /** worker.db（collector/src/tidemarx_worker/schema.sql）。 */
  workerSchema: string;
}

export function currentLayout(): DataLayout {
  return { chain: CHAIN, schema: fs.readFileSync(SCHEMA_FILE, "utf8"), workerSchema: fs.readFileSync(WORKER_SCHEMA_FILE, "utf8") };
}

/** 版本记录和升级历史，只在这里建。不放在 schema.sql 里：data_version 记的正是表结构的哈希。 */
const META_TABLES = `CREATE TABLE data_version (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  version       TEXT NOT NULL,   -- 应用版本；开发版是 '<上一版>+next'
  schema_sha256 TEXT NOT NULL,   -- 这个版本的两份表结构的哈希（schemaHash）
  created_at    TEXT NOT NULL
);
CREATE TABLE migration_history (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  from_version TEXT NOT NULL,
  to_version   TEXT NOT NULL,
  migrated_at  TEXT NOT NULL,
  backup       TEXT NOT NULL     -- 升级前的备份目录
)`;

/** 两份表结构合起来的哈希。先把换行统一成 \n，免得 git 在某些系统上转换换行符后误报“结构变了”。 */
export function schemaHash(layout: Pick<DataLayout, "schema" | "workerSchema">): string {
  const normalize = (sql: string) => sql.replace(/\r\n?/g, "\n");
  return createHash("sha256").update(normalize(layout.schema)).update("\0").update(normalize(layout.workerSchema)).digest("hex");
}

/** 库的版本比这份代码旧，要先由 tidemarx start 升级。 */
export class UpgradeRequired extends Error {
  constructor(
    readonly from: string,
    readonly to: string,
  ) {
    super(`数据还是 ${from} 版的，要先由这个版本（${to}）的服务升级：重启后台服务（tidemarx service restart）或者运行 tidemarx start，再执行这条命令。`);
  }
}

export interface OpenOptions {
  /** 版本更旧时就地升级。只有 tidemarx start 在占住单实例锁、带起 worker 之前这样打开。 */
  migrate?: boolean;
  layout?: DataLayout;
  now?: () => Date;
  /** 开始升级之前调用（start 用来打印）。 */
  onMigrating?: (from: string, to: string) => void;
}

/**
 * 打开数据库。files 是 ":memory:" 或单个文件时只能新建或打开同版本的库（测试用）；
 * 要升级时传整个 data/ 的位置（paths.ts 的 db、workerDb、backups）。
 */
export function openDatabase(files: string | DataFiles, options: OpenOptions = {}): DB {
  const { layout = currentLayout(), now = () => new Date() } = options;
  const file = typeof files === "string" ? files : files.db;
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  try {
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
    const current = currentLabel(layout.chain);
    const hash = schemaHash(layout);

    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").pluck().all() as string[];
    if (tables.length === 0) {
      db.transaction(() => {
        db.exec(layout.schema);
        db.exec(META_TABLES);
        db.prepare("INSERT INTO data_version (id, version, schema_sha256, created_at) VALUES (1, ?, ?, ?)").run(current, hash, now().toISOString());
      })();
      return db;
    }

    const unreleased = layout.chain.versions.length === 1 && layout.chain.versions[0] === NEXT;
    // 第一版发布前不做迁移，开发期的数据不保留。
    const rebuildHint =
      file === ":memory:"
        ? ""
        : `第一版发布前不做迁移：确认数据可以丢弃后，停掉服务，删掉 ${file}（连同 -wal、-shm；改的是 worker 的表结构时连同 worker.db），再启动会按当前结构新建。`;
    if (!tables.includes("data_version")) throw new Error(`数据库 ${file} 是更早的开发版建的，没有数据版本记录。${rebuildHint}`);
    const row = db.prepare("SELECT version, schema_sha256 FROM data_version WHERE id = 1").get() as { version: string; schema_sha256: string } | undefined;
    const stored = row?.version ?? "";
    const notOnChain = () => new Error(`数据库 ${file} 的数据版本是 ${stored || "（空）"}，不在这个版本（${current}）的迁移链上，不读也不写。${unreleased ? rebuildHint : ""}`);
    if (!isDataVersion(stored)) throw notOnChain();

    const order = compareDataVersions(stored, current);
    if (order > 0) {
      throw new Error(`数据库 ${file} 是 tidemarx ${stored} 写的，比这个程序（${current}）新。旧版本不能读新版本的数据，不读也不写：请安装 ${stored} 或更新的版本。`);
    }
    if (order === 0) {
      if (row!.schema_sha256 !== hash) {
        if (unreleased) throw new Error(`数据库 ${file} 是用另一份表结构建的（之后 schema.sql 改过）。${rebuildHint}`);
        if (current.endsWith(`+${NEXT}`)) {
          throw new Error(
            `数据库 ${file} 是按开发中的迁移步骤的旧写法升级的（之后表结构或步骤改过）。停掉服务，用 data/backups 里最近的备份换回网页的库和 worker 目录，再启动会按现在的步骤重新升级；或者确认数据可以丢弃后删掉重建。`,
          );
        }
        throw new Error(`数据库 ${file} 的表结构和 ${current} 版的不一致（被手动改过？），不读也不写。`);
      }
      return db;
    }

    const steps = stepsFrom(layout.chain, stored);
    if (!steps) throw notOnChain();
    if (typeof files === "string" || !options.migrate) throw new UpgradeRequired(stored, current);
    options.onMigrating?.(stored, current);
    migrate(db, files, { from: stored, to: current, steps, schemaHash: hash }, now());
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}
