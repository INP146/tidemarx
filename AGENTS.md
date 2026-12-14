# x-follower

追踪自己能登录的 X 账号的 follower / following 变化：导入 X 官方的账号数据归档（zip），按导入记录新增、取关和“取关后又关注”。Web App，前端 React，后端 Cloudflare Worker（Hono）+ D1，只给自己用。

功能边界与设计决定见 `docs/` 下的各份文档，已知缺口和暂缓的改进见 `docs/TODO.md`。

## 结构
设计与取舍见 `docs/architecture.md`。前后端代码分目录，但放在同一个包里，由同一个 Worker 部署（理由见该文档“形态与部署”）。
- `src/web/`：前端（React），只在浏览器里跑。类型检查用 `tsconfig.web.json`（有 DOM，没有 Worker 类型）。
- `src/worker/`：后端（Hono），`index.ts` 是 Worker 入口，路由都在 `/api` 下。类型检查用 `tsconfig.worker.json`。`Env` 类型由 `wrangler types` 从 `wrangler.jsonc` 生成到 `worker-configuration.d.ts`，这个文件不提交。
- `src/archive/`：前后端共用的纯逻辑和类型（归档格式、ID），不依赖 DOM，也不依赖 Worker。单元测试 `*.test.ts` 放在被测文件旁边。
- `migrations/`：D1 表结构，按序号编号的 SQL 文件。
- `test/`：Worker 集成测试，跑在本地 workerd 和模拟的 D1 里。`apply-migrations.ts` 在每个测试文件运行前建表。
- 配置：`wrangler.jsonc` 管 Worker、静态资源和 D1 绑定；`vite.config.ts` 管开发和构建；`vitest.config.ts` 定义两个测试项目（unit / worker）。
- `.local/` 只留在本机的文件（已被 git 忽略）：临时脚本、调试输出、截图、下载的数据等，不提交。

## 构建与测试
```sh
# 安装依赖（用 npm 11，原因见“已知坑”）
npx npm@11.6.2 ci

# 本地开发：前端、Worker、本地 D1 一条命令启动
npm run db:migrate:local   # 第一次运行或新加了迁移时
npm run dev

# 构建
npm run build

# 完整测试（类型检查 + 全部测试）
npm run check

# 只跑一部分（快速迭代时）
npx vitest run --project unit             # 只跑纯逻辑
npx vitest run --project worker           # 只跑 Worker 集成测试
npx vitest run src/archive/userId.test.ts # 只跑单个文件
```
- 不开浏览器也能验证 API：`npx vite --port 5179 --strictPort` 起开发服务器，用 `curl localhost:5179/api/...` 调用，验证完结束进程。
- 真实归档样例在 `.local/twitter-archive-example/`（已脱敏，只留了几条），不提交。测试用合成数据。

## 约定
- 用中文回答用户。
- 文档跟着代码走：改了 `docs/` 或本文件描述的行为、结构或边界，就在同一次提交里改文档；补上 `docs/TODO.md` 里的某个缺口后，删掉那一项。不另写“交接/现状”汇总文档，这种文档没人维护，很快就会过时。
- 测试按改动范围分级，提交前（或一组改动收尾时）跑一次完整测试：
  - 只改 `src/archive/`：`npx vitest run --project unit`
  - 改 `src/worker/`、`migrations/` 或 `wrangler.jsonc`：`npx vitest run --project worker`。改了 `wrangler.jsonc` 还要跑 `npm run typecheck`
  - 只改 `src/web/`：`npm run typecheck`，必要时起开发服务器看一眼
  - 收尾或提交前：`npm run check`
- 可以直接做、不用先问：安装依赖，跑本地开发服务器和本地 D1，改本地数据库。
- 必须由用户决定：`npm run deploy`、`npm run db:migrate:remote`（会动线上数据）、在 Cloudflare 上创建或删除资源、改 Cloudflare Access 设置、提交和推送。

## 流程
- **一次改动的收尾顺序**：先跑与改动范围对应的测试，再（若是实质改动）装到开发环境，最后在用户要求时提交。测试失败就如实报告，不要跳过。
- **提交**：
  - 一个提交只做一件事，相关的文档、测试和代码放在同一个提交里。
  - 提交说明用英文祈使句，写行为上的变化，不写改了哪些文件。例如 `Keep whole words when a slid long press lifts mid-word`，不写 `update foo.swift`。
  - 用户没要求时不提交，不推送。
