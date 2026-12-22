import type { Step } from "../chain";

/**
 * 0.2.0-rc1 → 0.2.0-rc2。
 * - 网页的库：加上帖子的表（post_settings、post_runs、posts、post_payloads、post_timeline、post_gaps、post_media），都是空的；已有的表没有变化。
 * - worker.db：没有变化。
 *
 * 这一版改了表结构（schema.sql 或 collector/src/tidemarx_worker/schema.sql）就在这里写怎么把 0.2.0-rc1 的数据改过来：
 * 只写 SQL，照着 schemas/0.2.0-rc1/ 里冻结的结构写，不引用 store.ts 之类会继续变的代码（docs/data-versioning.md）。
 * 改 worker.db 时先看 hasWorker，表名前加 worker.。上面的清单跟着改，发布说明和下一个读代码的人都看它。
 */
export const step: Step = { from: "0.2.0-rc1", to: "0.2.0-rc2", up: ({ db }) => void db.exec(TABLES) };

const TABLES = `
CREATE TABLE post_settings (
  account_id   TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  originals    INTEGER NOT NULL CHECK (originals IN (0, 1)),
  replies      INTEGER NOT NULL CHECK (replies IN (0, 1)),
  reposts      INTEGER NOT NULL CHECK (reposts IN (0, 1)),
  media        INTEGER NOT NULL CHECK (media IN (0, 1)),
  caught_up_to TEXT
);
CREATE TABLE post_runs (
  run_id     INTEGER PRIMARY KEY REFERENCES collect_runs(run_id) ON DELETE CASCADE,
  stop_at    TEXT,
  page_limit INTEGER,
  cursor     TEXT,
  pages      INTEGER NOT NULL DEFAULT 0,
  newest_id  TEXT,
  next_at    TEXT,
  failures   INTEGER NOT NULL DEFAULT 0,
  items_seen INTEGER NOT NULL DEFAULT 0,
  items_new  INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE posts (
  post_id          TEXT PRIMARY KEY,
  author_id        TEXT NOT NULL,
  reply_to_id      TEXT,
  reply_to_user_id TEXT,
  quoted_id        TEXT,
  text             TEXT NOT NULL,
  links            TEXT,
  posted_at        TEXT NOT NULL,
  direct           INTEGER NOT NULL CHECK (direct IN (0, 1)),
  first_seen_at    TEXT NOT NULL,
  seen_at          TEXT NOT NULL
);
CREATE INDEX posts_by_author ON posts (author_id, posted_at DESC);
CREATE INDEX posts_by_reply ON posts (reply_to_id) WHERE reply_to_id IS NOT NULL;
CREATE INDEX posts_by_quote ON posts (quoted_id) WHERE quoted_id IS NOT NULL;
CREATE TABLE post_payloads (
  post_id TEXT PRIMARY KEY REFERENCES posts(post_id) ON DELETE CASCADE,
  format  TEXT NOT NULL,
  body    BLOB NOT NULL
);
CREATE TABLE post_timeline (
  account_id    TEXT NOT NULL REFERENCES accounts(account_id),
  item_id       TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('post', 'repost')),
  post_id       TEXT NOT NULL,
  at            TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (account_id, item_id)
);
CREATE INDEX post_timeline_by_time ON post_timeline (account_id, at DESC, item_id DESC);
CREATE INDEX post_timeline_by_post ON post_timeline (post_id);
CREATE TABLE post_gaps (
  account_id    TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  post_id       TEXT NOT NULL,
  reason        TEXT NOT NULL CHECK (reason IN ('collapsed', 'parse', 'repost')),
  status        TEXT NOT NULL CHECK (status IN ('pending', 'unavailable', 'gave_up', 'ignored')),
  attempts      INTEGER NOT NULL DEFAULT 0,
  next_at       TEXT,
  last_error    TEXT,
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (account_id, post_id)
);
CREATE TABLE post_media (
  media_id   INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id    TEXT NOT NULL REFERENCES posts(post_id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  x_media_id TEXT,
  kind       TEXT NOT NULL CHECK (kind IN ('photo', 'video', 'gif')),
  source_url TEXT NOT NULL,
  alt_text   TEXT,
  width      INTEGER,
  height     INTEGER,
  status     TEXT NOT NULL CHECK (status IN ('skipped', 'pending', 'done', 'failed')),
  file       TEXT,
  sha256     TEXT,
  bytes      INTEGER,
  attempts   INTEGER NOT NULL DEFAULT 0,
  next_at    TEXT,
  error      TEXT,
  UNIQUE (post_id, position)
);
`;
