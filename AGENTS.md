# tidemarx

追踪 X 账号的 follower / following 变化：自己的号导入 X 官方的账号数据归档（zip），也可以用小号定时采集（公开账号不用归档，按 handle 添加），按每次快照记录新增、取关和“取关后又关注”。自托管的 Web App：前端 React，后端 Node（Hono）+ SQLite，每个人装一份在自己的机器或服务器上（单用户，网页自己有密码登录），远程访问走 Cloudflare Tunnel 或带 HTTPS 的反向代理。仓库公开，MIT 许可；面向使用者的说明在 `README.md`。

功能边界与设计决定见 `docs/` 下的各份文档（安装与运行的设计见 `docs/install.md`），已知缺口和暂缓的改进见 `docs/TODO.md`。

## 结构

设计与取舍见 `docs/architecture.md`。前后端代码分目录，但放在同一个包里，生产环境由同一个 Node 进程提供（理由见该文档“形态与部署”）。

- `src/web/`：前端（React），只在浏览器里跑。类型检查用 `tsconfig.web.json`（有 DOM，没有 Node 类型）。
  - `App.tsx`：入口，先确认已登录（没登录只显示登录页），再取全站设置、设好时区，然后进外壳。
  - `shell/`：外壳（照 X 网页版），样式搬自同一作者的 ArchiveX（MIT）的前端，见 `docs/architecture.md`“前端”。`shell.tsx`：布局（左栏、内容区、账号页的右栏）、导入归档；`nav.tsx`：全站的导航（左边导航、“追踪账号”按钮、退出登录，手机上的顶栏、底部导航和抽屉）；`trackAccount.tsx`：“追踪一个账号”对话框（按 handle 添加并选要存哪几类、导入归档，见 `docs/architecture.md`“开始追踪一个账号”）；`routes.tsx`：内容区的路由（wouter）；`accountsContext.ts`：共用的账号列表；`importArchive.tsx`：读 zip 和导入提示；`collapsingTopbar.ts`：手机上顶栏随滚动收起。
  - `pages/`：`Login`（登录页，见 `docs/architecture.md`“登录”）、`Home`（首页，全部被追踪账号的帖子）、`PostPage`（单帖）、`Accounts`（被追踪账号的列表，停止追踪的单独一组）、`Notifications`（全站有变化的快照）、`Search`（搜本地的人和帖子）、`Stats`（储存空间，和各类存了多少条）、`Overview`（指标、趋势图；最近变化、快照历史在右栏，右栏收起时才放在这里）、`Changes`（全部变化，可筛选，可限定日期范围或两次快照之间）、`Relations`（列表：关注者、关注、互关三个 tab）、`Person`（任何人的详情页，仿 X 主页：资料、帖子、回复和全站的事件）、`Welcome`（还没有数据时）、`settings/`（设置页，只放全站的设置：`Settings.tsx` 是页面本身（含时区），图片和视频占用的空间在 `mediaStorage.tsx`，帖子的同步分组在 `postGroups.tsx`，采集账号的列表在 `logins.tsx`、添加和修改的对话框在 `addLoginDialog.tsx`、`loginDialogs.tsx`，几处共用的输入框、下拉选择、对话框外壳和提示在 `parts.tsx`，版本和网页上的更新在 `update.tsx`；见 `docs/architecture.md`“以后的数据源”）、`tasks/`（任务中心：`Tasks.tsx` 是页面本身和“记录”标签，“进度”标签在 `progress.tsx`，一次采集的那一行和进度条在 `runs.tsx`）。
  - `collect/`：一个账号的采集设置，账号列表的“···”和详情页的按钮弹出同一个面板 `collectPanel.tsx`，里面每类一行：`followCollect.tsx`、`postSync.tsx`，共用的开关、用哪个号，和关注的间隔在 `schedule.tsx`，“停止追踪”的确认在 `untrackDialog.tsx`；见 `docs/architecture.md`“前端”。
  - `posts.tsx`：帖子的显示（时间线、单帖、引用、媒体）；`postText.ts`：正文里哪些去掉、哪些移走，纯函数，有测试（类型检查走 `tsconfig.node.json`）；`feed.ts`：一直往下加载的时间线，返回时内容还在。见 `docs/posts.md`“前端”。
  - `updateNotice.tsx`：有新版本时的提示：更新状态的 context（设置页的“版本”也用它）、第一次打开网站时的弹窗、标题栏右边的“有新版本”，见 `docs/install.md`“更新与回退”。
  - `errorBoundary.tsx`：渲染出错时的兜底（内容区、右栏、最外层各一处），见 `docs/architecture.md`“前端”。
  - `aside.tsx`：账号页的右栏（最近变化、快照历史两张卡片；快照历史的时间轴 `SnapshotTimeline` 概览页在右栏收起时也用），布局见 `docs/architecture.md`“前端”。
  - `profiles.tsx`：资料（名字、头像、简介、认证标记）的前端缓存和 `useProfile`、`UserAvatar`、`ProfileBio`，见 `docs/architecture.md`“名字、头像等资料”。
  - `logo.tsx`：标志（左上角、登录页）；`logoShape.ts`：标志的形状，按文件开头的粗细常量算出，favicon（`vite.config.ts`）和 README 的横幅（`docs/images/banner-{light,dark}.svg`，`logoShape.test.ts` 核对，改了形状后按它的提示重写）也由它生成，见 `docs/architecture.md`“前端”。
  - `dateRangePicker.tsx`：日期范围选择器（概览、变化页；照 X 账号分析页的，月历用 react-day-picker，弹出层用 Base UI）；`overviewData.ts`：日期范围和快照范围对应哪些区间（`intervalsInRange`、`intervalsBetween`，概览和变化页共用），以及所选日子的时间段（`rangeBounds`）；纯函数，有测试，和 `segments.ts` 一样类型检查走 `tsconfig.node.json`。
  - `storage.ts`：统计页储存空间的估算和显示（还能用多久、占几成），纯函数，有测试（类型检查走 `tsconfig.node.json`）。
  - `snapshotRangePicker.tsx`：变化页的“两次快照”选择器。
  - `charts.tsx`：图表（recharts）；`segments.ts`：图表按时间分段（快照区间合并成段、趋势取每段最后一点）和快照历史折叠没有变化的快照，纯函数，有测试（类型检查走 `tsconfig.node.json`），见 `docs/architecture.md`“多个数据源混用”；`changes.ts`：把每次快照的变化摊平成列表的行，以及“最近变化”取哪几条；`components.tsx`：共用组件（标题栏、指标格、区块、筛选按钮、X 风格的用户行 `UserCell` 和变化列表、分页等）。
  - `api.ts`：访问 `/api` 的唯一入口和 `useApi`、`usePolling`（不停地查），登录、退出，接口返回“没登录”时通知外壳，全站设置的 context（`useSettings`）；`timeZone.ts`：按哪个时区算日子（全站设置里的，不用浏览器的本地时间）：`zoned`、`zonedDay`（`@date-fns/tz` 的 `TZDate`）和带时区的日期格式，见 `docs/architecture.md`“时区”；`format.ts`：时间区间和数字的显示（数字默认缩写成 K、M、B，见 `docs/architecture.md`“前端”），有测试；`history.ts`：给浏览器历史记站内序号（返回箭头据此决定后退还是去默认页）和离开时的滚动位置，以及放在地址里的页面状态（筛选、翻页）。
  - `styles.css`：全部样式，颜色只在 `:root` 定义，图表也从这里读（风格见 `docs/architecture.md`“前端”）。
