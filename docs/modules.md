# 账号存档：共用部分和各类数据

> **状态：设计稿，还没有实现。** 实现后把成真的部分并进 `docs/architecture.md`，两份不同时描述同一件事。

tidemarx 从“追踪关注变化”变成“X 账号的本地存档”。**账号是中心，关注和帖子是并列的两类数据**，谁也不是谁的附加功能；以后加别的公开信息，或者从官方归档 zip 里读更多内容，也是同样地加一类。

```
              账号、资料、采集账号、调度、任务、登录、外壳
              ┌───────────────┼───────────────┐
            关注             帖子          以后的某一类
     快照、变化、列表   时间线、媒体、补档
              └───────────────┼───────────────┘
              来源：twscrape 采集 ／ 官方归档 zip
```

ArchiveX 并进来就是“帖子”这一类，设计见 `docs/posts.md`。

## 规则

- **每一类都可以单独用。** 只看关注、只存帖子、两样都要，都是正常状态；没开的那一类不发请求，也不让页面显得没设置完。
- **各类之间不互相引用。** 帖子的代码不读关注的表，反过来也一样，只经过账号和资料相连。要把几类放在一起的地方（账号概览、单人页、任务中心）在上一层拼。
- **共用的只放真正相同的东西**：账号、资料、采集账号、开关和间隔、运行记录。数据本身各有各的表和入库规则，不做通用的“条目”表：关注要整份列表比对，帖子一页一页地收，硬套一个模型两边都别扭。
- **不做插件机制。** 有哪几类写在代码的一个列表里，加一类就是加目录、加表、加页面。等有第三类时再看哪些该抽出来。

## 现在哪些地方以关注为主

| 现状 | 改成 |
|---|---|
| 没有快照的账号，所有账号页都显示“还没有快照”（`routes.tsx` 的 `AccountRoutes`） | 账号存在就能进，各类自己显示空状态 |
| 概览、变化、列表直接占着账号的一级导航 | 收进“关注”，和“帖子”平级；概览汇总各类 |
| `auto_collect`、`collect_runs` 一个账号只有一种采集 | 加 `kind`，关注专用的列拆出去 |
| `events`、`snapshots` 名字通用，内容只有关注 | 改名 `follow_events`、`follow_snapshots` |
| 导入归档 = 导入一次关注快照 | 归档里有几类就分几类处理，各自成败 |
| “追踪一个账号”等于追踪它的关注 | 先找到账号，再选要存哪几类 |
| 账号的 handle、名字取自最近一次快照 | 任何来源都能更新，以较新的为准 |
| “没有快照”的账号可以删 | 哪一类都没有数据才可以直接删 |

## 数据模型

草案。改动现有的表要写迁移步骤（`docs/data-versioning.md`），已有的行都是 `kind = 'follows'`。

```sql
-- 某个账号的某一类数据怎么自动采集。没有这一行 = 关闭。
CREATE TABLE auto_collect (
  account_id     TEXT NOT NULL REFERENCES accounts(account_id),
  kind           TEXT NOT NULL,      -- 'follows'、'posts'；取值由代码校验，加一类不用重建表
  via            TEXT NOT NULL CHECK (via IN ('alt', 'self')),
  interval_hours INTEGER NOT NULL,
  jitter_percent INTEGER NOT NULL,
  align_to_day   INTEGER NOT NULL CHECK (align_to_day IN (0, 1)),
  phase          TEXT NOT NULL CHECK (phase IN ('off', 'trial', 'on')),  -- trial 只有关注用
  next_run_at    TEXT,
  PRIMARY KEY (account_id, kind)
);

-- 每次采集一行，任务中心只读这一张。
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
CREATE INDEX collect_runs_by_account ON collect_runs (account_id, kind, run_id);

-- 关注这一类专用的部分，原来在 collect_runs 里。帖子的对应表是 post_runs。
CREATE TABLE follow_runs (
  run_id      INTEGER PRIMARY KEY REFERENCES collect_runs(run_id) ON DELETE CASCADE,
  result      TEXT,
  snapshot    TEXT,
  snapshot_id INTEGER REFERENCES follow_snapshots(snapshot_id)
);
```

关注的事件和比对算法不变，只改表名。