- **大改动分步做**：先说明取舍，再一次只动一块（拆一个模块、迁一个子系统），每一步都跑完整测试，跑通再做下一步，不要攒成一个大提交。
- **依赖与外部数据**：
  - 固定到确切版本（必要时固定到某个提交），并在旁边写明为什么固定，以及升级时要跑哪些测试。
  - 外部数据源固定版本，并记录校验哈希，保证任何时候都能重建出相同的结果。
  - 升级以后，如果输出变了，按“不可逆的东西”一节处理。
- **发布**：流程见 `docs/release.md`。AI 可以准备和校验，但不定版本号、不打 tag、不推送；推送 tag 前要确认完整测试已经跑完并且通过。
- 实现上面这些流程（发布脚本、CI、数据迁移）时，先看 `.local/examples/` 里的参考实现（对照表见 `.local/README.md`），照着它的结构改写。
<!-- 项目特有的流程加在这里，例如：开发版怎么装到设备或预览环境、分支与 PR 的规则、部署到哪里。 -->

## 不可逆的东西（必读）
<!--
指丢了就找不回、改了就收不回的东西：用户数据格式、对外 API、已发布的版本、生产环境、密钥。
每一项写清楚：
- 改动前要读哪份文档（持久化数据见 docs/data-versioning.md，发布见 docs/release.md）
- 要做什么（迁移步骤、版本号、兼容层）
- 由哪个检查兜底（测试、脚本 check、CI）。规则只写在文档里不够，能让测试或脚本拦住的就让它们拦住。
- 哪些状态看起来不对、但是有意为之，不要去“修正”
没有这类东西就删掉本节。
-->

## 设计原则（教训）
- 不追求最小实现。有成熟架构就直接采用，有可用的开源库就优先评估并使用，不要从头自己实现。动核心机制之前，先查成熟方案的做法，偏离时写明理由。不要因为改动最小，就在不合适的地基上叠功能。
- 遇到与假设不符的平台限制时，先停下复查架构假设是否还站得住，而不是绕过限制继续堆特例。需要较大重构时，先向用户说明取舍再动手。
- 同一件事只留一个事实来源。不能一处算、另一处重算，再靠测试保证两者一致。
- 测试通过不等于设计可靠：只覆盖了样例和少数参数的测试，挡不住结构性隐患。
<!-- 项目自己的教训加在这里，写法是“发生了什么 → 由此得出的规则”。用户纠正过一次的做法，也写进来。 -->

## 已知坑
- **npm 10.9 安装 vitest 4 时报 `Cannot read properties of null (reading 'edgesOut')`**：这是 npm 10 解析可选 peer 依赖时的 bug（2026-12 实测，Node 22.23 自带的 npm 10.9.9）。改用 `npx npm@11.6.2 i ...` 安装就行。
- **`@cloudflare/vitest-pool-workers` 已改名为 `@cloudflare/vitest-plugin`**：旧包不再更新，它自带的 workerd 不支持较新的 `compatibility_date`，测试一启动就报 `requires compatibility date ...`。换用新包即可，导入的 API（`cloudflareTest`、`readD1Migrations`、`cloudflare:test`）没变。
- **测试里用的 workerd 可能比 wrangler 的旧**：`@cloudflare/vitest-plugin` 自带一份 miniflare/workerd，版本不一定和 wrangler 的一致。`compatibility_date` 不能晚于两者中较旧的那个所支持的日期。
- **编辑器会把解压出来的归档文件改成非 JSON**：在 IDE 里打开 `data/*.js` 并保存（可能是保存时自动格式化），会把它改成键名不带引号、带尾逗号的 JS 写法，`JSON.parse` 就解析不了了。原始 zip 里是严格 JSON。要确认原样，用 `unzip -p <归档>.zip data/follower.js | head -c 300` 直接看 zip 里的内容；测试夹具以 zip 里的原始内容为准。
<!-- 平台或库的反直觉行为。每条写：现象、实测环境（系统/版本）、怎么绕开或怎么排查。 -->