- `src/server/`：后端。类型检查用 `tsconfig.server.json`（有 Node 类型，没有 DOM）。分四块：顶层是网页的接口和各类数据共用的部分，`follows/` 是关注这一类数据，`commands/` 是 `tidemarx` 的各个命令和它们共用的东西，`worker/` 是和 Python worker 打交道的部分。
  - `cli.ts`：`tidemarx` 命令的入口，分发子命令（`commands/` 里各个命令），由家目录得出路径后交给各命令（见 `docs/install.md`“统一的命令”）。留在顶层：打包后是 `dist/server/cli.js`，启动器和 npm 脚本都按这个位置找它。
  - `paths.ts`：家目录（`TIDEMARX_HOME`，默认 `~/.tidemarx`）和其中数据库、媒体、worker 数据、socket、日志的位置，只在这里算（见 `docs/install.md`“家目录”）；还有代码的根目录和 worker 用的 Python。留在顶层：`CODE_ROOT` 按这个文件到仓库根目录的层数算，和 `dist/server/` 一样是两层。
  - `app.ts`：所有 `/api` 路由（除登录接口外都要先登录；导入和读取，列表见 `docs/architecture.md`“读取接口”；采集见“以后的数据源”），数据库和采集服务从外面传进来，测试时传内存数据库和假 worker。写请求经过 Hono 的 CSRF 中间件。
  - `accounts.ts`：追踪哪些账号、什么时候停止的（各类数据共用）；`handles.ts`：handle 的观察记录，现在的和曾用的 handle 都只从这里得出（见 `docs/architecture.md`“handle 是观察记录”）；`accountSummary.ts`：`GET /api/accounts`，把各类的概况拼到一起；`people.ts`：`/api/users/:id` 和搜人，一个人在全站的数据（不限于被追踪的账号），同样在这里拼；`site.ts`：整站的统计和通知；`storage.ts`：数据占了多少空间（`posts/storage.ts` 给出图片和视频的，数据库和备份看文件大小）。
  - `follows/`：关注这一类数据，和以后的帖子并列（`docs/modules.md`）；各类之间不互相引用，要放在一起的在顶层拼。
    - `store.ts`：读写事件：`currentList`（从事件算出当前列表）、`importSnapshot`（比对、写入、核对，在一个事务里完成），以及读取接口用的查询（快照时间线、账号的关注概况）。`previewSnapshot` 是只比对不写入的导入（试跑用，同一条代码路径，算完回滚）。`importOrCheck` 是浏览器上传归档的入口：比最新快照新就导入，更早的交给 `checkSnapshot` 只核对。
    - `collect.ts`：关注的自动采集：试跑、确认、定时采集、人数核对。`routes.ts`：导入、快照、列表的接口。
    - `timeline.ts`：一个人在全站的关注、取关：两个被追踪账号各记了一次的，读取时合成一条（规则见 `docs/architecture.md`“读取接口”）。
    - `diff.ts`：比对算法，纯函数（规则见 `docs/architecture.md`“比对算法”）。
  - `posts/`：帖子这一类数据（`docs/posts.md`），`store.ts`：入库（时间线的一页、补档的结果）；`media.ts`：图片和视频的下载和进度；`read.ts`、`routes.ts`：读取和接口（首页、一个人的、单帖、媒体文件）；`search.ts`：搜帖子；`storage.ts`：图片和视频占的空间；`groups.ts`：同步分组，决定轮到哪个账号，和这一轮到哪了；`collect.ts`：一页一页地同步、什么时候停、限流和出错怎么接着来、补档。
  - `auth.ts`：登录：密码哈希（scrypt）、会话、登录失败限速、`/api/auth/*` 路由和其余接口前的检查（见 `docs/architecture.md`“登录”）。
  - `profiles.ts`：资料：存采集顺带拿到的资料（按新旧和完整程度合并），缺的排队交给 worker 逐个查（去重、限制重查）。
  - `settings.ts`：全站设置（现在只有时区，没设过跟着服务器），见 `docs/architecture.md`“时区”。
  - `updates.ts`：网页上的更新：查 GitHub 上最新的正式版、运行 `install.sh --no-restart`、装好后退出让后台服务拉起新版本（见 `docs/install.md`“更新与回退”）。
  - `collector.ts`：采集的入口：采集账号的增删（转给 worker）、按 handle 添加账号、定时器、任务中心，把各类的采集器拼起来。`collecting.ts`：各类共用的采集记录和能用哪个号的检查；`poolQueue.ts`：小号池的排队（按急缓）；`schedule.ts`：下次采集时间。
  - `db.ts`：打开 SQLite。空库按 `schema.sql` 新建并记下数据版本和结构哈希；已有的库版本更旧时，只有 `start` 会按迁移链升级（其他命令拒绝），版本更新或结构对不上就拒绝打开（规则见 `docs/architecture.md`“数据库版本”）。
  - `migrations/`：数据版本和迁移（`docs/data-versioning.md`）。`chain.ts`：迁移链（已发布的版本和开发中的 `next`；文件末尾那一段由发布脚本生成，不要手改）、每对相邻版本之间的步骤、版本标签（开发版 `<上一版>+next`）和排序；`migrate.ts`：升级前用 `VACUUM INTO` 备份 `data/` 里的每个库，在一个事务里跑完步骤并写入新版本；`steps/`：各个步骤（只写 SQL，不引用会继续变的代码）；`schemas/<版本>/`：每个已发布版本冻结的两份表结构（`prepare` 时复制，之后不改）；`fixtures/<版本>/`：每个已发布版本的数据夹具（在 tag 上生成，冻结），`fixtures.test.ts` 把它们升级到当前版本并核对（哪些版本应该已经有夹具由 `fixtureVersions.ts` 决定，发布脚本的 `check` 也用它），生成和核对的代码在 `testing/fixture.ts`（worker 那半在 `collector/tests/test_fixture.py`）。
  - `http.ts`：各处路由共用的错误响应、请求体解析和分页参数。
  - `unixHttp.ts`：经 Unix socket 发 HTTP 请求（worker 和控制 socket 共用）。
  - `commands/`：
    - `start.ts`：`tidemarx start`，读环境变量（`PORT`、`HOST`）、占住控制 socket、打开数据库、带起 worker、启动 HTTP 服务和每分钟一次的定时采集（worker 就绪时才采）；生产模式下同时提供 `dist/web` 的页面。
    - `setup.ts`：`tidemarx setup`，第一次设置的引导（设密码、装成后台服务、打开浏览器；第一次安装后由安装脚本自动运行，交互用 `@clack/prompts`），见 `docs/install.md`“第一次设置”。`ui.ts`：命令输出的颜色、符号和键值对齐（picocolors，不是终端时自动去掉颜色）。`prompts.ts`：setup 和 password 共用的交互提示（问新密码、取消）。
    - `password.ts`：`tidemarx password`，在服务器上设置或重设密码。`status.ts`：`tidemarx status`。`update.ts`：`tidemarx update`（下载并运行那个版本的安装脚本，下载和核对的 `fetchInstaller` 网页上的更新也用）。`service.ts`：`tidemarx service install/uninstall/start/stop/restart`（launchd、systemd 用户服务；配置里的 `TIDEMARX_SERVICE` 让服务知道退出后会被拉起）。`uninstall.ts`：`tidemarx uninstall [--purge]`。
    - `control.ts`：服务的控制 socket（`run/server.sock`）：同一个家目录只能运行一个服务，`status` 和安装脚本经它问运行中的服务（版本、代码目录等）。`config.ts`：家目录的 `config.env`（`PORT`、`HOST`、`UPDATE_CHANNEL`、`MEDIA_DIR`）。`releaseInfo.ts`：读发布物里的 `release.json`，也是“是不是开发环境”的唯一判断（开发环境拒绝 `update`、`service`、`uninstall`）。`version.ts`：版本号的格式（`X.Y.Z`、`X.Y.Z-rcN`）和比较，`update --version` 和发布脚本共用（类型检查也走 `tsconfig.node.json`）。
  - `worker/`：
    - `worker.ts`：访问 Python worker 的唯一入口和协议（zod 校验请求和响应，和 worker 的一致性见 `collector/contract/`，`workerContract.test.ts` 校验 Node 这边）；`testing/fakeWorker.ts` 是测试用的假 worker。
    - `workerProcess.ts`：启动和监视 worker 子进程：健康检查通过才算就绪、退出就按退避重启、停止时 SIGTERM 再 SIGKILL（见 `docs/install.md`“统一的命令”）。`testing/fakeWorkerProcess.mjs` 是测它用的假 worker 进程。
