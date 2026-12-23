-- worker.db 当前的表结构。worker 启动时按它新建（logins.py）；已有的库由 Node 在启动 worker 之前按迁移链升级，
-- 和网页的库 schema.sql 一起算一个数据版本（docs/data-versioning.md、src/server/migrations/chain.ts）。
-- 改这里就要在开发中的迁移步骤里写怎么把已有的 worker.db 改过来。

-- 采集账号的登记：handle、名字、添加时间（twscrape 的账号库里没有地方放）。
CREATE TABLE IF NOT EXISTS logins (
  user_id      TEXT PRIMARY KEY,
  pool         TEXT NOT NULL CHECK (pool IN ('alt', 'self')),
  username     TEXT NOT NULL,
  display_name TEXT NOT NULL,
  added_at     TEXT NOT NULL
);
