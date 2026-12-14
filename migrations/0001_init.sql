-- 设计见 docs/architecture.md「数据模型」。

-- 被追踪的账号（自己能登录的号）。资料取自最近一次导入的归档 manifest。
CREATE TABLE accounts (
  account_id   TEXT PRIMARY KEY,           -- X 的用户 ID，超过 2^53，按字符串存
  username     TEXT NOT NULL,
  display_name TEXT NOT NULL
);

-- 每份归档一行，同时包含 follower 和 following 两份列表。
CREATE TABLE imports (
  account_id      TEXT NOT NULL REFERENCES accounts(account_id),
  seq             INTEGER NOT NULL,         -- 该账号的第几次导入，从 1 开始
  generated_at    TEXT NOT NULL,            -- 归档 manifest 的 generationDate
  imported_at     TEXT NOT NULL,
  follower_count  INTEGER NOT NULL,
  following_count INTEGER NOT NULL,
  PRIMARY KEY (account_id, seq),
  UNIQUE (account_id, generated_at)
);

-- 区间表：源数据。第 k 次导入的快照 = start_seq <= k AND (end_seq IS NULL OR k < end_seq)，按 sort_key 降序。
CREATE TABLE relations (
  account_id TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('follower', 'following')),
  user_id    TEXT NOT NULL,
  start_seq  INTEGER NOT NULL,
  end_seq    INTEGER,                       -- 空 = 到最近一次导入仍存在
  sort_key   INTEGER NOT NULL,              -- 越大越晚关注
  PRIMARY KEY (account_id, kind, user_id, start_seq),
  FOREIGN KEY (account_id, start_seq) REFERENCES imports(account_id, seq)
);

CREATE INDEX relations_by_end ON relations (account_id, kind, end_seq);