- `src/archive/`：归档解析（前端用，Node 里测试），不依赖 DOM，也不依赖 Node（读法见 `docs/architecture.md`“代码里怎么读”）。
  - `snapshot.ts`：入口 `readSnapshot` 和 `ArchiveFiles` 类型。
  - `manifest.ts`、`relationList.ts`、`assignment.ts`：分别解析 manifest、follower/following 的 part，以及 `window.xxx = <JSON>` 这种文件格式。
  - `zip.ts`：从 zip 读取（zip.js）。没有放进 `index.ts`，免得只需要类型的地方也打包进 zip.js。
  - `errors.ts`：`ArchiveError`。
  - `testing/fakeArchive.ts`：按真实格式生成合成归档，给测试用。
- `src/shared/`：前端和后端共用的约定，两边都只从这里引用，前端不引用 `src/server/`。
  - `snapshot.ts`：`Snapshot`（和数据源无关的一次完整列表）的 zod schema 和类型。
  - `api.ts`：接口的请求体 schema、响应类型。
  - `userId.ts`：X 用户 ID 的校验（字符串，超过 2^53）。
  - `collector.ts`：采集相关接口的请求体 schema、响应类型，有哪几类数据（`DATA_KINDS`），以及粘贴 cookie 的解析（`parseXCookies`）。
  - `update.ts`：网页上的更新的响应类型和请求体 schema。
