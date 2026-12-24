-- 当前的表结构，设计见 docs/architecture.md「数据模型」「数据库版本」。
-- 第一版发布前没有迁移链：直接改这个文件，开发用的数据库删掉重建（db.ts 会拒绝打开结构对不上的库）。
-- 第一版发布后按 docs/data-versioning.md：发布的版本冻结一份结构，相邻版本之间写迁移步骤。

-- 被追踪的账号，各类数据（关注、帖子）共用：导入归档时写入，或者按 handle 添加（这时哪一类都还没有数据）。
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

-- 关注怎么自动采集，每个账号各有各的间隔。没有这一行 = 关闭，间隔、浮动和用哪个池取默认值。帖子按分组轮流同步，见 post_groups。
CREATE TABLE follow_settings (
  account_id     TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  via            TEXT NOT NULL CHECK (via IN ('alt', 'self')),         -- 用哪个池拉：alt 小号池（只能拉公开账号），self 这个账号自己的登录
  interval_hours INTEGER NOT NULL,
  jitter_percent INTEGER NOT NULL,                                     -- 下次采集时间在间隔上下随机浮动的百分比，0 = 不浮动
  align_to_day   INTEGER NOT NULL CHECK (align_to_day IN (0, 1)),       -- 1：对齐到设置时区里 0 点起每隔一个间隔的整点，浮动只往后推
  phase          TEXT NOT NULL CHECK (phase IN ('off', 'trial', 'on')), -- trial：已打开，等试跑结果确认
  next_run_at    TEXT                                                  -- phase = 'on' 时的下次采集时间
);

-- 每次采集记一行，各类数据都在这里，任务中心按它列。某一类专用的部分另有一张表，用同一个 run_id（关注是 follow_runs，帖子是 post_runs）。
CREATE TABLE collect_runs (
  run_id      INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id  TEXT NOT NULL REFERENCES accounts(account_id),
  kind        TEXT NOT NULL,                                 -- 哪一类数据：'follows' 或 'posts'。取值由代码管，加一类不用重建表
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

-- ---- 帖子：被追踪账号的时间线、内容和媒体，设计见 docs/posts.md ----
-- 帖子 ID 和用户 ID 一样超过 2^53，按字符串存；比大小在代码里用 BigInt。

-- 同步分组：组里的账号轮流同步，一轮用 interval_hours（docs/posts.md「同步分组」）。
CREATE TABLE post_groups (
  group_id       INTEGER PRIMARY KEY,                        -- 1 是默认分组，一直都在，不能删
  name           TEXT NOT NULL UNIQUE,
  interval_hours INTEGER NOT NULL,                           -- 多久轮一遍
  next_run_at    TEXT                                        -- 下一个账号什么时候开始；空 = 马上
);
INSERT INTO post_groups (group_id, name, interval_hours) VALUES (1, '默认分组', 6);

-- 每个账号的帖子设置和进度。关掉某一类只是以后不存，已有的留着。
CREATE TABLE post_settings (
  account_id   TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
  originals    INTEGER NOT NULL CHECK (originals IN (0, 1)), -- 含引用
  replies      INTEGER NOT NULL CHECK (replies IN (0, 1)),
  reposts      INTEGER NOT NULL CHECK (reposts IN (0, 1)),
  media        INTEGER NOT NULL CHECK (media IN (0, 1)),
  caught_up_to TEXT,                                         -- 上一次跑完的同步里最新的条目 ID；空 = 还没跑完过一次。增量同步翻到它为止
  group_id     INTEGER REFERENCES post_groups(group_id),     -- 在哪个同步分组里；空 = 不同步
  via          TEXT NOT NULL DEFAULT 'alt' CHECK (via IN ('alt', 'self')) -- 用哪个池拉，同 follow_settings.via
);

-- 一次同步里帖子专用的部分，和 collect_runs 里 kind = 'posts' 的行一一对应。没跑完的重启后从 cursor 接着跑。
CREATE TABLE post_runs (
  run_id     INTEGER PRIMARY KEY REFERENCES collect_runs(run_id) ON DELETE CASCADE,
  stop_at    TEXT,                                           -- 开始时的 caught_up_to；空 = 没有停止点（首次、全量扫描）
  page_limit INTEGER,                                        -- 拉够几页就算跑完（首次同步）；空 = 不限
  cursor     TEXT,                                           -- 下一页从哪拉；空 = 从最新的开始
  pages      INTEGER NOT NULL DEFAULT 0,                     -- 从头算起拉了几页
  newest_id  TEXT,                                           -- 这次见到的最新条目，跑完后写进 caught_up_to
  next_at    TEXT,                                           -- 等限流或出错重试时，下一页最早什么时候拉
  failures   INTEGER NOT NULL DEFAULT 0,                     -- 连续出错几次，拉成一页就清零
  items_seen INTEGER NOT NULL DEFAULT 0,                     -- 看到的条目数（含设置里不要的）
  items_new  INTEGER NOT NULL DEFAULT 0                      -- 其中新存下的
);

-- 有自己内容的帖子，谁写的都可以（被引用、被转发的原帖也在这里）。转发不在这里，见 post_timeline。
CREATE TABLE posts (
  post_id          TEXT PRIMARY KEY,
  author_id        TEXT NOT NULL,                            -- 资料在 profiles
  reply_to_id      TEXT,                                     -- 回复哪条、引用哪条，可以都有；不是外键，那条的内容可能没存
  reply_to_user_id TEXT,                                     -- 回复谁；有它而没有 reply_to_id：原帖已经看不到了
  quoted_id        TEXT,
  text             TEXT NOT NULL,                            -- 原文，链接是 t.co 短链
  links            TEXT,                                     -- 短链对应的原地址和显示文字，格式同 profiles.description_links
  posted_at        TEXT NOT NULL,
  direct           INTEGER NOT NULL CHECK (direct IN (0, 1)), -- 0：只见过嵌在别的帖子里的版本，可能缺字段；直接拿到的会换掉它
  first_seen_at    TEXT NOT NULL,
  seen_at          TEXT NOT NULL                             -- 现在这份内容是什么时候看到的
);

CREATE INDEX posts_by_author ON posts (author_id, posted_at DESC);
-- 一条帖子下面存了哪些回复和引用。
CREATE INDEX posts_by_reply ON posts (reply_to_id) WHERE reply_to_id IS NOT NULL;
CREATE INDEX posts_by_quote ON posts (quoted_id) WHERE quoted_id IS NOT NULL;

-- 帖子的完整数据，互动数、投票、卡片等从这里读。是源数据，不能重算。
CREATE TABLE post_payloads (
  post_id TEXT PRIMARY KEY REFERENCES posts(post_id) ON DELETE CASCADE,
  format  TEXT NOT NULL,                                     -- 'twscrape+gzip'：twscrape 解析后的 JSON，gzip 压缩。里面的 ID 是超过 2^53 的数字
  body    BLOB NOT NULL
);

-- 被追踪账号时间线上的一条。转发也是一条：item_id 是转发自己的 ID，post_id 是原帖。
CREATE TABLE post_timeline (
  account_id    TEXT NOT NULL REFERENCES accounts(account_id),
  item_id       TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('post', 'repost')),
  post_id       TEXT NOT NULL,                               -- 不是外键：转发的原帖可能还没拿到
  at            TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (account_id, item_id)
);

