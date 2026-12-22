import type { Step } from "../chain";

/**
 * 0.1.2 → 开发中的下一版（next）。
 * - 网页的库：关注变成几类数据之一（docs/modules.md），数据本身不变：
 *   - snapshots、events 改名 follow_snapshots、follow_events，索引跟着改名。
 *   - auto_collect、collect_runs 加 kind，已有的行都是 'follows'；auto_collect 的主键变成 (account_id, kind)。
 *   - collect_runs 里关注专用的三列（result、snapshot、snapshot_id）搬到 follow_runs，每次采集一行。
 *   - follow_events 加以 user_id 开头的索引，查一个人在全站的事件用。
 *   - profiles 加横幅、所在地、注册时间和三个数字；已有的行是空的，下次采集或打开详情页时补上。
 * - worker.db：没有变化。
 *
 * 这一版改了表结构（schema.sql 或 collector/src/tidemarx_worker/schema.sql）就在这里写怎么把 0.1.2 的数据改过来：
 * 只写 SQL，照着 schemas/0.1.2/ 里冻结的结构写，不引用 store.ts 之类会继续变的代码（docs/data-versioning.md）。
 * 改 worker.db 时先看 hasWorker，表名前加 worker.。上面的清单跟着改，发布说明和下一个读代码的人都看它。
 */
export const step: Step = {
  from: "0.1.2", to: "next",
  up: ({ db }) => {
    // 迁移期间外键是关着的（migrate.ts）。改表名时别的表对它的引用由 SQLite 一起改；索引名改不了，删掉重建。
    db.exec(`
      ALTER TABLE snapshots RENAME TO follow_snapshots;
      ALTER TABLE events RENAME TO follow_events;
      DROP INDEX events_by_user;
      DROP INDEX events_by_time;
      CREATE INDEX follow_events_by_user ON follow_events (account_id, kind, user_id, seq);
      CREATE INDEX follow_events_by_time ON follow_events (account_id, not_after);
      CREATE INDEX follow_events_by_person ON follow_events (user_id);

      ALTER TABLE profiles ADD COLUMN banner_url TEXT;
      ALTER TABLE profiles ADD COLUMN location TEXT;
      ALTER TABLE profiles ADD COLUMN joined_at TEXT;
      ALTER TABLE profiles ADD COLUMN followers_count INTEGER;
      ALTER TABLE profiles ADD COLUMN following_count INTEGER;
      ALTER TABLE profiles ADD COLUMN posts_count INTEGER;

      ALTER TABLE auto_collect RENAME TO old_auto_collect;
      CREATE TABLE auto_collect (
        account_id     TEXT NOT NULL REFERENCES accounts(account_id),
        kind           TEXT NOT NULL,
        via            TEXT NOT NULL CHECK (via IN ('alt', 'self')),
        interval_hours INTEGER NOT NULL,
        jitter_percent INTEGER NOT NULL,
        align_to_day   INTEGER NOT NULL CHECK (align_to_day IN (0, 1)),
        phase          TEXT NOT NULL CHECK (phase IN ('off', 'trial', 'on')),
        next_run_at    TEXT,
        PRIMARY KEY (account_id, kind)
      );
      INSERT INTO auto_collect (account_id, kind, via, interval_hours, jitter_percent, align_to_day, phase, next_run_at)
        SELECT account_id, 'follows', via, interval_hours, jitter_percent, align_to_day, phase, next_run_at FROM old_auto_collect;
      DROP TABLE old_auto_collect;

      ALTER TABLE collect_runs RENAME TO old_collect_runs;
      DROP INDEX collect_runs_by_account;
      CREATE TABLE collect_runs (
        run_id      INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id  TEXT NOT NULL REFERENCES accounts(account_id),
        kind        TEXT NOT NULL,
        purpose     TEXT NOT NULL CHECK (purpose IN ('trial', 'scheduled', 'manual', 'full')),
        via         TEXT NOT NULL CHECK (via IN ('alt', 'self')),
        started_at  TEXT NOT NULL,
        finished_at TEXT,
        outcome     TEXT CHECK (outcome IN ('ok', 'partial', 'failed', 'skipped')),
        message     TEXT
      );
      INSERT INTO collect_runs (run_id, account_id, kind, purpose, via, started_at, finished_at, outcome, message)
        SELECT run_id, account_id, 'follows', purpose, via, started_at, finished_at, outcome, message FROM old_collect_runs;
      CREATE INDEX collect_runs_by_account ON collect_runs (account_id, kind, run_id);
      CREATE TABLE follow_runs (
        run_id      INTEGER PRIMARY KEY REFERENCES collect_runs(run_id) ON DELETE CASCADE,
        result      TEXT,
        snapshot    TEXT,
        snapshot_id INTEGER REFERENCES follow_snapshots(snapshot_id)
      );
      INSERT INTO follow_runs (run_id, result, snapshot, snapshot_id)
        SELECT run_id, result, snapshot, snapshot_id FROM old_collect_runs;
      DROP TABLE old_collect_runs;
    `);
  },
};