- `collector/`：Python worker（twscrape + FastAPI），由 Node 作为子进程启动，只监听一个 Unix socket（所在目录只有本用户能进），只由 Node 访问（设计见 `docs/architecture.md`“以后的数据源”）。用 uv 管理，`pyproject.toml` 写明了版本固定的理由。
  - `src/tidemarx_worker/schema.sql`：`worker.db` 的表结构，只有这一份（worker 按它建库，Node 把它算进数据版本的结构哈希）；`app.py`：HTTP 接口；`protocol.py`：协议的 pydantic 模型（照 `src/server/worker/worker.ts` 写）；`__main__.py`：入口（socket 和数据目录由 Node 用 `--socket`、`--data` 传入；启动前检查 socket 所在目录的权限、是否已有 worker 在跑；标准输入读到结尾就退出）；`__init__.py`：导入 twscrape 之前关掉它的遥测、清掉会盖过账号代理的 `TWS_PROXY`。
  - `logins.py`：采集账号（twscrape 账号池 + `worker.db` 里的登记）；`users.py`：用一份 cookie 查一个用户（添加、更新 cookie 时用，测试里换成假的）；`collect.py`：拉一个账号的 follower 和 following（twscrape 换成假的就能测）；`jobs.py`：后台采集任务（只在内存里，带看门狗，见 `docs/architecture.md`“worker 里的采集”）；`lookup.py`：用小号池逐个查资料；`posts.py`：拉时间线的一页、逐个查单帖，并把页面读成协议里的结构（为什么不只用 twscrape 的 `parse_tweets`，见 `docs/posts.md`“实测结果”）；`twlog.py`：从 twscrape 的日志里记下每个账号最后一条警告（区分连不上和被限流）；`redact.py`：遮住代理密码；`errors.py`：给 Node 的错误。
  - `contract/`：协议的 JSON 样例，Node（`src/server/worker/workerContract.test.ts`）和 worker（`tests/test_contract.py`）各校验一遍（见 `docs/architecture.md`“进程划分”）。改协议时先改样例。
  - `tests/`：pytest。
