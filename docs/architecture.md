# 架构

追踪自己能登录的 X 账号的 follower / following 变化。第一版的数据只来自 X 官方的账号数据归档（zip）。以后再按需要接官方 API（包括 Account Activity webhook）、GraphQL 和无头浏览器。

## 形态与部署

- 一个 Node 进程同时提供 React 前端（构建出的静态文件）和 API（Hono），数据存在一个 SQLite 文件里（better-sqlite3）。跑在用户一台常开的机器上。
- 远程访问走 Cloudflare Tunnel，前面挡一层 Cloudflare Access：家里的机器不开放端口，手机也能打开，不用自己做注册和登录。进程默认只监听 127.0.0.1。数据按 X 账号 ID 分开存，一个人可以管理多个账号。
- **为什么不用 Cloudflare Workers + D1**（最初选的就是它，骨架搭好后又换掉了）：选 Workers 是看中它一直在线、能可靠地接收 webhook。后来想清楚了，名字、头像这些资料，以及以后的 GraphQL 数据源，都要从一台常开的机器上发请求（走 WARP，见“以后的数据源”）。既然整个系统反正离不开这台机器，Workers 的在线优势就只剩接收官方 webhook 一项。它带来的代价却一直在：采集器要先问 Worker 要待查的 ID、查完再推回去，绕一圈；D1 有写入额度；wrangler 和 Workers 测试环境也要维护。换成 Node 后，采集、存储、接口都在同一台机器上。代价是机器关着的时候看不到数据，webhook 也收不到。
- 前后端代码分目录（`src/web`、`src/server`、共用的 `src/archive`），但放在同一个 npm 包里，用两份 tsconfig 隔开类型（前端没有 Node 类型，后端没有 DOM 类型）。生产环境下由同一个进程提供页面，前端请求 `/api` 是同源请求，不用配 CORS。
- 开发时 Vite 提供前端并把 `/api` 转发给 `tsx watch` 跑的 Node 服务，`npm run dev` 一条命令同时启动两边。
- 只存区间表，不另存原始列表。区间表本身就能还原每一次快照（见下文）。

### 数据库版本

- 迁移文件放在 `migrations/NNNN_名字.sql`，编号从 1 开始连续。数据库当前的版本记在 SQLite 的 `user_version` 里。
- 启动时自动执行没跑过的迁移：每个迁移在一个事务里执行，失败就整体回滚，版本号不变。迁移前先用 `VACUUM INTO` 把数据库备份到 `<文件>.bak-v<旧版本>-<时间戳>`。
- 数据库的版本比代码新时（例如旧代码打开了新数据），拒绝打开，不带着数据降级。
- 第一个版本发布后，按 `docs/data-versioning.md` 处理：已经发布的迁移文件不再修改。

## 归档格式（以 `.local/twitter-archive-example/` 为准）

- `data/manifest.js`：`window.__THAR_CONFIG = {...}`。
  - `userInfo.accountId`：这份归档属于哪个账号。
  - `archiveInfo.generationDate`：用作快照时间。
  - `archiveInfo.isPartialArchive`：部分归档。
  - `dataTypes.<类型>.files[]`：每种数据的文件名、全局变量名和条数。一种数据可能被拆成多个 part，所以按 manifest 列出的文件逐个读，不要写死文件名。
- `data/follower.js` 和 `data/following.js`：`window.YTD.<类型>.partN = [{ follower: { accountId, userLink } }, ...]`。
  - 只有 ID，没有 handle、显示名、头像，这些资料要以后从别的数据源补。
  - **按关注时间倒序排列（越往下越早）**，已用真实归档确认。
