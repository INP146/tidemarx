-- 当前的表结构，设计见 docs/architecture.md「数据模型」「数据库版本」。
-- 第一版发布前没有迁移链：直接改这个文件，开发用的数据库删掉重建（db.ts 会拒绝打开结构对不上的库）。
-- 第一版发布后按 docs/data-versioning.md：发布的版本冻结一份结构，相邻版本之间写迁移步骤。

-- 被追踪的账号，各类数据（关注，以后有帖子）共用：导入归档时写入，或者按 handle 添加（这时哪一类都还没有数据）。
CREATE TABLE accounts (
  account_id TEXT PRIMARY KEY,              -- X 的用户 ID，超过 2^53，按字符串存。他叫什么在 profiles 和 handle_observations，这里不另存
  added_at   TEXT,                          -- 开始追踪的时间；0.1.2 以前没记，取最早的导入或采集，都没有为空
  stopped_at TEXT                           -- 停止追踪的时间：数据留着，不再采集；还在追踪为空
);

-- ---- 关注：follower / following 的变化 ----

-- 每看过一次完整列表（一次快照）记一行，即使没有任何变化。不存人数：人数从 follow_events 算。
CREATE TABLE follow_snapshots (
  snapshot_id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id  TEXT NOT NULL REFERENCES accounts(account_id),
  source      TEXT NOT NULL,                -- 'archive'；以后有 'api'、'graphql'
  taken_at    TEXT NOT NULL,                -- ISO 8601（UTC，带毫秒），字符串顺序即时间顺序
  imported_at TEXT NOT NULL,
  UNIQUE (account_id, taken_at)
);

-- 源数据：关注关系的变化。一个账号的一个人的一次变化是一行。
-- 当前列表 = 每个 user_id 最近一条事件是 follow 的那些人，按 seq 降序（越大越晚关注）。
CREATE TABLE follow_events (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT, -- 只增不复用，表示先后顺序
  account_id  TEXT NOT NULL REFERENCES accounts(account_id),
  kind        TEXT NOT NULL CHECK (kind IN ('follower', 'following')),
  user_id     TEXT NOT NULL,
  type        TEXT NOT NULL CHECK (type IN ('follow', 'unfollow')),
  not_before  TEXT,                         -- 最早可能的时间；空 = 不知道（基线）
  not_after   TEXT NOT NULL,                -- 最晚可能的时间；webhook 这类精确事件两者相同
  snapshot_id INTEGER REFERENCES follow_snapshots(snapshot_id) -- 由哪次快照比对出来；直接收到的事件为空
);

CREATE INDEX follow_events_by_user ON follow_events (account_id, kind, user_id, seq);
CREATE INDEX follow_events_by_time ON follow_events (account_id, not_after);
CREATE INDEX follow_events_by_person ON follow_events (user_id); -- 一个人在全站的事件（详情页）

-- 全站设置，只有一行。没有这一行时都取默认值。
CREATE TABLE site_settings (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  time_zone TEXT                            -- 按哪个时区算日子（IANA 名，如 Asia/Shanghai）；空 = 服务器的时区。见 docs/architecture.md「时区」
);

-- ---- 自动采集（twscrape worker），设计见 docs/architecture.md「以后的数据源」 ----
-- 采集账号（cookie、属于哪个池）只存在 worker 里，这里不存。

-- 某个账号的某一类数据怎么自动采集。没有这一行 = 关闭，间隔、浮动和用哪个池取默认值。
CREATE TABLE auto_collect (
  account_id     TEXT NOT NULL REFERENCES accounts(account_id),
  kind           TEXT NOT NULL,                                        -- 哪一类数据：'follows'，以后有 'posts'。取值由代码管，加一类不用重建表
  via            TEXT NOT NULL CHECK (via IN ('alt', 'self')),         -- 用哪个池拉：alt 小号池（只能拉公开账号），self 这个账号自己的登录
  interval_hours INTEGER NOT NULL,
  jitter_percent INTEGER NOT NULL,                                     -- 下次采集时间在间隔上下随机浮动的百分比，0 = 不浮动
  align_to_day   INTEGER NOT NULL CHECK (align_to_day IN (0, 1)),       -- 1：对齐到设置时区里 0 点起每隔一个间隔的整点，浮动只往后推
  phase          TEXT NOT NULL CHECK (phase IN ('off', 'trial', 'on')), -- trial：已打开，等试跑结果确认
  next_run_at    TEXT,                                                 -- phase = 'on' 时的下次采集时间
  PRIMARY KEY (account_id, kind)
);

