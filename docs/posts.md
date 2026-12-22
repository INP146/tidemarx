# 帖子（合并 ArchiveX）

> **状态：设计稿，还没有实现。** 实现时按“分步”一节推进，每做完一步，把已经成真的部分改写成现状；和 `docs/architecture.md` 重复的内容以那边为准。

**帖子和关注是并列的两类数据**，共用账号、采集账号、调度和任务记录；这些共用的部分、导航和归档 zip 怎么分类读，见 `docs/modules.md`。本文只写帖子自己的部分。

把作者的另一个项目 ArchiveX（MIT，版权人相同）的功能并进来：归档选定 X 账号的帖子、回复、转发和媒体，存在自己的机器上。做法是**搬功能，不搬代码**：用 tidemarx 现有的进程划分、登录、采集账号、任务中心和安装方式重写，ArchiveX 的代码只作参考，它踩过的坑变成这边的测试（见“从 ArchiveX 带过来的教训”）。

## 为什么合并

- **重复**：两边各有一套登录、采集账号和代理、被追踪账号、用户资料、定时采集、任务中心，前端外壳本来就是从 ArchiveX 搬来的。
- **采集账号要统一调度**：同一个小号放进两个系统，各自的 twscrape 账号库互不知道对方的用量和限流。“对 X 的请求只从一个进程发出”（`docs/architecture.md`“进程划分”）只有合并后才成立。
- **数据能对上**：一个人的关注变化和他的帖子在同一处看。

代价：产品从“追踪关注变化”变成“X 账号的本地存档”，README 和 `AGENTS.md` 开头的说明要改；抓帖子会增加小号的请求量；多出一类体积大得多的数据（ArchiveX 的文档里记过一份 47 个账号、23 GB 的归档，绝大部分是媒体）。

## 范围

**做**：时间线（原创、引用、回复、转发）的增量同步和全量扫描；折叠会话的补档；图片、视频、GIF 下载；时间线、单帖、媒体、搜索页面；从 ArchiveX 导入旧数据。

**不做**：
- Redis、Taskiq、多个 worker 进程、Docker。用户机器上的前提仍只有 `curl` 和 `tar`。
- gallery-dl。ArchiveX 只用它下载媒体直链，用不到它的解析能力。
- 归档会话里别人的回复。只存被追踪账号自己的条目，以及它们引用、转发的原帖。
- 判断帖子是否被删。查不到只说明现在看不到，已经存下的内容不动。

**默认关闭，按账号打开**，和关注各开各的：可以只存帖子，也可以只看关注。

## 分工

| | 负责 |
|---|---|
| worker（Python） | 用 twscrape 拉时间线和单帖，解析成协议里的结构。不碰业务库，不决定何时停、何时重试 |
| Node | 调度、写库、判断增量何时停、重试、下载媒体、提供页面和文件 |

解析放在 worker，因为它依赖 twscrape 的 `Tweet` 模型；入库规则放在 Node，因为表结构只由 Node 管。

### 一次只拉几页

时间线不照关注列表那样“一个任务拉到底”，而是 Node 每次要几页，拿到就入库并记下游标，再要下一批：

- 关注列表必须完整才能比对，半份没有用；帖子每一页单独都有用，不该因为后面失败而丢掉。
- 全量扫描可能要几个小时。分批以后，关注列表的采集和用户手动点的操作可以插在两批之间。
- 服务重启后从记下的游标接着拉。

twscrape 的公开参数就支持：`user_tweets_and_replies_raw(uid, limit=1, kv={"cursor": …})` 从给定游标开始只拉一页（已用假的 `QueueClient` 离线确认 0.21.1 如此；真实游标换进程能接着用，失效时从头翻，见“实测结果”）。请求仍由 twscrape 拼，不违反“不自己拼 X 的请求”。

注意：twscrape 的“翻页卡住”检查只在一次调用内有效。Node 要自己检查：返回的游标和传入的一样就停，并记为失败，不当作翻到了头。

### 协议

加到 `src/server/worker/worker.ts`、`protocol.py`，先改 `collector/contract/` 的样例。

- `POST /posts/timeline { accountId, via, cursor, maxPages }` → 任务 ID，和 `/follows/collect` 一样轮询。结果：
  - `pages[]`：每页的 `items`（自己的条目，嵌套的原帖放在条目里）、`missing`（这页提到、但没拿到内容的帖子 ID 和原因）、`cursor`。
  - `end`：翻到头了。
  - `retryAt`：小号都被限流，最早什么时候能再试；已经拉到的页照常返回。