- 原始文件虽然是 `.js` 后缀，但 `=` 后面是严格的 JSON（已对照原 zip 确认）。解析时去掉 `=` 前面的部分，直接用 `JSON.parse`，失败就报格式错误。不用 `eval`，也不兼容 JSON5 这类宽松格式。
- ID 超过 2^53，全程按字符串处理，不转成数字。
- 解析导入数据时，按 manifest 里的 `count` 核对条数，对不上就拒绝导入。同一个列表里有重复 ID 也拒绝。
- 多个 part 按 manifest 里列出的顺序首尾相接（假设 part0 最新）。手上的真实归档只有一个 part，这一点还没验证过。
- `isPartialArchive` 为 true 的归档暂时拒绝导入：还不清楚部分归档里会缺哪些数据。
- 有些工具重新打包时会多套一层目录（如 `twitter-xxx/data/...`），所以以 `data/manifest.js` 所在的位置作为归档根目录。

### 代码里怎么读

- `src/archive/snapshot.ts` 的 `readSnapshot(files)` 产出 `Snapshot`：`{ account, takenAt, followers[], following[] }`，列表越靠前越晚关注。以后的数据源（API、GraphQL）也产出同样的结构，后端只认它。
- `files` 是 `ArchiveFiles`，只有一个 `readText(归档内路径)` 方法。zip（`zip.ts`，用 zip.js，只解压被读到的条目）、解压后的目录、测试用的合成归档（`testing/fakeArchive.ts`）各自实现它，解析逻辑不关心文件从哪来。
- 结构校验用 zod，只校验用到的字段。错误统一抛 `ArchiveError`，`message` 是给用户看的中文，写明哪个文件、哪里不对。

## 导入链路

1. 在浏览器里用 zip 库流式读取归档，只解出 manifest、follower、following。归档可能有几 GB，而且含私信等隐私内容，不能整包上传。
2. 前端只做解析和格式校验，把 `{ accountId, generationDate, followers[], following[] }`（按原顺序）发给 API。
3. 后端负责所有比对和写入。同一件事只在后端算一次，前端不做差异计算。
4. 同一个账号的导入按 `generationDate` 排序。比已有导入更早的归档（补导历史）第一版先拒绝，记入 TODO。

## 数据模型

- `accounts`：被追踪的账号，资料取自最近一次导入的 manifest。
- `imports`：每份归档一行，同时包含 follower 和 following 两份列表。记录账号、序号 k（每个账号从 1 开始）、`generationDate`，以及两份列表各自的条数。
- `relations`（区间表）：`(账号, 类型, 对方ID, 开始导入 k0, 结束导入 k1 或空, 排序键)`。
  - 第 k 次导入的快照，就是所有满足 k0 ≤ k 并且（k1 为空或 k < k1）的行，按排序键降序排列。区间表加导入记录能完整还原每一次快照，所以它就是源数据，不另存原始列表。
  - 排序键：持续存在的关系相对顺序不变；新出现的区间排在当前所有区间之上。

### 比对一次新导入（第 k 次）

- 新列表 = 新增的关系（在顶部）+ 延续下来的关系（保持原来的相对顺序）。
- 在新列表的“延续部分”里按旧排序键求最长递增子序列。不在这个子序列里的人，说明在两次导入之间**取关后又关注了**：结束旧区间，开一段新区间。
- 新出现的 ID 如果不在顶部而是夹在中间，说明违反了“新关注在顶部”的假设，记为异常，并在导入结果里显示出来，不默默吞掉。

### 时间精度

- 变化只能精确到“发生在第 k-1 次和第 k 次导入之间”，界面按区间显示，不编造具体时间。
- 关注时间的下界：对方的 ID 是 Snowflake，里面带着注册时间。排在位置 i 的人，关注时间不早于 i 及其下面所有人里最晚的注册时间。首次导入也能估算这个下界；上界是 `generationDate`。这个值可以从区间表和 ID 算出来，不存储。

## 隐私

- 真实的归档和含他人 ID 的数据只放在 `.local/`，测试用合成数据。

## 以后的数据源（还没做）