服务重启时，各类自己决定没跑完的怎么办：关注列表要完整才有用，只能重来；帖子从游标接着拉。

## 调度

所有类共用一个小号池，一次只做一件事。**先后只看这件事有多急，不看属于哪一类**：

1. 用户正在等的（添加账号、试跑、手动同步）
2. 到点的定时采集，不分类别，先到点的先做
3. 补漏（帖子的补档、查资料）
4. 全量扫描

能分批的每做完一批就重新排。关注列表不能拆开，轮到它时会一直占到拉完。各类的具体做法见各自的文档。

## 官方归档 zip

zip 是一种来源，不属于关注。它能给关注一次快照，以后也能给帖子和别的类。

- **按类读**：先读 `manifest.js` 和账号，再由各类读自己的文件，互不依赖。`src/archive/snapshot.ts` 现在的 `readSnapshot` 变成关注那一类的读法。
- **导入前让用户选**：列出这份归档里认得的类和条数，勾选后才读取、上传。现在“zip 只在浏览器里解析，只上传关注列表”的承诺改成“只上传你勾选的”，README 同一次提交里改。
- **各类自己提交、自己报告结果**：关注比最新快照旧时只核对，不影响同一份归档里的帖子照常导入。
- **同一条数据可能有两个来源**：各类自己定规则。帖子按 ID 合并，归档补上时间线拿不到的旧帖。
- **私密内容默认不碰**：归档里还有私信、登录 IP、手机号、邮箱、广告画像等。读哪些用白名单，不认识的一律不读；要加私密的类，得单独由用户决定。

归档的 manifest 里列着的类型，以后可能有用的：`tweets`、`noteTweet`（长文）、`deletedTweets`、`like`、`profile`、`screenNameChange`、`block`、`mute`、`listsCreated`。除了关注，**其他文件的格式都还没看过真实样例**，做之前要先看。

## 以后可能加的类

只列出来检验上面的结构放不放得下，不是计划：

- **资料的变化**：名字、handle、头像、简介的历史。`profiles` 只存最近一次，作为共用缓存不变，历史另建表。采集时顺带就能拿到，不多发请求。
- **自己的点赞、拉黑、静音**：只能来自归档，没有自动采集。所以一类数据不一定有 `auto_collect`。
- 列表（Lists）等其他公开信息，先确认 twscrape 有现成的请求。

## 前端

- **导航**：概览、关注、帖子、任务、设置。手机底部导航正好 5 项；再加类时放进账号页里的标签，不再加一级导航。
- **概览**：账号的首页，每一类一块摘要（关注：人数和最近变化；帖子：最近几条和总数），没开的只留一行入口。现在概览页的趋势图和快照历史搬到“关注”。
- **关注**：趋势、变化、列表三个标签。**帖子**：见 `docs/posts.md`。
- **地址**：`/accounts/:id/follows/...` 和 `/accounts/:id/posts/...`，旧地址跳转过去。
- **添加账号**：按 handle 找到后，勾选要存哪几类，都不预先勾上；也可以导入归档。
- **设置**：按账号列出，每个账号下各类一行：开关、间隔、用哪个号。

## 代码

- `src/server/follows/`：`diff.ts`、`store.ts` 里关注的部分、`collector.ts` 里试跑和写入快照的部分。
- `src/server/posts/`：帖子。
- 顶层留共用的：账号、资料、调度、登录、设置、更新。
- `src/web/pages/` 照样分 `follows/`、`posts/`。
- worker 的 `/collect` 改名 `/follows/collect`，和 `/posts/...` 对称。Node 和 worker 总是一起发布，不用兼容旧名。

## 分步

先把现有的关注搬到自己的位置上，再加帖子，免得帖子先长在旧结构上：

1. **后端整理**：拆目录、改表和迁移、调度换成按急缓排。功能不变，现有测试只改名字和路径，另加迁移测试。
2. **前端整理**：导航、概览、新地址和跳转、设置页。这时只有关注一类，概览只显示它，不放“帖子”的空入口。
3. **帖子**：按 `docs/posts.md` 的分步做。
4. **归档按类导入**：接第二类（帖子）时再改导入，先看真实样例。

第 1、2 步可以各自合进 `main`，不用等帖子。README 和 `AGENTS.md` 的定位等帖子能用了再改，不提前宣传。