- `POST /posts/details { ids, via }`（一批最多 10 个，逐个查，同 `/users/lookup`）→ `posts`、`unavailable`、`failed`（带原因）、`deferred` 和 `retryAt`。

池子以 `wait_timeout=0` 创建：限流时立刻返回 `retryAt`，不占着小号池干等 20 分钟。关注列表的采集不变，它中途停下就得从头再来，所以仍然等。

## 调度

和其他类共用小号池，先后规则见 `docs/modules.md`“调度”：增量同步和关注的定时采集同级，补档在后，全量扫描最后。每批只拉几页，做完一批就重新排。

twscrape 的限流按“账号 + 接口”分开记，时间线、单帖和关注列表互不占用窗口，理论上可以并行。先不并行：小号的总请求量是风险所在，等单线程跑稳、有实际数据再说。

锁推账号同样只能用它自己的号（`via = self`），规则和关注列表一样，默认用小号。

### 状态就是队列

**不引入通用的任务队列。** 要做什么，直接从业务表里查：没跑完的 `collect_runs`、到点的 `post_gaps`、待下载的 `media`。`tick` 按 `next_at` 取，做完在同一个事务里改状态。

ArchiveX 的队列审查列出 11 个问题（永久失败不释放去重锁、任务中心和 Redis 状态对不上、消息没人接管、重复的 worker……），根源都是同一件事的状态存了几份：Redis Stream、去重锁、重试计划、任务表、业务表。这里只有一个 Node 进程写、一份状态，这些问题就不存在：主键就是去重，`next_at` 就是重试计划，重启后重新查一遍就是恢复。`docs/architecture.md`“不引入队列系统”里写的“出现必须跨重启保留的任务时再考虑”，答案是保留状态，而不是加队列。

## 增量同步什么时候停

ArchiveX 遇到连续 20 条已知的帖子就停，这有一个漏洞：增量同步存了第一页后中断，下次第一页全是已知的，立刻停下，**中间没拉到的几页永远缺着**。它只对首次同步处理了中断（从 `sync.py` 的逻辑看出来的，没有拿真实数据复现）。

改成记“追到哪了”：

- `post_settings.caught_up_to`：上一次**跑完的**同步里最新的条目 ID。
- 增量同步一直翻到**一整页的条目都不比它新**为止。中断的那次不更新它，下次自然补上缺口。
- 看整页而不看单条：置顶帖和会话模块会把旧帖放到前面。
- ID 是 Snowflake，按大小就是按时间；转发用转发本身的 ID。超过 2^53，用 `BigInt` 比较。
- 被设置排除的类型也参与判断，否则关掉回复的账号会一直往前翻。

首次打开时只拉最近几页（见“已定的”）：拉够就算跑完，照常更新 `caught_up_to`，更早的部分是有意不要的，不算缺口，想要就做全量扫描。

全量扫描就是没有停止点的同步，翻到 X 不再返回为止。网页时间线据说只给最近约 3200 条，更早的拿不到；以后可以从官方归档补（见“以后”）。

## 没拿到内容的帖子

有三种情况：

- **折叠的会话**：时间线的会话模块列出了整串的 ID（`conversationMetadata.allTweetIds`），但只给其中几条的内容。ArchiveX 起初没读这些 ID，漏了整串回复，同步却显示成功。
- **解析失败**：twscrape 的 `parse_tweets` 解析不了某条时只写日志、把内容转储到 `/tmp/twscrape/`，然后跳过。ArchiveX 没处理这种情况。worker 要拿页面里的 `tweet-<ID>` 条目和解析出的 ID 比对，少了的列进 `missing`。
- **转发的原帖没有内容**，只有 ID。

它们记进 `post_gaps`，和这一页的帖子在同一个事务里写入，中断也不丢，之后由补档逐个查：

- 查到了就入库，删掉这一行；作者不是被追踪账号的标成 `ignored`。
- 明确看不到的（错误 144、这条帖子自己的 tombstone、完整结束的会话里它的位置是空的）标成 `unavailable`，不再自动查。
- 其余失败按退避重试，到上限后标成 `gave_up`，页面上可以手动再试。
- **每个账号每次同步最多补固定条数**。一次全量扫描可能冒出上千条，每条都是一次 `TweetDetail` 请求。上限等实测后定。

有未补的帖子时，这次同步显示“部分完成”，不显示成功。