- 测试文件 `*.test.ts` 放在被测文件旁边。
- `runtime.env`：固定的 Node、uv 版本和各平台安装包的哈希（Python 的版本在 `collector/.python-version`），见 `docs/install.md`“运行时”。
- `scripts/`：`release.ts`（发布脚本：`prepare`、`check`、`build`、`post-release`，见 `docs/release.md`）、`releaseData.ts`（发布脚本里和数据版本有关的部分：生成迁移链、给 `next` 定版本号、冻结表结构、生成夹具、核对它们和 tag）、`releaseNotes.ts`（发布说明的模板和格式检查）、`releaseAi.ts`（用本机的 claude / codex CLI 起草发布说明，设置在 `.env`，模板见 `.env.example`）、`install.sh`（安装和更新脚本的原文件，发布时填上版本和仓库，见 `docs/install.md`“安装渠道”）、`archivexPosts.ts`（把 ArchiveX 的账号和帖子导入 tidemarx；这两个脚本的类型检查走 `tsconfig.server.json`）、`archivexMedia.ts`（把 ArchiveX 下载的图片和视频整理成 `MEDIA_DIR` 的目录结构，见 `docs/posts.md`“从 ArchiveX 导入”）、`runtime.sh`（下载、核对运行时，开发和以后的安装脚本共用）、`dev-setup.sh`（准备开发环境）、`dev-env.sh`（把开发环境的运行时放进 PATH，家目录设成 `.dev/home`）、`check-runtime.mjs`（npm 脚本开头核对版本）。`.envrc` 给 direnv 用。
- `.dev/`：开发环境的运行时（`tools/`）、uv 缓存和开发用的家目录（`home/`：数据库、worker 数据（含 cookie）、socket），已被 git 忽略。删掉 `tools/` 重跑 `scripts/dev-setup.sh` 就是全新的运行时；删掉 `home/` 就是空的数据。
- `schema.sql`：网页的库当前的表结构，只有这一份。已经发布过（`0.1.0-rc1` 起），改它要同时写开发中的迁移步骤（`src/server/migrations/steps/`）。
- 配置：`vite.config.ts` 管前端开发和构建（开发时把 `/api` 转发到开发家目录 `config.env` 里的端口，默认 8787；favicon 由标志的形状生成）；`vite.server.config.ts` 把后端打包成 `dist/server`（生产运行和发布物用）；`vitest.config.ts` 管测试。
- `dist/`：构建输出（已被 git 忽略）：`web/` 前端、`server/` 后端、`release/` 发布物。
- `README.md`：给使用者看的说明（功能、安装、远程访问、风险），截图单独放在 `docs/screenshots.md`（图片在 `docs/images/`），用 `.local/scripts/seed-readme.ts` 生成的合成数据拍（不在仓库里；任何真实账号都不能出现在截图里）。改了安装方式、命令或者自动采集的默认行为，同一个提交里改它。
- `.local/` 只留在本机的文件（已被 git 忽略）：临时脚本、调试输出、截图、下载的数据等，不提交。

## 构建与测试

开发环境的设计见 `docs/install.md`“开发环境”。运行时、家目录（`.dev/home`）、由 Node 带起 worker、`tidemarx` 命令都和安装后一样。`tidemarx <命令>` 在开发时写成 `npm run tidemarx -- <命令>`。