CREATE INDEX post_timeline_by_time ON post_timeline (account_id, at DESC, item_id DESC);
CREATE INDEX post_timeline_by_post ON post_timeline (post_id);

-- 时间线提到、但没给内容的帖子，之后逐个去查。查到就删掉这一行。
CREATE TABLE post_gaps (
  account_id    TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  post_id       TEXT NOT NULL,
  reason        TEXT NOT NULL CHECK (reason IN ('collapsed', 'parse', 'repost')), -- 折叠的会话只给了 ID、解析不出来、转发的原帖没有内容
  status        TEXT NOT NULL CHECK (status IN ('pending', 'unavailable', 'gave_up', 'ignored')), -- unavailable：X 明确说看不到；ignored：查到了，是会话里别人的
  attempts      INTEGER NOT NULL DEFAULT 0,
  next_at       TEXT,                                        -- status = 'pending' 时最早什么时候查
  last_error    TEXT,
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (account_id, post_id)
);

-- 图片、视频、GIF，属于有它的那条帖子；转发不另存。
CREATE TABLE post_media (
  media_id   INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id    TEXT NOT NULL REFERENCES posts(post_id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  x_media_id TEXT,                                           -- X 的媒体 ID；从 ArchiveX 导入的可能没有
  kind       TEXT NOT NULL CHECK (kind IN ('photo', 'video', 'gif')),
  source_url TEXT NOT NULL,                                  -- 图片是原地址，下载时加 name=orig；视频是码率最高的版本
  alt_text   TEXT,
  width      INTEGER,
  height     INTEGER,
  status     TEXT NOT NULL CHECK (status IN ('skipped', 'pending', 'done', 'failed')), -- skipped：设置里没开下载
  file       TEXT,                                           -- 下载后的文件，相对 data/media/
  sha256     TEXT,
  bytes      INTEGER,
  attempts   INTEGER NOT NULL DEFAULT 0,
  next_at    TEXT,
  error      TEXT,
  UNIQUE (post_id, position)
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
