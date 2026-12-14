-- 当前的表结构，设计见 docs/architecture.md「数据模型」「数据库版本」。
-- 第一版发布前没有迁移链：直接改这个文件，开发用的数据库删掉重建（db.ts 会拒绝打开结构对不上的库）。
-- 第一版发布后按 docs/data-versioning.md：发布的版本冻结一份结构，相邻版本之间写迁移步骤。

-- 被追踪的账号（自己能登录的号）。资料取自最近一次快照。
CREATE TABLE accounts (
  account_id   TEXT PRIMARY KEY,            -- X 的用户 ID，超过 2^53，按字符串存
  username     TEXT NOT NULL,
  display_name TEXT NOT NULL
);

-- 每看过一次完整列表（一次快照）记一行，即使没有任何变化。不存人数：人数从 events 算。
CREATE TABLE snapshots (
  snapshot_id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id  TEXT NOT NULL REFERENCES accounts(account_id),
  source      TEXT NOT NULL,                -- 'archive'；以后有 'api'、'graphql'
  taken_at    TEXT NOT NULL,                -- ISO 8601（UTC，带毫秒），字符串顺序即时间顺序
  imported_at TEXT NOT NULL,
  UNIQUE (account_id, taken_at)
);

-- 源数据：关注关系的变化。一个账号的一个人的一次变化是一行。
-- 当前列表 = 每个 user_id 最近一条事件是 follow 的那些人，按 seq 降序（越大越晚关注）。
CREATE TABLE events (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT, -- 只增不复用，表示先后顺序
  account_id  TEXT NOT NULL REFERENCES accounts(account_id),
  kind        TEXT NOT NULL CHECK (kind IN ('follower', 'following')),
  user_id     TEXT NOT NULL,
  type        TEXT NOT NULL CHECK (type IN ('follow', 'unfollow')),
  not_before  TEXT,                         -- 最早可能的时间；空 = 不知道（基线）
  not_after   TEXT NOT NULL,                -- 最晚可能的时间；webhook 这类精确事件两者相同
  snapshot_id INTEGER REFERENCES snapshots(snapshot_id) -- 由哪次快照比对出来；直接收到的事件为空
);

CREATE INDEX events_by_user ON events (account_id, kind, user_id, seq);
CREATE INDEX events_by_time ON events (account_id, not_after);

-- ---- 自动采集（twscrape worker），设计见 docs/architecture.md「以后的数据源」 ----
-- 采集账号（cookie、属于哪个池）只存在 worker 里，这里不存。

-- 被追踪账号的自动采集设置。没有这一行 = 关闭，间隔取默认值。
CREATE TABLE auto_collect (
  account_id     TEXT PRIMARY KEY REFERENCES accounts(account_id),
  interval_hours INTEGER NOT NULL,
  phase          TEXT NOT NULL CHECK (phase IN ('off', 'trial', 'on')), -- trial：已打开，等试跑结果确认
  next_run_at    TEXT                                                  -- phase = 'on' 时的下次采集时间
);

-- 每次向 worker 要一次列表记一行（试跑和定时采集都算），也用来在页面上显示上次结果。
CREATE TABLE collect_runs (
  run_id      INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id  TEXT NOT NULL REFERENCES accounts(account_id),
  purpose     TEXT NOT NULL CHECK (purpose IN ('trial', 'scheduled')),
  started_at  TEXT NOT NULL,
  finished_at TEXT,                                          -- 空 = 进行中
  outcome     TEXT CHECK (outcome IN ('ok', 'failed')),      -- 空 = 进行中
  message     TEXT,                                          -- 失败原因，给用户看
  result      TEXT,                                          -- 和上次快照的比对结果（TrialResult 的 JSON）
  snapshot    TEXT,                                          -- 试跑拉到的完整快照（JSON），确认时原样写入；写入或作废后清空
  snapshot_id INTEGER REFERENCES snapshots(snapshot_id)      -- 写入了哪次快照；没写入为空
);

CREATE INDEX collect_runs_by_account ON collect_runs (account_id, run_id);