```sh
# 准备开发环境：按 runtime.env 下载 Node、uv（核对哈希）到 .dev/tools，装 npm 依赖，uv 下载固定版本的 Python 并装 worker 依赖。
# 只需要 curl 和 tar，不用预先装 Node、Python、uv；runtime.env 或 .python-version 变了就重跑
scripts/dev-setup.sh

# 每个新 shell 先执行一次（装了 direnv 的话进目录自动生效）：运行时放进 PATH，TIDEMARX_HOME 设成 .dev/home。
# 没执行时 npm 脚本会报错退出，不会用错版本，也不会碰到 ~/.tidemarx
source scripts/dev-env.sh

# 本地开发：前端（Vite，5173）+ 后端（tsx watch，config.env 的 PORT，默认 8787；和装好的 tidemarx 同时跑时在 .dev/home/config.env 换端口），后端带起 worker（Unix socket .dev/home/run/worker.sock）。
# 改了 src/server 或 collector/src 的代码，后端连同 worker 一起重启。数据库（.dev/home/data/tidemarx.sqlite）不存在时按 `schema.sql` 新建
npm run dev

# 同上，但前端监听所有网卡，手机在同一局域网里打开 http://<本机 IP>:5173（后端仍只听本机，/api 由 Vite 转发）。
# 不要用 npm start 从手机经 http 访问：生产模式的登录 cookie 带 Secure，http 下存不住
npm run dev:lan

# 设置或重设网页的登录密码（没设时谁也登录不了）
npm run tidemarx -- password

# 服务是否在运行（在运行时退出码 0，没运行时 3）、家目录、数据库大小
npm run tidemarx -- status

# 构建前端（dist/web）和后端（dist/server）
npm run build

# 先构建，再以生产模式运行构建好的 dist/server（和安装后一样；同一个进程提供页面和 API；登录 cookie 带 Secure，要经 HTTPS 访问）
npm start

# 核对版本号、tag 和发布说明（发布流程见 docs/release.md；准备一个版本用 prepare，AI 不定版本号）
npm run release -- check

# 构建发布物 dist/release/tidemarx-<版本>.tar.gz、install.sh 和 SHA256SUMS
# （工作区要干净；本机试验加 --allow-dirty，版本号还是 0.0.0 时加 --allow-unreleased）
npm run release -- build

# 安装测试：构建两个版本的发布物，在干净的临时 HOME 里装、启动、更新、卸载一遍（--seed-tools 省掉下载运行时）。
# 改了 runtime.env、家目录布局、安装或更新的代码、tidemarx 的命令时必须跑；后台服务的部分只在 CI 上跑（--service）
npm run test:install -- --seed-tools

# 完整测试（类型检查 + 全部测试，含 worker 的 pytest）
npm run check

# 只跑一部分（快速迭代时）
npx vitest run src/archive                # 只跑共用逻辑
npx vitest run src/server                 # 只跑后端
npx vitest run src/archive/userId.test.ts # 只跑单个文件
npm run test:worker                       # 只跑 worker
```

- 加 npm 依赖用开发环境里的 npm（`npm i <包>@<确切版本>`），不用 `npx npm@...` 之类别的版本，免得锁文件格式来回变。服务端运行时要用的放 `dependencies`，其余（前端的库、构建和测试工具）放 `devDependencies`；有安装脚本的包要在 `allowScripts` 里明确决定（`npm install-scripts ls`，见 `docs/install.md`“发布物”）。
- **非特殊情况不碰 `.dev/home` 的数据**（里面可能有真实的 cookie；只读地打开、用它起服务也算碰，服务会定时采集、升级数据库）。测试、试验、看界面效果都新建一个临时家目录：`TIDEMARX_HOME=.local/try/<名字> npm run dev`，数据库、worker 数据、socket 都跟着换，数据用合成的。确实只有开发数据才能验证时，先说明理由，用户同意了再动。用假 cookie 调添加接口也会真的请求 X，别随手试。
- 端口被占（本机可能一直开着一个 `npm run dev`）时不要按端口杀进程，换端口、换家目录单独起：`TIDEMARX_HOME=.local/try/<名字> PORT=8797 npm run tidemarx -- start`（同样带起 worker；同一个家目录已经有服务在运行时会拒绝启动），结束时只杀自己起的进程（按 PID，不按端口）。不要直接 `npx tsx src/server/cli.ts`：绕过了 npm 脚本开头的检查，没 source 过 `dev-env.sh` 时会用错 Node，并在 `~/.tidemarx` 建库（发生过一次）。
- 直接调 worker：`curl --unix-socket "$TIDEMARX_HOME/run/worker.sock" http://worker/health`（主机名随便写，worker 不看）。worker 不单独启动；结束 Node 时 worker 跟着退出（Node 被 `kill -9` 也一样）。
- worker 的依赖由 `npm run dev`、`server`、`start` 开头的 `uv sync --frozen` 对齐 `uv.lock`；worker 直接用 `collector/.venv` 的 Python 启动，不经过 `uv run`。
- 不开浏览器也能验证 API：后台运行 `npm run dev`，用 `curl localhost:5173/api/...` 调用，验证完结束进程。接口要先登录：`echo <密码> | TIDEMARX_HOME=... npm run -s tidemarx -- password` 设好密码，`curl -c jar -H 'content-type: application/json' -d '{"password":"..."}' .../api/auth/login` 拿到 cookie，之后的请求带 `-b jar`。试验时用临时家目录（见上），不要动 `.dev/home` 里的数据。
- 真实归档样例在 `.local/twitter-archive-example/`（已脱敏，只留了几条，ID 也换成了合成的），不提交。**测试和文档里的 ID、handle、名字一律现编，不从任何真实数据（归档、数据库、截图、日志）里复制**，样例看起来已脱敏也不行：仓库会公开，复制进来的 ID 会暴露谁关注了谁，进了 git 历史只能改写历史才能清掉（这件事发生过一次）。编 ID 用一眼能看出是编的数字（如 `1800000000000000001`）。用 `npx tsx .local/scripts/read-dir.ts <解压后的目录>` 可以直接解析一个解压后的归档目录，看结果对不对。
- 前端读 zip 的部分没有自动测试覆盖到浏览器环境（zip.js 在 Node 里的测试关了 Web Worker）。改了 `src/web/` 或 `zip.ts` 后，在浏览器里用 `npm run dev` 选一个真实 zip 走一遍。