-- 每次采集记一行，各类数据都在这里，任务中心按它列。某一类专用的部分另有一张表，用同一个 run_id（关注是 follow_runs）。
CREATE TABLE collect_runs (
  run_id      INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id  TEXT NOT NULL REFERENCES accounts(account_id),
  kind        TEXT NOT NULL,                                 -- 同 auto_collect.kind
  purpose     TEXT NOT NULL CHECK (purpose IN ('trial', 'scheduled', 'manual', 'full')), -- manual、full（全量扫描）给帖子用，关注只有前两种
  via         TEXT NOT NULL CHECK (via IN ('alt', 'self')),  -- 这次用哪个池拉的
  started_at  TEXT NOT NULL,
  finished_at TEXT,                                          -- 空 = 进行中
  outcome     TEXT CHECK (outcome IN ('ok', 'partial', 'failed', 'skipped')), -- 空 = 进行中；partial 给帖子用；skipped：走小号池但对方锁推了，这次不采
  message     TEXT                                           -- 失败或跳过的原因，给用户看
);

CREATE INDEX collect_runs_by_account ON collect_runs (account_id, kind, run_id);

-- 一次采集里关注专用的部分，和 collect_runs 里 kind = 'follows' 的行一一对应。
CREATE TABLE follow_runs (
  run_id      INTEGER PRIMARY KEY REFERENCES collect_runs(run_id) ON DELETE CASCADE,
  result      TEXT,                                          -- 和上次快照的比对结果（TrialResult 的 JSON）
  snapshot    TEXT,                                          -- 试跑拉到的完整快照（JSON），确认时原样写入；写入或作废后清空
  snapshot_id INTEGER REFERENCES follow_snapshots(snapshot_id) -- 写入了哪次快照；没写入为空
);

-- 谁在什么时候被看到用哪个 handle。人和 handle 是多对多的：会改名，放弃的 handle 会被别人拿走，所以 handle 从不当作身份。
-- 每行是连续看到同一个 handle 的一段；一个人的各段不重叠，最晚的一段就是他现在的 handle。规则见 src/server/handles.ts。
CREATE TABLE handle_observations (
  user_id       TEXT NOT NULL,
  username      TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,              -- 改名发生在上一段的 last_seen_at 和这一段的 first_seen_at 之间
  last_seen_at  TEXT NOT NULL,
  PRIMARY KEY (user_id, first_seen_at)
);

CREATE INDEX handle_observations_by_username ON handle_observations (username COLLATE NOCASE, last_seen_at);

-- 用户的资料（名字、头像、简介），以用户 ID 为主键，只存最近一次看到的，不参与比对。handle 不在这里，见上一张表。
-- 来源：采集时列表接口顺带返回的；页面上缺资料的 ID 交给 worker 的小号池逐个查；归档只给出账号自己的 handle 和名字（不完整的资料）。
-- 设计见 docs/architecture.md「名字、头像等资料」。
CREATE TABLE profiles (
  user_id      TEXT PRIMARY KEY,
  display_name TEXT,                        -- 最近一次看到的资料；从没查到过时为空
  avatar_url   TEXT,                        -- pbs.twimg.com 的地址，浏览器直接加载
  protected    INTEGER NOT NULL DEFAULT 0,  -- 锁推
  description  TEXT,                        -- 简介原文，链接是 t.co 短链
  description_links TEXT,                   -- 简介里短链对应的原地址和显示文字，JSON：[{shortUrl, url, display}]
  verified     TEXT CHECK (verified IN ('blue', 'business', 'government')), -- 认证标记：蓝标、金标（机构）、灰标（政府）；没有为空
  status       TEXT NOT NULL CHECK (status IN ('ok', 'unavailable')), -- unavailable：X 上查不到（注销、被封或不存在），资料保留上次看到的
  seen_at      TEXT,                        -- 最近一次拿到完整资料的时间；空而 status 是 ok：只知道 handle 和名字，还没查过
  checked_at   TEXT NOT NULL,               -- 最近一次看到或查过（查不到也算）；据此决定要不要重查
  -- 以下是详情页要的，0.1.2 以后才有：之前存下的资料这几项是空的，followers_count 为空就是还没拿到过。
  banner_url      TEXT,                     -- 横幅，X 给的原地址，不带尺寸；没有为空
  location        TEXT,                     -- 所在地原文，没填是空字符串
  joined_at       TEXT,                     -- 注册时间；X 没给也为空
  followers_count INTEGER,                  -- 这三个是 X 资料里显示的数字，不是我们存了多少
  following_count INTEGER,
  posts_count     INTEGER
);

-- ---- 登录（设计见 docs/architecture.md「登录」） ----

-- 网页的登录密码，只有一行。用 `tidemarx password` 在服务器上设置，网页上不能设。
CREATE TABLE auth_password (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  hash       TEXT NOT NULL,                 -- scrypt$N$r$p$<salt>$<hash>（base64url）
  updated_at TEXT NOT NULL
);

-- 登录会话。浏览器的 cookie 里是随机令牌，这里只存它的 SHA-256，库泄露了也拿不到能用的令牌。
-- 改密码时全部删掉。
CREATE TABLE auth_sessions (
  token_hash TEXT PRIMARY KEY,              -- 令牌的 SHA-256（hex）
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL                  -- 用着就往后延，见 auth.ts
);
