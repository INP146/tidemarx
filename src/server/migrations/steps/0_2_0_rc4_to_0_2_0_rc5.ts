import type { Step } from "../chain";

/**
 * 0.2.0-rc4 → 0.2.0-rc5。
 * - 网页的库：帖子不再每个账号各自定时，改成按分组轮流同步（docs/posts.md「同步分组」）。
 *   - 加 post_groups，默认分组 6 小时一轮。
 *   - post_settings 加 group_id、via。开着帖子同步的账号按原来的间隔分组：6 小时的进默认分组，其他的建“每 N 小时”。
 *     没开的不进分组；帖子的浮动、对齐，和没开的账号选过的间隔丢弃。
 *   - auto_collect 只剩关注在用：改成 follow_settings，去掉 kind，内容不变。
 * - worker.db：没有变化。
 *
 * 这一版改了表结构（schema.sql 或 collector/src/tidemarx_worker/schema.sql）就在这里写怎么把 0.2.0-rc4 的数据改过来：
 * 只写 SQL，照着 schemas/0.2.0-rc4/ 里冻结的结构写，不引用 store.ts 之类会继续变的代码（docs/data-versioning.md）。
 * 改 worker.db 时先看 hasWorker，表名前加 worker.。上面的清单跟着改，发布说明和下一个读代码的人都看它。
 */
export const step: Step = {
  from: "0.2.0-rc4", to: "0.2.0-rc5",
  up: ({ db }) => {
    db.exec(`
      CREATE TABLE post_groups (
        group_id       INTEGER PRIMARY KEY,
        name           TEXT NOT NULL UNIQUE,
        interval_hours INTEGER NOT NULL,
        next_run_at    TEXT
      );
      INSERT INTO post_groups (group_id, name, interval_hours) VALUES (1, '默认分组', 6);
      INSERT INTO post_groups (name, interval_hours)
        SELECT DISTINCT '每 ' || interval_hours || ' 小时', interval_hours FROM auto_collect
        WHERE kind = 'posts' AND phase = 'on' AND interval_hours <> 6 ORDER BY interval_hours;

      ALTER TABLE post_settings ADD COLUMN group_id INTEGER REFERENCES post_groups(group_id);
      ALTER TABLE post_settings ADD COLUMN via TEXT NOT NULL DEFAULT 'alt' CHECK (via IN ('alt', 'self'));
      INSERT INTO post_settings (account_id, originals, replies, reposts, media)
        SELECT account_id, 1, 1, 1, 1 FROM auto_collect WHERE kind = 'posts'
        ON CONFLICT (account_id) DO NOTHING;
      UPDATE post_settings SET
          via = a.via,
          group_id = CASE WHEN a.phase = 'on' THEN (SELECT group_id FROM post_groups g WHERE g.interval_hours = a.interval_hours) END
        FROM auto_collect a WHERE a.account_id = post_settings.account_id AND a.kind = 'posts';

      CREATE TABLE follow_settings (
        account_id     TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
        via            TEXT NOT NULL CHECK (via IN ('alt', 'self')),
        interval_hours INTEGER NOT NULL,
        jitter_percent INTEGER NOT NULL,
        align_to_day   INTEGER NOT NULL CHECK (align_to_day IN (0, 1)),
        phase          TEXT NOT NULL CHECK (phase IN ('off', 'trial', 'on')),
        next_run_at    TEXT
      );
      INSERT INTO follow_settings (account_id, via, interval_hours, jitter_percent, align_to_day, phase, next_run_at)
        SELECT account_id, via, interval_hours, jitter_percent, align_to_day, phase, next_run_at FROM auto_collect WHERE kind = 'follows';
      DROP TABLE auto_collect;
    `);
  },
};