## 约定

- 用中文回答用户。
- 文档跟着代码走：改了 `docs/` 或本文件描述的行为、结构或边界，就在同一次提交里改文档；补上 `docs/TODO.md` 里的某个缺口后，删掉那一项。不另写“交接/现状”汇总文档，这种文档没人维护，很快就会过时。
- 测试按改动范围分级，提交前（或一组改动收尾时）跑一次完整测试：
  - 只改 `src/archive/` 或 `src/shared/`：`npx vitest run src/archive src/shared`，改了 `src/shared/` 还要跑 `npm run typecheck`（两边都引用它）
  - 改 `src/server/` 或 `schema.sql`：`npx vitest run src/server`
  - 改 `collector/`：`npm run test:worker`，改了协议（`collector/contract/`、`protocol.py`、`worker.ts`）还要跑 `npx vitest run src/server`
  - 只改 `src/web/`：`npm run typecheck`，必要时起开发服务器看一眼
  - 收尾或提交前：`npm run check`
- 可以直接做、不用先问：安装依赖，在 `.local/try/<名字>` 下新建临时家目录，用它跑开发服务器、做试验。
- 必须由用户决定：动 `.dev/home/`（开发数据，可能有真实 cookie）或任何已安装实例的真实数据（`~/.tidemarx`），部署或重启已安装的服务，改 Cloudflare Tunnel 或 Access 的设置，提交和推送。

## 平台与运行环境

安装和运行、以及开发环境的设计见 `docs/install.md`（还没验证过的地方见 `docs/TODO.md`）。写代码时：

- **只支持 macOS 和 Linux**：可以直接用 POSIX 的东西（Unix socket、信号、文件权限、符号链接），不为 Windows 写分支、兼容代码或测试。
- **运行时版本由我们固定，开发和安装用同一份**：Node、uv 的版本和哈希只在 `runtime.env`，Python 的版本只在 `collector/.python-version`。开发环境由 `scripts/dev-setup.sh` 按它们准备在 `.dev/tools/`，不用开发者自己装的 Node、Python、uv，也不用 nvm、mise 这类版本管理器（它们会成为第二个版本来源）。
- **开发环境和安装后是同一套**：同样的家目录布局（开发用 `.dev/home/`）、同样由 Node 带起 worker 并走 Unix socket、同样的 `tidemarx` 命令。不加“开发时例外”的分支；确实需要区别的（热重载、拒绝 `service`/`update`）集中在开发模式的一处判断里。
- **路径只在一处算**：对外只有 `TIDEMARX_HOME`，数据库、worker 数据、socket、日志的位置都从 `src/server/paths.ts` 得出，别处不自己拼路径，也不为单个文件加环境变量。唯一的例外是图片和视频，可以用 `config.env` 的 `MEDIA_DIR` 放到别的盘上（理由见 `docs/install.md`“家目录”）。worker 不读 `TIDEMARX_HOME`，路径由 Node 用命令行参数传给它。
- **加依赖先想安装**：
  - 原生模块（Node）和带编译扩展的包（Python）要有 macOS（arm64、x64）和 Linux（x64、arm64）的预编译包，没有就要在用户机器上编译，加之前先说明。
  - 不加需要系统级安装的依赖（数据库服务、系统包）。用户机器上的前提只有 `curl` 和 `tar`。
- **不要求 root**：安装、运行、常驻都以当前用户身份完成。
- **worker 只由 Node 访问**：协议只在 `src/server/worker/worker.ts` 和 `collector/contract/`；worker 不对外监听，只听家目录里的 Unix socket，开发时也一样。
- 改了运行时版本、家目录布局、命令、服务配置、发布物内容或开发环境的准备方式，同一个提交里改 `docs/install.md`，并跑安装测试（见该文档“开发环境 → 测试”）。

## 流程

- **一次改动的收尾顺序**：先跑与改动范围对应的测试，再（若是实质改动）装到开发环境，最后在用户要求时提交。测试失败就如实报告，不要跳过。
- **提交**：
  - 一个提交只做一件事，相关的文档、测试和代码放在同一个提交里。
  - 提交说明用英文祈使句，写行为上的变化，不写改了哪些文件。例如 `Keep whole words when a slid long press lifts mid-word`，不写 `update foo.swift`。
  - 用户没要求时不提交，不推送。
  - 零碎的小优化、小修复直接提交到 `main`；较大的功能、较大的重构才另开分支，分支经 PR 合并。合并时一律生成合并提交（`gh pr merge --merge`），本地和 PR 上都不快进（PR 上也不用 rebase、squash 合并）。