## 数据模型

放进 `tidemarx.sqlite`，和关注并列，共用 `accounts`、`profiles`、`auto_collect`（开关、间隔、用哪个号）和 `collect_runs`（开始、结束、结果），见 `schema.sql`。下面是帖子专用的表，草案，定稿以 `schema.sql` 为准。

```sql
-- 帖子专用的设置和进度。开关和间隔在 auto_collect。
CREATE TABLE post_settings (
  account_id   TEXT PRIMARY KEY REFERENCES accounts(account_id),
  originals    INTEGER NOT NULL CHECK (originals IN (0, 1)),  -- 含引用
  replies      INTEGER NOT NULL CHECK (replies IN (0, 1)),
  reposts      INTEGER NOT NULL CHECK (reposts IN (0, 1)),
  media        INTEGER NOT NULL CHECK (media IN (0, 1)),
  caught_up_to TEXT          -- 上一次跑完的同步里最新的条目 ID
);

-- 一次同步里帖子专用的部分，和 collect_runs 一一对应；没跑完的重启后从 cursor 接着跑。
CREATE TABLE post_runs (
  run_id     INTEGER PRIMARY KEY REFERENCES collect_runs(run_id) ON DELETE CASCADE,
  stop_at    TEXT,           -- 开始时的 caught_up_to；空 = 没有停止点
  page_limit INTEGER,        -- 拉够几页就算跑完（首次同步）；空 = 不限
  cursor     TEXT,
  newest_id  TEXT,           -- 这次见到的最新条目，跑完后写进 caught_up_to
  next_at    TEXT,           -- 等限流时，下一批什么时候拉
  items_seen INTEGER NOT NULL DEFAULT 0,
  items_new  INTEGER NOT NULL DEFAULT 0
);

-- 有自己内容的帖子，谁写的都可以（被引用、被转发的原帖也在这里）。
CREATE TABLE posts (
  post_id          TEXT PRIMARY KEY,
  author_id        TEXT NOT NULL,   -- 资料在 profiles
  kind             TEXT NOT NULL CHECK (kind IN ('original', 'quote', 'reply')),
  ref_id           TEXT,            -- 引用或回复的帖子；不是外键，内容可能没存
  reply_to_user_id TEXT,
  text             TEXT NOT NULL,
  links            TEXT,            -- t.co 对应的原地址，格式同 profiles.description_links
  posted_at        TEXT NOT NULL,
  first_seen_at    TEXT NOT NULL,
  seen_at          TEXT NOT NULL
);

-- 没被追踪的人的详情页按作者找帖子。
CREATE INDEX posts_by_author ON posts (author_id, posted_at DESC);
-- 一条帖子下面存了哪些回复和引用。
CREATE INDEX posts_by_ref ON posts (ref_id) WHERE ref_id IS NOT NULL;

-- 帖子的完整数据（twscrape 解析后的 JSON，压缩），互动数、投票、卡片等从这里读。
CREATE TABLE post_payloads (
  post_id TEXT PRIMARY KEY REFERENCES posts(post_id) ON DELETE CASCADE,
  format  TEXT NOT NULL,            -- 哪个版本的 twscrape 写的
  body    BLOB NOT NULL
);

-- 被追踪账号时间线上的一条。转发也是一条：item_id 是转发自己的 ID，post_id 是原帖。
CREATE TABLE timeline_items (
  account_id    TEXT NOT NULL REFERENCES accounts(account_id),
  item_id       TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('post', 'repost')),
  post_id       TEXT NOT NULL,      -- 不是外键：转发的原帖可能还没拿到
  at            TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (account_id, item_id)
);
CREATE INDEX timeline_items_by_time ON timeline_items (account_id, at DESC, item_id DESC);
CREATE INDEX timeline_items_by_post ON timeline_items (post_id);

CREATE TABLE post_gaps (
  account_id    TEXT NOT NULL REFERENCES accounts(account_id),
  post_id       TEXT NOT NULL,
  reason        TEXT NOT NULL CHECK (reason IN ('collapsed', 'parse', 'repost')),
  status        TEXT NOT NULL CHECK (status IN ('pending', 'unavailable', 'gave_up', 'ignored')),
  attempts      INTEGER NOT NULL DEFAULT 0,
  next_at       TEXT,
  last_error    TEXT,
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (account_id, post_id)
);

-- 媒体属于发它的那条帖子；转发不另存。
CREATE TABLE media (
  media_id   INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id    TEXT NOT NULL REFERENCES posts(post_id) ON DELETE CASCADE,
  x_media_id TEXT,                  -- X 的媒体 ID；从 ArchiveX 导入的可能没有
  position   INTEGER NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('photo', 'video', 'gif')),
  source_url TEXT NOT NULL,
  alt_text   TEXT,
  width      INTEGER,
  height     INTEGER,
  status     TEXT NOT NULL CHECK (status IN ('pending', 'done', 'failed')),
  file       TEXT,                  -- 相对 data/media/
  sha256     TEXT,
  bytes      INTEGER,
  attempts   INTEGER NOT NULL DEFAULT 0,
  next_at    TEXT,
  error      TEXT,
  UNIQUE (post_id, position)
);
```

