# 架构

追踪自己能登录的 X 账号的 follower / following 变化。第一版的数据只来自 X 官方的账号数据归档（zip）。以后再按需要接官方 API（包括 Account Activity webhook）、GraphQL 和无头浏览器。

## 形态与部署

- 一个 Cloudflare Worker 同时提供 React 前端（静态资源）和 API（Hono）。数据库只有一个 D1。
- 选 CF 的理由：不用自己维护服务器；以后接 webhook 时不会因为服务器宕机漏收事件。
- 前后端代码分目录（`src/web`、`src/worker`、共用的 `src/archive`），但放在同一个 npm 包里，不拆成 workspaces。原因：Cloudflare 官方的 Vite 插件就是按一个包设计的，开发时前端和 Worker 跑在同一个开发服务器里；前端请求 `/api` 是同源请求，不用配 CORS，Access 也只需要保护一个域名。拆包的主要好处是依赖隔离，现在两份 tsconfig 已经做到了。以后要把前端单独部署，只需单独构建 `src/web`。
- 不用 R2。区间表本身就能还原每一次快照（见下文），不需要另存原始数据。
- 只给自己用：在前面挡一层 Cloudflare Access，不自己做注册和登录。数据按 X 账号 ID 分开存，一个人可以管理多个账号。
- 本地开发用 `@cloudflare/vite-plugin`，一条命令同时跑前端和 Worker；D1 在本地模拟，不需要连云端。wrangler 的命令都包在 npm scripts 里。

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
- 解析导入数据时，按 manifest 里的 `count` 核对条数，对不上就拒绝导入。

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

## 依赖版本

`package.json` 里的版本都固定到确切版本，`package-lock.json` 一起提交。选版本时只用发布满两周的版本，并核对过彼此的 peer 依赖。

- `vite` 8.4.0、`@vitejs/plugin-react` 6.3.0、`@cloudflare/vite-plugin` 1.70.2、`wrangler` 4.168.0：这几个一起升级。`@cloudflare/vite-plugin` 要求 `wrangler` 版本不低于它自己依赖的那个（1.70.2 要求 `^4.168.0`），所以先查好插件的要求，再定 wrangler 的版本。升级后跑 `npm run check`、`npm run build`，并起开发服务器 `curl /api/health`。
- `vitest` 4.1.12 和 `@cloudflare/vitest-plugin` 1.10.1：插件自带 miniflare/workerd，它支持的最新日期决定了 `compatibility_date` 最晚能设到哪天（见 AGENTS.md“已知坑”）。升级后跑 `npm test`。
- `wrangler.jsonc` 的 `compatibility_date` 固定为 2026-11-01，免得运行时行为跟着 Cloudflare 的更新悄悄变化。推后这个日期时，先读 Cloudflare 的兼容性变更说明，再跑 `npm run check`。
- `typescript` 7.0.2（原生版 tsc），只负责类型检查，构建不经过它。
- `hono` 停在 4.x：5.0 发布还不到两周。
- `@zip.js/zip.js` 2.25.0：用于在浏览器里流式读取归档。
