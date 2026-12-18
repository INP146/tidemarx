// 升级数据：把 data/ 目录从库里记的版本带到这份代码的版本（规则见 docs/data-versioning.md）。
// 只有 tidemarx start 在占住单实例锁之后、带起 worker 之前调用（db.ts 的 openDatabase 带 migrate），
// 所以迁移时没有别的进程在写，worker 也还没打开它的库。
//
// 和 Readling 的 Migrator 不同，不需要临时文件、日志和逐个替换：SQLite 的 DDL 本身在事务里，
// 全部步骤和新的版本号放在一个事务里提交，失败就整体回滚。worker.db 挂在同一个连接上；
// 为了让跨两个文件的提交也是原子的，迁移期间网页的库从 WAL 换成回滚日志（WAL 下多个库的事务只对单个文件原子）。
// 改表的步骤照 SQLite 的做法：迁移期间关掉外键，提交前用 foreign_key_check 确认没有破坏引用。
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { DB } from "../db";
import type { Step } from "./chain";

export interface DataFiles {
  /** 网页的库，数据版本记在这里。 */
  db: string;
  /** worker 的库；可能还不存在（没添加过采集账号）。 */
  workerDb: string;
  /** 升级前的备份放在这里，每次一个子目录。 */
  backups: string;
}

export interface MigrationPlan {
  from: string;
  to: string;
  steps: readonly Step[];
  /** 迁移后的结构哈希（记进 data_version）。 */
  schemaHash: string;
}

/** 备份子目录的名字：原版本和时间（到毫秒），按名字排序就是时间顺序。 */
export function backupName(from: string, at: Date): string {
  return `${from}-${at.toISOString().replace(/[-:]/g, "")}`;
}

/**
 * 用 VACUUM INTO 备份网页的库和 worker 目录里的每个 SQLite 库（worker.db、twscrape 的账号库），返回备份目录。
 * VACUUM INTO 写出的是一份一致的完整库，不受 WAL 影响，比直接复制文件安全。备份不完整（如磁盘满）时删掉它再报错。
 */
export function backupData(db: DB, files: DataFiles, from: string, at: Date): string {
  const dir = path.join(files.backups, backupName(from, at));
  fs.mkdirSync(files.backups, { recursive: true, mode: 0o700 });
  fs.mkdirSync(dir, { mode: 0o700 });
  try {
    db.prepare("VACUUM INTO ?").run(path.join(dir, path.basename(files.db)));
    const workerDir = path.dirname(files.workerDb);
    const workerFiles = fs.existsSync(workerDir) ? fs.readdirSync(workerDir).filter((f) => f.endsWith(".db")).sort() : [];
    if (workerFiles.length > 0) fs.mkdirSync(path.join(dir, path.basename(workerDir)), { mode: 0o700 });
    for (const name of workerFiles) {
      const source = new Database(path.join(workerDir, name), { readonly: true, fileMustExist: true });
      try {
        source.prepare("VACUUM INTO ?").run(path.join(dir, path.basename(workerDir), name));
      } finally {
        source.close();
      }
    }
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new Error(`升级数据前的备份没有做成（${e instanceof Error ? e.message : String(e)}），没有升级，数据没有改动。`);
  }
  return dir;
}

/**
 * 按计划升级。成功后删掉更早的备份，这次的留到下一次升级成功为止。
 * 失败时事务回滚、数据原样，这次的备份也删掉：原件完好，留着没用，后台服务失败后反复重启时也不会越攒越多。
 */
export function migrate(db: DB, files: DataFiles, plan: MigrationPlan, now: Date = new Date()): void {
  const backup = backupData(db, files, plan.from, now);
  const hasWorker = fs.existsSync(files.workerDb);
  let attached = false;
  db.pragma("foreign_keys = OFF");
  try {
    if (hasWorker) {
      // 别的连接开着这个库（如 tidemarx password 正在写）时换不了日志模式：SQLite 抛 SQLITE_BUSY。
      let mode: unknown;
      try {
        mode = db.pragma("journal_mode = DELETE", { simple: true });
      } catch (e) {
        if ((e as { code?: string }).code !== "SQLITE_BUSY") throw e;
      }
      if (mode !== "delete") throw new Error("数据库正被别的进程打开，换不了日志模式，稍后重试");
      db.prepare("ATTACH DATABASE ? AS worker").run(files.workerDb);
      attached = true;
    }
    db.transaction(() => {
      for (const step of plan.steps) step.up({ db, hasWorker });
      const check = (schema: string) => db.pragma(`${schema}.foreign_key_check`) as unknown[];
      const broken = [...check("main"), ...(hasWorker ? check("worker") : [])];
      if (broken.length > 0) throw new Error(`迁移后有 ${broken.length} 处外键引用不到（${JSON.stringify(broken[0])}）`);
      db.prepare("UPDATE data_version SET version = ?, schema_sha256 = ? WHERE id = 1").run(plan.to, plan.schemaHash);
      db.prepare("INSERT INTO migration_history (from_version, to_version, migrated_at, backup) VALUES (?, ?, ?, ?)").run(
        plan.from,
        plan.to,
        now.toISOString(),
        backup,
      );
    })();
  } catch (e) {
    fs.rmSync(backup, { recursive: true, force: true });
    throw new Error(`升级数据没有成功（${plan.from} → ${plan.to}）：${e instanceof Error ? e.message : String(e)}。数据没有改动。`);
  } finally {
    db.pragma("foreign_keys = ON");
    if (attached) db.exec("DETACH DATABASE worker");
    if (hasWorker) db.pragma("journal_mode = WAL");
  }
  for (const name of fs.readdirSync(files.backups)) {
    if (name !== path.basename(backup)) fs.rmSync(path.join(files.backups, name), { recursive: true, force: true });
  }
}