沿用 ArchiveX 模型里被证明对的部分：转发是独立的事件；“谁写的”和“在谁的时间线上看到的”分开；媒体归内容的主人。和它不同的地方：

- **不建占位帖子。** ArchiveX 给每个只知道 ID 的回复对象、引用对象建一行空帖子，只为了满足外键。在本机的一份库里，6844 行帖子有 2971 行（43%）是这种空行，还带来了 `unknown` 作者和一套“新内容能不能覆盖旧内容”的分级。这里引用只存 ID，对不上就显示“原帖没有存下来”。
  - 回复不靠原帖也能显示成回复：`kind = 'reply'`，`reply_to_user_id` 给出“回复 @谁”，`ref_id` 给出 X 上的链接。
  - 原帖后来存下了（对方也被追踪，或被人引用、转发），读取时按 `ref_id` 自然对上，不用回头改回复。
  - 被回复的原帖不主动去抓：每条回复可能多一次请求。
- **没有单独的 `reposts` 表。** 只收被追踪账号自己的条目，所以转发的人一定是时间线的主人（本机那份库里 53 条转发无一例外），转发就是 `timeline_items` 的一行。两张观察关系表也随之合成一张。
- **原始数据进库**，不写成一堆 JSON 文件：和帖子在同一个事务里，备份和升级不用管两处。那份库的 JSON 平均每条约 2.7 KB，压缩后更小。它是源数据，不能重算。
- **翻页用 `(at, item_id)` 定位**，不用 offset：看的时候有新帖入库，offset 会重复或漏掉。

重复看到同一条帖子时更新内容和互动数，但嵌套在别人帖子里的版本字段更少时，不覆盖直接拿到的完整版本。作者、转发的原帖和已存的不一致时报错，不覆盖。

作者资料写进共用的 `profiles`。只有 handle 和名字的（被提及、被回复的人）用 `observePerson` 记，不盖掉完整的资料；handle 都进观察记录（`docs/architecture.md`“handle 是观察记录”）。

**搜索**先用 `LIKE`，和 ArchiveX 一样。better-sqlite3 带的 SQLite 有 FTS5 的 trigram 分词，但它要至少 3 个字，中文两个字的词搜不了，还是得退回 `LIKE`。慢了再加，索引是派生数据，随时可以重建。

## 媒体

- **存放**：`data/media/<帖子 ID>/<序号>.<扩展名>`，路径从 `paths.ts` 得出。先写临时文件，核对大小、算好 sha256，再改名、改状态；启动时清掉残留的临时文件。
- **Node 用自带的 `fetch` 流式下载**，不带任何 cookie，并发先定 2。这不是 X 的接口请求，不经过采集账号。
- **只下载 `https://pbs.twimg.com` 和 `https://video.twimg.com`**，重定向后也要符合：地址来自外部数据，不能让它指向内网。
- **选哪个版本**：视频取码率最高的有效版本；图片加 `name=orig`，理由见“实测结果”。
- **失败**：401、403、404 直接标成 `failed`，页面上可以手动重试；其余按退避重试。磁盘剩余空间低于下限时暂停下载并提示，帖子照常入库。
- **访问**：`GET /api/media/:id`，要登录，支持 Range（视频拖动，Safari 播放也需要）。只按库里的记录找文件，不接受路径；类型只由我们记下的种类决定，带 `X-Content-Type-Options: nosniff`。

**升级前的备份不含媒体**：`VACUUM INTO` 只管数据库，媒体太大，每次复制不现实。所以迁移步骤**不能移动、改名或删除媒体文件**，否则回滚后库和文件就对不上。帖子入库后备份也会变大，备份前要检查剩余空间。

## 前端

