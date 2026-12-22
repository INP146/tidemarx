import type { Step } from "../chain";

/**
 * 0.1.2 → 0.2.0-rc1。
 * - 网页的库：关注变成几类数据之一（docs/modules.md），数据本身不变：
 *   - snapshots、events 改名 follow_snapshots、follow_events，索引跟着改名。
 *   - auto_collect、collect_runs 加 kind，已有的行都是 'follows'；auto_collect 的主键变成 (account_id, kind)。
 *   - collect_runs 里关注专用的三列（result、snapshot、snapshot_id）搬到 follow_runs，每次采集一行。
 *   - follow_events 加以 user_id 开头的索引，查一个人在全站的事件用。
 *   - profiles 加横幅、所在地、注册时间和三个数字；已有的行是空的，下次采集或打开详情页时补上。
 *   - handle 从 profiles、accounts 搬到 handle_observations：已有的各记一段，资料的时间是最近看到的时间，账号的是最近一次快照。
 *   - accounts 只留追踪本身：去掉 handle 和名字（没有资料的账号，名字搬进 profiles），加 added_at、stopped_at。
 *   - profiles 的时间统一成带毫秒的 UTC，才能按先后比较。
 * - worker.db：没有变化。
 *
 * 这一版改了表结构（schema.sql 或 collector/src/tidemarx_worker/schema.sql）就在这里写怎么把 0.1.2 的数据改过来：
 * 只写 SQL，照着 schemas/0.1.2/ 里冻结的结构写，不引用 store.ts 之类会继续变的代码（docs/data-versioning.md）。
 * 改 worker.db 时先看 hasWorker，表名前加 worker.。上面的清单跟着改，发布说明和下一个读代码的人都看它。
 */
export const step: Step = {
  from: "0.1.2", to: "0.2.0-rc1",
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

      UPDATE profiles SET seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', seen_at), checked_at = strftime('%Y-%m-%dT%H:%M:%fZ', checked_at);
      CREATE TABLE handle_observations (
        user_id       TEXT NOT NULL,
        username      TEXT NOT NULL,
        first_seen_at TEXT NOT NULL,
        last_seen_at  TEXT NOT NULL,
        PRIMARY KEY (user_id, first_seen_at)
      );
      INSERT INTO handle_observations (user_id, username, first_seen_at, last_seen_at)
        SELECT user_id, username, seen_at, seen_at FROM profiles WHERE username IS NOT NULL AND seen_at IS NOT NULL;

      -- 账号上的 handle 是最近一次快照时的；还没有快照的，是从当时的资料抄来的。
      CREATE TEMP TABLE old_accounts AS
        SELECT a.account_id, a.username, NULLIF(a.display_name, '') AS display_name,
               COALESCE((SELECT MAX(taken_at) FROM follow_snapshots s WHERE s.account_id = a.account_id),
                        (SELECT seen_at FROM profiles p WHERE p.user_id = a.account_id),
                        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AS at
        FROM accounts a;
      -- 和资料里的是同一个 handle：合成一段。不是同一个：各一段；时间完全一样时以资料为准。
      UPDATE handle_observations SET
          first_seen_at = MIN(first_seen_at, (SELECT at FROM temp.old_accounts o WHERE o.account_id = user_id)),
          last_seen_at = MAX(last_seen_at, (SELECT at FROM temp.old_accounts o WHERE o.account_id = user_id))
        WHERE EXISTS (SELECT 1 FROM temp.old_accounts o WHERE o.account_id = user_id AND o.username = handle_observations.username COLLATE NOCASE);
      INSERT OR IGNORE INTO handle_observations (user_id, username, first_seen_at, last_seen_at)
        SELECT account_id, username, at, at FROM temp.old_accounts o
        WHERE NOT EXISTS (SELECT 1 FROM handle_observations h WHERE h.user_id = o.account_id AND h.username = o.username COLLATE NOCASE);
      CREATE INDEX handle_observations_by_username ON handle_observations (username COLLATE NOCASE, last_seen_at);

      INSERT INTO profiles (user_id, display_name, status, checked_at)
        SELECT account_id, display_name, 'ok', at FROM temp.old_accounts WHERE true
        ON CONFLICT (user_id) DO UPDATE SET display_name = COALESCE(display_name, excluded.display_name);
      DROP TABLE temp.old_accounts;

      ALTER TABLE profiles DROP COLUMN username;
      ALTER TABLE accounts DROP COLUMN username;
      ALTER TABLE accounts DROP COLUMN display_name;
      ALTER TABLE accounts ADD COLUMN added_at TEXT;
      ALTER TABLE accounts ADD COLUMN stopped_at TEXT;
      UPDATE accounts SET added_at = (
        SELECT MIN(at) FROM (
          SELECT MIN(imported_at) AS at FROM follow_snapshots s WHERE s.account_id = accounts.account_id
          UNION ALL SELECT MIN(started_at) FROM collect_runs r WHERE r.account_id = accounts.account_id
        )
      );
    `);
  },
};