- **大改动分步做**：先说明取舍，再一次只动一块（拆一个模块、迁一个子系统），每一步都跑完整测试，跑通再做下一步，不要攒成一个大提交。
- **依赖与外部数据**：
  - 固定到确切版本（必要时固定到某个提交），并在旁边写明为什么固定，以及升级时要跑哪些测试。
  - 外部数据源固定版本，并记录校验哈希，保证任何时候都能重建出相同的结果。
  - 升级以后，如果输出变了，按“不可逆的东西”一节处理。
- **发布**：流程见 `docs/release.md`。AI 可以准备和校验，但不定版本号、不打 tag、不推送；推送 tag 前要确认完整测试已经跑完并且通过。
- 实现上面这些流程（发布脚本、CI、数据迁移）时，先看参考实现 Readling（作者的另一个项目，不在本仓库；本机有的话在 `.local/examples/`，对照表见 `.local/README.md`），照着它的结构改写。
<!-- 项目特有的流程加在这里，例如：开发版怎么装到设备或预览环境、分支与 PR 的规则、部署到哪里。 -->

## 不可逆的东西（必读）

- **数据库的格式**（`schema.sql`，以及以后发布版写下的数据）：
  - 改动前读 `docs/data-versioning.md` 和 `docs/architecture.md`“数据库版本”。
  - 已经发布过（`0.1.0-rc1` 起），改表结构就要按迁移链升级（`src/server/migrations/`，照 Readling：数据版本 = 应用版本，开发中的一步叫 `next`），已发布版本的结构和步骤冻结。`worker.db`（`collector/src/tidemarx_worker/schema.sql`）和网页的库算同一个数据版本，改它同样要写步骤。
  - 兜底：`db.ts` 拒绝打开版本更新、不在迁移链上或者结构哈希对不上的库；`src/server/db.test.ts`、`src/server/migrations/chain.test.ts` 覆盖这些情况和升级本身（备份、回滚、跨版本）。
- **家目录的布局、`config.env` 的键、`tidemarx` 的命令**（见 `docs/install.md`）：已经发布过，老用户的家目录要能被新版本的 `update` 接着用，改动时要带迁移，和数据库格式同样对待。
- **已发布的版本**以 git tag 和迁移链（`src/server/migrations/chain.ts` 的 `CHAIN`）为准。流程见 `docs/release.md`；每次 `prepare` 冻结那一版的表结构，`post-release` 生成它的夹具。

## 设计原则（教训）

- 不追求最小实现。有成熟架构就直接采用，有可用的开源库就优先评估并使用，不要从头自己实现。动核心机制之前，先查成熟方案的做法，偏离时写明理由。不要因为改动最小，就在不合适的地基上叠功能。
- 遇到与假设不符的平台限制时，先停下复查架构假设是否还站得住，而不是绕过限制继续堆特例。需要较大重构时，先向用户说明取舍再动手。
- 同一件事只留一个事实来源。不能一处算、另一处重算，再靠测试保证两者一致。
- 测试通过不等于设计可靠：只覆盖了样例和少数参数的测试，挡不住结构性隐患。
- 参照可以打开的现成网页做界面时，先读它的 DOM、样式规则和计算后的 CSS，再用对应宽度的截图核对视觉和交互。概览第一版只粗略量了容器，控件和图表细节偏差明显。
- **非官方的 X 接口不凭感觉自己拼请求**：自己拼的请求和真浏览器、成熟的库总有细微差别，账号会因此受限（实际遇到过发帖被 shadowban）；twscrape 长期高频使用没出过问题。→ 接 GraphQL 时直接用 twscrape（独立的 Python worker，不重写，理由见 `docs/architecture.md`“以后的数据源”），不自己补它没有的请求。自动采集默认关闭、只用归档；打开后默认用小号拉，被追踪的账号只有在它的采集设置里改成“用它自己的号”（锁推账号需要）时才经过 twscrape。
<!-- 项目自己的教训加在这里，写法是“发生了什么 → 由此得出的规则”。用户纠正过一次的做法，也写进来。 -->

## 已知坑

<!-- 平台或库的反直觉行为。每条写：现象、实测环境（系统/版本）、怎么绕开或怎么排查。 -->

- **shell 脚本里 `$变量` 紧跟中文时，UTF-8 的 locale 下会被当成变量名的一部分**（macOS 的 `/bin/sh`，即 bash 3.2；Linux 的 bash 同样）：`"$version（"` 在 `set -u` 下直接报 `unbound variable` 退出。`env -i` 清掉 locale 的测试里看不出来，安装脚本因此在最后一步失败过。紧跟非 ASCII 字符的变量一律写成 `${变量}`，`scripts/shell.test.ts` 检查 `scripts/*.sh`。
- **`launchctl bootout` 返回后服务还会在 launchd 里留几百毫秒**（macOS 26，Apple Silicon）。这时立刻 `bootstrap` 会失败，而 `launchctl print` 看到的“已加载”是正在卸掉的旧实例，等它卸完就什么都不剩了（重启后台服务时实际发生过）。`service.ts` 在 bootout 之后轮询 `print`，确认不见了再 bootstrap。