搬进现有外壳，用现有的路由（wouter）、`useApi`、`profiles.tsx` 和 `styles.css` 的颜色变量，不引入 ArchiveX 的 TanStack 和 Tailwind。

导航、详情页、设置和任务中心的整体安排见 `docs/modules.md`“前端”。帖子这一类要做的：

- **首页**：全部被追踪账号的时间线。
- **详情页的帖子、回复、媒体三个标签**：被追踪的账号读 `timeline_items`（含转发）；其他人读 `posts` 里作者是他的，只有碰巧存下的那些，页面上写明。
- **单帖页**（`/posts/:id`）：显示引用和回复的上下文，作者链接到详情页。
- **搜索页**加上搜帖子。
- 帖子专用的设置：存哪些类型、是否下载媒体、占用空间。
- 全量扫描要先确认，写明会发很多请求。

## 从 ArchiveX 导入

`tidemarx import-archivex <ArchiveX 的 data 目录>`，服务停着时执行。

- 只读源目录，只认 `user_version = 3` 的库；更旧的提示先用 ArchiveX 自己升级。`user_version = 3` 不代表列都齐：归档类型的三列是后加的，没改版本号，所以要按实际的列判断，没有就当作全部开启。
- ArchiveX 必须先停。Docker 部署的库在命名卷 `state_data` 里，不在 `./data`，要先复制出来；文档里给出命令。
- 导入账号和设置、帖子、转发、原始 JSON、媒体和待补记录。**不导入 cookie**，小号在设置页重新添加；导入的账号先保持关闭，由用户逐个打开。
- 占位的空帖子不导入，只留引用 ID。
- 媒体复制过来，核对 sha256。`x_media_id` 从原始 JSON 里找，找不到就留空；之后同步到同一条帖子时，先按媒体 ID、再按地址里的文件名对上，免得重复下载。
- `caught_up_to` 留空，导入的账号第一次同步不限页数（不走首次只拉几页的默认值），顺便补上 ArchiveX 可能漏掉的缺口。已有的帖子不会重复。
- 可以重复执行：已经有的跳过。结束时列出每类的源数量、导入数量和跳过原因，对不上就退出码非 0。

## 从 ArchiveX 带过来的教训

来自它的测试、`.agents/` 里的修复记录和修复提交。twscrape 相关的，对照过 0.21.1 的源码。

### 仍要处理，重写时先写成测试

| 情况 | 这里怎么做 |
|---|---|
| 折叠会话只给 ID，漏了整串回复 | 读 `allTweetIds`，记进 `post_gaps` |
| 补档没查到就当作已删除 | 只有明确的证据才算 `unavailable`；别的回复的 tombstone、整体错误、解析失败都不算 |
| 一条补档失败拖垮整页或整次同步 | 每条单独记状态，页面照常入库 |
| 查单帖被限流，时间线也跟着停 | 两个接口的锁是分开的，各自按 `retryAt` 等 |
| 提前停止翻页时没关掉生成器，小号一直锁着 | worker 里凡是可能提前退出的都用 `aclosing` |
| 关掉某类内容后，它还占着首次条数、影响停止判断 | 见“增量同步什么时候停”；已存的不删，重新打开后 `ignored` 的重新待补 |
| 引用成环、自己引用自己、嵌套过深 | worker 解析时限制深度并检查祖先，出错的那条进 `missing` |
| 转发、引用里嵌套的媒体算到外层帖子头上 | 只取这条帖子自己的媒体 |
| 视频版本地址为空，或码率缺失、为 0、不是数字 | 先去掉没有地址的，再比码率，0 是有效值。twscrape 已经丢掉没有码率的版本，剩下的仍要检查 |
| handle 改名或换了主人 | 一律按用户 ID；返回的作者不是这个账号就拒绝 |
| 错误信息里带着媒体的完整地址 | 存库前去掉 |
| 两次下载同时写同一个目录 | 各写各的临时文件，再改名 |

### 换了架构，不会再有

| 情况 | 原因 |
|---|---|
| 去重锁、重试计划、消息接管、任务状态乱序、重复的 worker 等 11 项队列问题 | 没有队列，状态只有一份（见“状态就是队列”） |
| 多个容器经 Docker Desktop 的共享目录写同一个 WAL 库，崩溃并损坏 | 只有 Node 写业务库，直接在本机文件系统上 |
| API 重启把别的进程正在跑的同步标成中断 | 调度和接口在同一个进程，控制 socket 保证只有一个 |
| 重启调度器就立刻同步全部账号 | `next_run_at` 存在库里 |