- **导入接口与数据源无关**：后端只接收“账号 + 快照时间 + 按顺序排好的 follower 和 following ID 列表”。比对和存储只有一份实现，加数据源不改后端。
- **GraphQL 怎么接还没定**，有两条路：
  - 直接用 twscrape，做成独立的 Python 采集器，只负责拉列表并推给导入接口，后端和前端仍然是 TS。
  - 照着 twscrape 1:1 用 TS 重写。请求头、客户端校验参数（如 `x-client-transaction-id`）、query ID、请求节奏都要和它一致，它更新时要跟着改。
  - 定这件事的依据：用户的另一个项目用 twscrape 每 6 小时扫几百个账号，跑了几个月没出问题；而自己拼请求的 Swift 下载器用了一段时间后，账号发帖被 shadowban。所以不论选哪条，都不能脱离 twscrape 凭感觉自己写。
- **请求从这台常开的机器发出，走 WARP**：用户的 twscrape 项目一直这样跑，几个月没出问题。WARP 和 Cloudflare Worker 的出口同属 AS13335，但 Worker 发出的请求会被自动加上 `CF-Worker` 头，出口 IP 和机房还会随请求漂移，所以不用 Worker 发 X 的请求（这也是不选 Workers 的原因之一）。
- **用小号查**：公开账号的 follower 列表用任何登录账号都能查，采集器的账号池用小号，被追踪的大号本身不碰非官方接口。
- **翻页拉取期间列表会变**：拉一个大账号要翻很多页，这期间有新关注或取关，列表可能重复或漏掉几条。接入时要处理（例如去重，并把这次快照标记为“非原子”）。
- **名字、头像等资料单独补全**：比对只用 ID。资料存在单独的表里，只给需要的人补全（新增、取关的人，以及用户点开查看的人），可以来自官方 API 的用户查询（第三方资料说每个用户约 $0.01，用之前去 docs.x.com 核实）、GraphQL，或归档的 `tweets.js` 里 @ 过的人。没补上的人显示 ID，并链接到 `x.com/i/user/<id>`。
- 官方 Account Activity webhook 要求有一个公网能访问的地址：通过 Cloudflare Tunnel 可以接收，但机器关着时会漏收，所以只能当作补充数据源，不能当成唯一的数据来源。

## 依赖版本

`package.json` 里的版本都固定到确切版本，`package-lock.json` 一起提交。选版本时只用发布满两周的版本，并核对过彼此的 peer 依赖。

- `vite` 8.4.0、`@vitejs/plugin-react` 6.3.0：一起升级，升级后跑 `npm run check`、`npm run build`，并用 `npm run dev` 访问一次 `/api/health`。
- `vitest` 4.1.12：升级后跑 `npm test`。
- `better-sqlite3` 13.2.0：原生模块，升级 Node 主版本后要重新安装依赖。它自带的 SQLite 版本（现在是 3.54.1）随包变化，升级后跑 `npm test`。类型定义 `@types/better-sqlite3` 9.6.0 落后于主版本，但 API 没变，以 `npm run typecheck` 能通过为准。
- `hono` 4.13.23、`@hono/node-server` 2.1.11：一起升级，升级后跑 `npm run check`，并用 `npm start` 访问一次首页和 `/api/health`。
- `tsx` 4.23.15：开发和生产都用它直接运行 TS（`npm start`），所以放在 dependencies 里。
- `concurrently` 10.0.7：只用于 `npm run dev` 同时启动两个进程。
- `typescript` 7.0.2（原生版 tsc），只负责类型检查，构建不经过它。
- `hono` 停在 4.x：5.0 发布还不到两周。
- Node：`engines` 要求 >= 22.12（better-sqlite3 13 要求 22 以上）。
- `@zip.js/zip.js` 2.25.0：读取归档 zip，浏览器和 Node（测试）都能用。升级后跑 `npm test`，并在浏览器里选一个真实 zip 走一遍。
- `zod` 4.6.7：校验归档结构，以后也用来校验 API 的请求体。升级后跑 `npm test`。