### twscrape 已经改了，或者不用照搬

| 情况 | 现状 |
|---|---|
| 接口缺 feature 时直接 `exit(1)` | 0.21.1 会补上缺的 feature 重试一次，还不行才抛 `GqlFeaturesOutdatedError` |
| 解析失败和查不到都返回 `None` | 0.21.1 的 `parse_tweet` 解析失败会抛 `ParseError`；`None` 仍不等于已删除 |
| 进程被杀后小号锁 15 分钟；关闭连接时出错，锁也不释放 | 0.21.1 **仍然如此**。ArchiveX 为此替换了 twscrape 的 `QueueClient`，还做了一套跨进程的锁记录，约占 `source.py` 的一半。不搬：最多等 15 分钟，按 `retryAt` 重试就能恢复，不值得改 twscrape 的内部 |

## 实测结果

2026-12，用一个小号拉一个高频公开账号的时间线 8 页（twscrape 0.21.1）。

1. **游标不依赖进程**：退出后另起进程，拿第 5 页的游标去要，内容和当时完全一样。能放多久不去测：游标失效就从头翻到停止点，已存的帖子不受影响，只是多花请求。
2. **每页约 20 条自己的条目**，加上会话里别人的，共 20～28 条；页与页不重复。每页都带着一条置顶（`TimelinePinEntry`），不只第一页，判断停止和统计时要排除它。
3. **顺序大体从新到旧，会话里会乱**：8 页里有 1 页会话模块中一条比前一条新。整页判断停止不受影响。
4. **限流很宽**：`UserTweetsAndReplies` 每个窗口 500 次，翻完网页给的约 3200 条大约 160 页，一个窗口就够。限制速度是为了小号安全，不是额度不够。
5. **twscrape 的 `parse_tweets` 会少列条目，不是解析失败**：同一页里既是条目、又被转发的帖子，它只附在那条转发的 `retweetedTweet` 里，不单独给出（被引用的也可能这样）。8 页里有 14 条，其中 1 条是账号自己的。所以 worker 要按页面条目的 ID 核对，先从附带的内容里取，都没有才算 `missing`，免得漏掉，也免得为页面上已有的内容再发一次 `TweetDetail`。
6. **图片必须加 `name=orig`**：原地址多半是缩小版，抽查 8 张有 5 张不同（如 915×1200 和 3124×4096）。ArchiveX 存原地址却拿到了大图，应当是 gallery-dl 下载时自己换的；这边不用 gallery-dl，要自己加。

折叠会话的待补量在这 8 页里只有 1 条，换别的账号可能多得多，补档上限等跑起来再定。

## 分步

`docs/modules.md`“分步”里帖子之前的几步都做完了，从这里开始。

每一步都跑完整测试。表结构一旦随正式版发布就要一直带迁移，所以**第 1～4 步在一个分支上做，读写都跑通了再合进 `main`**；期间 `main` 照常修 bug、发版。

1. **实测**（已完成，见上一节）。
2. **抓取和入库**：协议和契约样例、worker 的两个接口、表结构和迁移步骤、调度、增量停止、补档。完成标准：“仍要处理”表里和抓取有关的各项都有测试；同步到一半杀掉进程，重启后没有缺口。
3. **页面**：设置、任务中心、首页时间线、详情页的帖子和回复、单帖。
4. **媒体**：下载、访问接口、媒体页、占用空间。做完合进 `main`，先发预发布版。
5. **搜索**帖子。
6. **导入 ArchiveX**：在它的数据副本上走通，核对数量。
7. **收尾**：README 和 `AGENTS.md` 的定位、风险说明；ArchiveX 的仓库写明已并入并归档。

第 6 步走通之前 ArchiveX 照常运行，只修 bug、不加功能。**两边不要用同一个小号。**

## 已定的

- **媒体默认下载**，设置页写明占用空间：帖子没了以后，媒体通常最难找回。
- **首次打开只拉最近几页**，全量扫描由用户自己点，避免小号一上来就发大量请求。
- **媒体直接下载，不走代理**；**被回复的原帖不主动去抓**。两项以后要不要加，见 `docs/TODO.md`“帖子：先不做的”。

## 以后

- **从官方归档导入自己的帖子**：可以补上时间线拿不到的旧帖，做法见 `docs/modules.md`“官方归档 zip”。
- 帖子互动数的历史、定期复查帖子还在不在。
- 导出。
