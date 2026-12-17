# 架构

追踪自己能登录的 X 账号的 follower / following 变化。第一版的数据只来自 X 官方的账号数据归档（zip）。以后再按需要接官方 API（包括 Account Activity webhook）、GraphQL 和无头浏览器。

## 形态与部署

- 一个 Node 进程同时提供 React 前端（构建出的静态文件）和 API（Hono），数据存在一个 SQLite 文件里（better-sqlite3）。跑在用户一台常开的机器上。
- 远程访问走 Cloudflare Tunnel：家里的机器不开放端口，手机也能打开。网页自己有登录（一个密码，见“登录”），不依赖 Cloudflare Access，以后换到公网服务器、直接走公网出口也能用；在 Cloudflare 后面时可以再挡一层 Access。进程默认只监听 127.0.0.1，公网服务器上也一样，前面放一个负责 HTTPS 的反向代理。数据按 X 账号 ID 分开存，一个人可以管理多个账号。
- **为什么不用 Cloudflare Workers + D1**（最初选的就是它，骨架搭好后又换掉了）：选 Workers 是看中它一直在线、能可靠地接收 webhook。后来想清楚了，名字、头像这些资料，以及以后的 GraphQL 数据源，都要从一台常开的机器上发请求（走 WARP，见“以后的数据源”）。既然整个系统反正离不开这台机器，Workers 的在线优势就只剩接收官方 webhook 一项。它带来的代价却一直在：采集器要先问 Worker 要待查的 ID、查完再推回去，绕一圈；D1 有写入额度；wrangler 和 Workers 测试环境也要维护。换成 Node 后，采集、存储、接口都在同一台机器上。代价是机器关着的时候看不到数据，webhook 也收不到。
- 前后端代码分目录（`src/web`、`src/server`、共用的 `src/archive`），但放在同一个 npm 包里，用两份 tsconfig 隔开类型（前端没有 Node 类型，后端没有 DOM 类型）。生产环境下由同一个进程提供页面，前端请求 `/api` 是同源请求，不用配 CORS。
- 开发时 Vite 提供前端并把 `/api` 转发给 `tsx watch` 跑的 Node 服务，`npm run dev` 一条命令同时启动两边。
- **别人怎么安装、常驻和更新**（curl 安装脚本、家目录 `~/.tidemarx`、固定版本的 Node/uv/Python、`tidemarx` 命令、Node 带起 worker 并用 Unix socket 通信）见 `docs/install.md`。还没实现。
- 只存变化（事件），不另存每次的完整列表。事件本身就能算出当前列表（见“数据模型”）。

### 数据库版本

规则见 `docs/data-versioning.md`，参考实现是 `.local/examples` 里的 Readling。

- **第一版发布前没有迁移链**（Readling 同样从第一个发布版本开始）：表结构只有仓库根目录的 `schema.sql` 一份，直接改它。开发期的数据不保留，结构变了就删掉开发用的数据库重建。
- 建库时（`src/server/db.ts` 的 `openDatabase`）在 `data_version` 表里记下数据版本（发布前是 `dev`）和 `schema.sql` 的哈希。打开已有的库时依次检查：
  - 没有 `data_version`（更早的开发版建的），拒绝打开，提示删掉重建。
  - 版本不认识（比如以后发布版写的数据），不读也不写，不带着数据降级。
  - 哈希和现在的 `schema.sql` 对不上，拒绝打开，提示删掉重建。原因：开发期间曾经改了表结构，旧库照样被打开，到运行时才报错。哈希前先把换行统一成 `\n`，免得 git 转换换行符后误报。
- 不用编号的迁移文件，也不记“执行过哪些迁移”：那是按迁移计数定版本，和 `data-versioning.md` 的“数据版本就是应用版本”不一致，开发中改结构时还会和哈希检查互相打架。
- 第一版发布时，照 Readling 换成按应用版本的迁移链，见 `docs/data-versioning.md`“实现”和 TODO。

## 登录

只有一个用户、一个密码，没有注册和用户名。实现在 `src/server/auth.ts`，登录页是 `src/web/pages/Login.tsx`。

- **为什么自己做，不只靠 Cloudflare Access**：Access 只在走 Cloudflare 时才有，Node 也分不出请求有没有经过它（cloudflared 同样从本机连进来），Tunnel 的 hostname 漏配了 Access 策略，整个站就敞开了。要能部署到公网服务器、直接走公网出口，网页就得自己挡住。代价：在 Access 后面时要登录两次。
- **密码只能在服务器上设**：`tidemarx password`（`src/server/password.ts`；开发时 `npm run tidemarx -- password`）。终端里输入两次、不回显；不是终端时从标准输入读第一行，至少 8 个字符。网页上不能设密码，也不能改：部署到公网后，“第一个打开页面的人设密码”会被别人抢先。没设密码时谁也登录不了，后端启动时打一条警告，登录页提示去执行这条命令。服务运行着也可以执行。
- **密码哈希**用 Node 自带的 scrypt，参数取 OWASP Password Storage Cheat Sheet 的下限（N=2^17、r=8、p=1，每次约 128MB 内存、几百毫秒）。哈希写成 `scrypt$N$r$p$salt$hash`，参数跟着哈希走，以后调高参数时旧哈希照样能验证。不引入 argon2：它是原生模块，部署时多一个要编译的东西，scrypt 在 OWASP 的推荐里排第二，对单用户足够。
- **会话**照 OWASP Session Management 和 Lucia 的会话指南：登录成功后发一个 32 字节的随机令牌，放在 HttpOnly、SameSite=Lax 的 cookie 里；库里（`auth_sessions`）只存令牌的 SHA-256，库泄露了也拿不到能用的令牌。30 天不用就过期；剩余有效期不到一半时，用一次就延回 30 天（不必每个请求都写库）。改密码时删掉全部会话，所有设备都要重新登录。退出只删当前这个会话。
  - 生产环境（`NODE_ENV=production`）cookie 带 Secure，名字用 `__Host-` 前缀（只能由本站以 HTTPS 设置，不能带 Domain）。所以生产模式必须经 HTTPS 访问（Tunnel 或反向代理）；开发时是 http://localhost，不带 Secure。
  - 不用无状态的签名 cookie（JWT 之类）：没法单独作废一个会话，改密码时也要另外处理。
- **登录失败要等**：连续错 5 次以后，每次再试前要等，等待时间从 1 秒起每错一次翻倍，最多 15 分钟，返回 429 和 `Retry-After`；登录成功清零。按全局计数，不按来源 IP：只有一个用户，而反向代理或 Tunnel 后面的来源 IP 要信任转发头才拿得到。代价是别人乱试可以让你也暂时登录不上，最多 15 分钟。计数只在内存里，重启清零。同一时间只验证一个密码（排队），免得并发请求绕过计数，也免得几个 scrypt 同时占内存。
- **接口**：`GET /api/auth/session`（是否已登录、是否设过密码）、`POST /api/auth/login`、`POST /api/auth/logout` 不用登录；其余的 `/api` 都先过 `requireSession`，没有有效会话返回 401 和 `unauthorized`。登录也经过 CSRF 中间件（防止别的网站让浏览器以攻击者的身份登录）。
- **前端**：打开时先问 `/api/auth/session`，没登录就只显示登录页，不渲染外壳。之后任何接口返回 `unauthorized`（会话过期、在设置页退出、服务器上改了密码），`api.ts` 通知外壳换回登录页。登录表单带一个隐藏的固定用户名，方便密码管理器记住。退出在设置页和侧边栏的账号菜单里。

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

- `src/archive/snapshot.ts` 的 `readSnapshot(files)` 产出 `Snapshot`：`{ account, takenAt, followers[], following[] }`，列表越靠前越晚关注。`Snapshot` 的定义（zod schema）在 `src/shared/snapshot.ts`，和数据源无关，以后的 API、GraphQL 也产出它；前端解析和后端接收共用同一份 schema。
- `files` 是 `ArchiveFiles`，只有一个 `readText(归档内路径)` 方法。zip（`zip.ts`，用 zip.js，只解压被读到的条目）、解压后的目录、测试用的合成归档（`testing/fakeArchive.ts`）各自实现它，解析逻辑不关心文件从哪来。
- 结构校验用 zod，只校验用到的字段。错误统一抛 `ArchiveError`，`message` 是给用户看的中文，写明哪个文件、哪里不对。

## 导入链路

1. 在浏览器里用 zip 库读取归档，只解出 manifest、follower、following。归档可能有几 GB，而且含私信等隐私内容，不能整包上传。
2. 前端只做解析和格式校验，把 `{ source: "archive", snapshot }` 发到 `POST /api/snapshots`。请求体和响应的类型只在 `src/shared/api.ts` 定义一次。
3. 后端负责所有比对和写入。同一件事只在后端算一次，前端不做差异计算。
4. 同一个账号的快照必须一次比一次新。时间相同的视为重复导入，更早的视为补导历史，都返回 409 并且什么都不写（补导历史见 TODO）。

## 读取接口

全部只读、全部从 `events` 和 `snapshots` 算出，不另存结果。类型定义在 `src/shared/api.ts`。

- `GET /api/accounts`：被追踪的账号，人数取自最近一次快照。
- `GET /api/accounts/:id/snapshots`：全部快照，从新到旧，每次带上新关注、取关、取关后又关注的 ID，以及这次快照之后的人数。基线不列出 ID（那就是整个列表），只给人数。
- `GET /api/accounts/:id/relations/:list?offset=&limit=`：当前列表（`follower`、`following`，`mutual` 互关，或 `seen` 出现过的所有人；分页，`limit` 最多 1000；`sort=oldest` 把整个列表倒过来，默认 `newest`），每人带上最近一次关注的时间区间。互关是两边都在的人，时间区间取两边较晚的一次关注（成为互关的时候），按它从新到旧排，同一次快照里的按 follower 列表的顺序。出现过的人是在任一列表里出现过的所有人（包括已经不在的），时间区间取第一次出现（两种关系里最早的一条事件），按它从新到旧排，同一次快照里的按列表顺序。出现过的人可以用 `past`、`now`（逗号分隔的关系状态：`mutual` 互关、`follower` 只关注我、`following` 只被我关注、`none` 互不关注；不写 = 不限）筛选：`now` 看现在的状态，`past` 看过去有过的状态（重放事件，每次快照写完之后看一次，含现在；同一次快照里的事件一起算，不逐条看），各满足其一，两者都要满足；别的列表带这两个参数是 400。
- `GET /api/accounts/:id/users/:userId`：某个人和账号之间的全部事件，按 follower、following 分开，从早到晚。
- **导入的响应和时间线是同一个类型**（`SnapshotChanges`），由同一个函数从刚写入的事件算出，不拿比对结果另算一份。
- 怎么从事件分出三类：同一次快照里，同一个人有 unfollow 又有 follow 就是“取关后又关注”，只有 follow 是新关注，只有 unfollow 是取关。
- 每次快照之后的人数，按快照顺序累加事件的净变化（follow +1，unfollow −1）。现在的事件都来自快照；以后有不属于任何快照的事件（webhook）时，人数的算法要重新考虑。
- 当前列表现在是整个算出来再切片，大账号如果慢，到时再改成 SQL 分页或加缓存表（见“数据模型”）。

## 前端

只给自己看的 dashboard。外壳（侧边栏、手机顶栏和底部导航、抽屉）和宽版列表页的样式（筛选按钮、表格行、分页）沿用用户另一个项目 ArchiveX 前端（`~/Projects/ArchiveX/frontend`，同一作者，MIT）的“任务中心”宽版布局。概览的图表和指标卡参考 X 官方网页版的账号分析。

- **布局**：账号相关的页面（概览、变化、列表、某个人）照 X 网页版首页分三栏，任务和设置是两栏。
  - 左栏 275px，有图标导航（概览、变化、列表）、“导入归档”大按钮和一行隐私说明，底部菜单可切换账号或导入另一份归档。
  - 主栏 600px，右栏 350px（和主栏隔 30px），放两张卡片（`src/web/aside.tsx`，样式照 X 右栏的“推荐关注”：圆角边框卡片，底部一行蓝字链接）：
    - “最近变化”：最新 5 条，不带简介的用户行，“显示全部”到变化页。变化页本身就是完整列表，不放这张卡片。
    - “快照历史”：时间轴，左边一条竖线串起每次快照的圆点（最新一次蓝色实心带光圈，基线空心；还有没列出的快照时竖线淡出到底），每次快照两行（时间；关注者、正在关注的人数和增减），先列 5 次，“显示全部”在卡片里展开（没有单独的快照页）。两栏的页面主区宽 990px，和三栏的主栏加右栏一样宽，换页时主栏位置不动。
  - 各栏独立滚动，标题和主要内容距主栏两侧各 16px，顶部显示账号、最近快照时间和 X 资料链接。
  - 1280px 以下左栏收成 88px 图标栏、右栏缩到 290px；1024px 以下右栏收起，概览把最近变化和快照历史（同一个时间轴）放回正文，页面最后一块下面不画分割线；700px 以下换成手机顶栏和底部导航（顶栏和标题栏之间没有分界线，两者都浮在内容上面；往下翻时顶栏收起、往回翻时露出，停在半路时一律收起，只用 transform 挪动，内容区尺寸不变；导入按钮在抽屉里导航下面，和侧边栏的一样，抽屉最下面是退出登录）。
  - 主栏里按宽度变化的排版（概览的小图并排、工具栏折行，单人页两条记录时间轴并排）用容器查询，按主栏自己的宽度判断，不按视口：同一个视口宽度下主栏可能是 600px，也可能是 900 多 px。
- **概览**：全宽人数趋势图可切换关注者和正在关注、添加对比指标、切换柱状图和折线图。默认显示全部快照，也可按本地日期指定范围（日历按钮弹出的选择器照 X 账号分析页的：开始、结束两个框，点哪个下一下就改哪头，每点一下立即生效，选完结束日期就关上；只能选第一次到最近一次快照之间的日子），或使用截至最近一次快照的日期预设（7D、2W、4W、3M、1Y、ALL）。范围同时应用于人数趋势、每期增减和指标卡。增减只计入前后两份快照都在范围内的区间。点指标卡可查看详细口径和数值。最近变化和快照历史在右栏。
- **变化**：全部变化的明细表，前端分页（数据来自 `/snapshots`，已经整个取回来了）。表头一行左边是条数，右边一个漏斗图标，点开是勾选菜单（同 X 的下拉菜单，勾选框在右）：关系勾关注者、正在关注，另有“互关”作为附加条件，只留让双方成为或不再互关的变化（新关注、取关又关注看变化之后另一种关系在不在，取关看变化之前；由后端重放事件算出，即 `/snapshots` 每种关系的 `mutual`）；类型勾新关注、取关、取关又关注。每组至少留一项，有筛选时图标变成强调色。漏斗左边是排列方式（上下箭头图标，单选菜单，选中项打勾）：按快照时间从新到旧（默认）或从旧到新，同一次快照里的先后不变；不是默认时图标同样变成强调色。**列表**：不要账号标题栏，顶部只有一排吸顶的 tab 切换关注者、正在关注、互关、出现过（`/followers`、`/following`、`/mutual`、`/seen`；出现过是在任一列表里出现过的所有人，包括已经取关的，导航里只有“列表”一项，点进去是关注者），手机上和顶栏一起收起，样式搬自 ArchiveX 首页的 tab（下划线和文字一样宽，同 X）；当前列表，服务端分页；tab 下面是和变化页同样的工具栏，左边人数，右边排列方式（从新到旧、从旧到新，由服务端排）；出现过的 tab 在排列方式右边多一个筛选菜单，“过去（有过）”和“现在”两组，各勾互关、只关注我、只被我关注、互不关注（每组至少留一项，由服务端筛，见上面的 `past`、`now`），在地址里（`?past=&now=`）。**某个人**：顶部是 ID 和当前状态（“正在关注你”“已取关你”等），下面两种关系各一张记录表。
- **图表**（recharts，`src/web/charts.tsx`）：
  - 人数趋势的柱状图纵轴从 0 开始，横轴按快照等距排列。折线图按实际时间间隔排列，纵轴随人数范围收紧，方便看小幅变化。
  - 对比人数时，主指标和副指标分别使用左右纵轴，各自独立缩放。
  - 每期增减是正负柱状图：新关注朝上（蓝），取关朝下（红）。取关又关注的净变化为 0，不画，只在悬停提示里给出。
  - 线宽和柱端圆角为 2px。人数柱最宽 64px，增减柱最宽 28px，网格是一像素实线。
- **颜色**：用 X 的两套配色（暗色是纯黑底），跟随系统切换亮暗。图表的新增和趋势用分析页的蓝色，取关用 X 的红 `#f4212e`。颜色在 `styles.css` 的 `:root` 定义，图表直接引用 CSS 变量。图标用 `react-icons` 的 Feather 图标（和 ArchiveX 一样）；左上角和登录页的标志是自己画的（`logo.tsx`）：一段脉搏折线，骤降那一笔照 X 标志那一捺画成空心的平行带，线条一样粗，拐角是尖的；形状由中心线和粗细按几何算出（`logoShape.ts`），改粗细只改文件开头的常量。favicon 由同一个形状在构建时生成（`vite.config.ts`），颜色跟系统亮暗。
- **文字**：正文和图表刻度使用系统字体的 500 字重，概览的指标标签、小图标题和提示卡数值用 600。
- **设置**（`/settings`，`src/web/pages/Settings.tsx`）：自动采集的开关、间隔、随机浮动和试跑结果，采集账号的添加、更新 cookie、删除（设计见“以后的数据源”）。设置页不属于某个账号，导航和账号切换沿用最近看过的账号。开关、对话框、菜单用 Base UI。试跑进行中时每 3 秒刷新一次，刷新时保留旧数据（`useApi` 的 `nonce`）。
- **任务**（`/tasks`，`src/web/pages/Tasks.tsx`）：任务中心，列出自动采集的每一次运行（试跑和定时采集，最近 100 次）。进行中的显示阶段和两条进度条（已拉人数 / 资料里的人数，资料人数会滞后，条最多画满）；超过 2 分钟没有新进展时提示“多半在等限流”。结束的显示用时、结果（和上次快照比的增减、人数是否吻合）、失败原因，以及有没有写入快照（试跑等确认时链接到设置页）。有任务在跑时每 3 秒刷新，否则每 15 秒刷新（定时采集开始了也能看到）。和设置页一样不属于某个账号。
- 路由用 wouter（`/accounts/:id`、`/changes`、`/followers`、`/following`、`/mutual`、`/seen`、`/users/:userId`、`/tasks`、`/settings`），生产环境靠 `start.ts` 的 SPA 回落支持直接打开这些地址。首页有账号时跳到第一个账号的概览。标题栏的返回箭头回到来时的页面：`history.ts` 给每条浏览器历史记下站内序号，上一条是本站的就后退，直接打开的页面（没有站内上一页）才去页面给的默认去处（如用户页回账号概览）。后退、前进回到的页面恢复离开时内容区的滚动位置（只记在内存里，数据异步加载时等页面长到够高再滚）；为此变化页的筛选、排列方式和翻页、列表页的排列方式和翻页放在地址的查询参数里（改动用 replace，不增加历史条目）。
- 取数据用一个很小的 `useApi`（`src/web/api.ts`）：只有几个只读接口，导入后整体刷新一次就够，暂时不引入 TanStack Query 这类缓存库。以后要做乐观更新、后台刷新时再换。
- 人的列表（变化、列表页）照 X 网页版的关注者列表排（`UserCell`），不用表格：头像，名字和 @handle（资料还没有时先显示 ID 和灰色人形），再下面是简介；行与行之间没有分割线（同 X），不排成表格。列表页把关系开始的时间接在 handle 后面（`@handle · 时间`，同 X 帖子）；变化列表在 handle 下面另起一行写关系和发生时间；X 放关注按钮的位置放这一行的状态（新关注、取关、取关又关注）。整行点进去看他的历史，↗ 按 ID 链接到 `x.com/i/user/<id>`（对方改了 handle 也打得开）。名字后面依次是认证标记（蓝、金、灰，同 X）、锁推的锁，X 上查不到的标“已不可用”。
- 简介里的网址以 X 给的为准（见“名字、头像等资料”），按短链原样替换成 X 的显示文字；@提及和 #话题用 linkifyjs 识别。不让 linkifyjs 认网址：它会把紧跟在网址后面的中文标点和文字也算进链接。
- 资料来自 `src/web/profiles.tsx`：页面上的 `UserCell` 各自要自己的资料，同一时刻要的 ID 攒成一批 `POST /api/profiles`；后端说还在排队查的，4 秒后再要，直到不再排队（见“名字、头像等资料”）。

## 数据模型

**不论数据来自哪里，都只存“变化 + 时间”**：快照类的数据源（归档、以后的 GraphQL 和 API 列表）先和当前列表比对，再把差异写成事件；事件类的数据源（以后的 webhook）直接写入事件。第一次导入时没有历史，比对结果就是每个人都是新关注（基线）。两类来源可以混用：webhook 漏掉的变化，下一次快照比对时会补上。

- `accounts`：被追踪的账号，资料取自最近一次快照。
- `events`（源数据）：一个账号的一个人的一次变化是一行，记录 `(账号, follower|following, 对方ID, follow|unfollow, not_before, not_after, seq, 来自哪次快照)`。
  - **时间是一个区间**：快照比对出来的变化，只知道它发生在上次快照和这次快照之间，所以 `not_before` = 上次快照时间，`not_after` = 这次快照时间。基线的 `not_before` 为空（不知道）。webhook 这类精确事件两者相同。不编造精确时间。
  - **`seq` 只增不复用，表示先后顺序**：同一次快照里的关注，按从早到晚写入，`seq` 依次增大。基线导入时所有人时间相同，顺序只能靠它保存。
  - **当前列表** = 每个人最近一条事件是 `follow` 的那些人，按 `seq` 降序（`store.ts` 的 `currentList`）。不另存一张“当前状态”表；哪天大账号查得太慢，再加一张能随时从 `events` 重建的缓存表。
- `auth_password`、`auth_sessions`：登录密码的哈希和会话，见“登录”。和关注数据无关。
- `profiles`：用户的资料（名字、头像、简介、认证标记、是否锁推），以用户 ID 为主键，只存最近一次看到的，不参与比对，见“名字、头像等资料”。
- `snapshots`：每看过一次完整列表记一行（账号、来源、时间），即使没有任何变化。用途：下一次比对时取“上次快照时间”，以及记下“这个时间点看过、没变化”。不存人数：人数从 `events` 算，同一件事只留一个来源。
- **写完立刻核对**：导入在一个事务里完成。写完事件后，用 `currentList` 从事件重新算出列表，必须和快照逐个、按顺序完全一致，否则整次回滚。所以无论比对怎么解释变化，存下来的数据总能准确还原每次快照之后的列表。

### 比对算法（`src/server/diff.ts`）

前提：X 的列表严格按关注时间排序（已用真实归档确认）。于是新列表一定是：

- **上面**：这段时间里新关注的人，或者取关后又关注的人，按关注时间排列；
- **下面**：一直没动过的人，保持原来的相对顺序。

做法：从新列表最底下往上找“一直没动过”的最长一段，要求这一段都是老 ID，并且越往上原来的名次越大。这一段之上的新 ID 是新关注，老 ID 是“取关后又关注”（写一条 unfollow 和一条 follow）。不在新列表里的老 ID 是取关。

- 在上述前提下，这是“取关后又关注”人数最少的解释。新关注和取关的人数总是准确的。
- **看不出来的情况**：位置没变的“取关后又关注”（例如最新的那个人取关后又关注，列表顺序没变），从列表上无法发现，只能漏掉。
- **为什么不用最长递增子序列（LIS）**：最初的设计是在延续下来的人里求 LIS，并把“新 ID 夹在中间”当成异常。随机测试发现，这会把合法的历史误判成异常。例如 `[C,B,A]` → A 取关又关注 → `[A,C,B]` → C 取关又关注 → `[C,A,B]`，LIS 会认为 C、B 没动，A 就成了“夹在中间”。按上面的前提，没动过的人只能是底部连续的一段，所以“新 ID 夹在中间”其实就是“它上面的老 ID 取关后又关注了”，不是异常。
- **前提不成立时**：如果 X 的列表其实不是严格按时间排序，会被解释成很多次“取关后又关注”。这时数据仍然能准确还原（见“写完立刻核对”），只是这些“取关后又关注”的解释不可信。目前没有自动检测，见 TODO。

### 时间精度

- 变化只能精确到“发生在上一次和这一次快照之间”，界面按区间显示，不编造具体时间。
- 关注时间的下界：对方的 ID 是 Snowflake，里面带着注册时间。排在位置 i 的人，关注时间不早于 i 及其下面所有人里最晚的注册时间。基线也能用它估算出一个下界。这个值可以从事件和 ID 算出来，不存储。

## 隐私

- 真实的归档和含他人 ID 的数据只放在 `.local/`，测试用合成数据。测试和文档里的 ID 一律现编，不从真实数据里复制（仓库会公开，复制进来的 ID 会暴露关注关系，规则见 `AGENTS.md`）。

## 以后的数据源：twscrape 采集器（Node 和 worker 都已做，还没用真实 cookie 跑过）

- **导入接口与数据源无关**：后端只接收“账号 + 快照时间 + 按顺序排好的 follower 和 following ID 列表”。比对和存储只有一份实现，加数据源不改后端。
- **直接用 twscrape，不重写**。依据：用户的另一个项目用 twscrape 每 6 小时扫几百个账号，跑了几个月没出问题；自己拼请求的 Swift 下载器用了一段时间后，账号发帖被 shadowban。不照着它用 TS 重写，原因有三：
  - 被验证过的是 twscrape 这份具体实现，重写只能做到“看起来一样”。
  - 它发请求的 TLS 指纹、HTTP/2 帧顺序、头部顺序由它选的 HTTP 库决定（0.21 起默认用 curl_cffi 模拟 Chrome，`TWS_HTTP_BACKEND=httpx` 可换回 httpx），Node（undici）的指纹不同，代码层面再 1:1 也对不上。我们照上游默认，不设这个变量：上游换默认的原因是 Cloudflare 按 TLS 指纹拦了 httpx 的部分请求，正好包括 worker 要用的 `user_by_id`（twscrape issue #337、PR #363），维护者还讨论过以后彻底去掉 httpx。
  - query ID、`x-client-transaction-id` 算法 X 经常改，重写等于永远维护一个分叉。
  - twscrape 固定到确切版本（现在是 0.21.1，`collector/uv.lock` 带哈希），跟着上游 release 主动升级。v0.18.0 修了“遇到空页就停止翻页”导致列表只拿到一小部分的问题（issue #247），v0.21.0 加了跨页去重，所以不低于 v0.21.0。
  - **关掉它的遥测**：twscrape 带 PostHog 遥测，作为库使用时只在内存里计数，上报只发生在它的 CLI 里。这个进程拿着用户的 cookie，所以 worker 包在导入 twscrape 之前就设 `TWS_TELEMETRY=0`、`DO_NOT_TRACK=1`（`collector/src/tidemarx_worker/__init__.py`，`tests/test_privacy.py` 守着）。升级 twscrape 时重新看一眼 `telemetry.py`。

### 进程划分

```
Node 后端（唯一写业务库的进程；调度、任务状态、设置都在这里）
  ├─ 定时任务        → POST worker /collect {account} → 任务 ID，轮询 GET /collect/:id 拿进度和整份列表，然后走同一套导入逻辑写入
  ├─ 页面上缺资料的 ID → POST worker /users/lookup {ids}（一批最多 10 个，worker 逐个查）
  └─ 采集账号设置页   → worker 的账号管理接口
                │
                ▼
Python worker（Node 的子进程，由 Node 启动和重启；只监听本用户才能访问的 Unix socket，只由 Node 访问）
  twscrape + 它自己的账号库；所有对 X 的请求都从这一个进程发出
```

- **worker 不碰业务库**：比对、写事件、写完核对都在 `store.ts` 的一个事务里，表结构只在 `schema.sql` 定义、由 `db.ts` 管版本。Python 直接写表，就要再实现一遍比对和核对，表结构变了它也发现不了。
- **对 X 的请求只从一个进程发出**：定时采集和按需查资料共用同一个 worker，请求节奏只有一个管理者。各账号池各自控制节奏，worker 里另有一个全局上限（所有池都从同一个出口 IP 发请求）。
- **worker 不存业务状态**：要追踪哪些账号、哪些 ID 缺资料，都由 Node 在任务里给出。worker 只存 twscrape 的账号库，和一张登记采集账号的表（见“采集账号与分工”）。
- worker 放在本仓库 `collector/` 下，自带 `pyproject.toml` 和 `uv.lock`（Python 版本见 `collector/.python-version`，用 uv 管理）。HTTP 层用 FastAPI + uvicorn，只监听一个 Unix socket，不开 TCP 端口，位置是家目录里的 `run/worker.sock`（家目录见 `docs/install.md`“家目录”）。
  - **为什么是 socket**：TCP 的 127.0.0.1 本机任何用户的程序都能连，worker 又不认证，别人就能借采集账号发请求、换掉 cookie。Unix socket 的访问由文件权限决定，不用另做认证。uvicorn 会把 socket 文件设成 0666，所以真正起作用的是所在目录：worker 启动前检查目录属于当前用户、权限不含组和其他人（新建时设成 700，已有的目录不替用户改，只报错），并把 umask 设成 077。
  - 同一个 socket 上已经有 worker 在听就拒绝启动；上次没清掉的 socket 文件（连不上）直接删掉。路径超过系统上限（macOS 103 字节、Linux 107 字节）时启动报错。
  - Node 用自带的 `node:http`（`socketPath`）发请求，不用全局 `fetch`：它要连 socket 得另装 undici，和 Node 内置的那份版本不一定一致。协议以 `src/server/worker.ts` 的 zod schema 为准，Python 端在 `collector/src/tidemarx_worker/protocol.py` 用 pydantic 写对应的模型（JSON 里是 camelCase）。
- **契约测试**：`collector/contract/` 里每条消息一份 JSON 样例，分合法（`valid`）和非法（`invalid`，每条写明原因）。`src/server/workerContract.test.ts`（zod）和 `collector/tests/test_contract.py`（pydantic）都必须接受全部合法样例、拒绝全部非法样例；两边都核对“每个样例文件都有对应的 schema”，加消息时漏了哪边就失败。worker 发出去的消息另外做往返检查：pydantic 读进来再输出必须和样例逐字一致。
- **两边的严格程度**：pydantic 用 strict（不把 `"3"` 当整数、不把时间戳当时间）且不允许多余字段，正则用默认的 Rust 引擎（`$` 和 JS 一样只匹配末尾）。Node 的请求体用 `z.strictObject`，发出前按协议重新组装再校验（cookie 只取两项）；Node 读响应时忽略多余字段，worker 以后加字段不会让 Node 失败。唯一有意的不一致是登录状态：Node 把不认识的状态当作失效（`worker.test.ts` 覆盖），这条不放进契约样例。
- 进程由 launchd 或 systemd 托管，和 Node 进程一样。worker 没起来时网页照常可用，只是不能采集、不能查资料。

### Node 这边的实现

- **worker 协议**只在 `src/server/worker.ts` 定义（`/health`、`/logins`、`/collect`），请求和响应都用 zod 校验，和 worker 的一致性靠契约测试（见上）。不认识的登录状态当作失效，不让整个列表解析失败。采集是后台任务：`POST /collect` 立刻返回任务 ID，`httpWorker.collect` 每 10 秒查一次进度，拿到整份列表才返回，对 `collector.ts` 仍是“给账号、拿列表”。查进度时连不上 worker 连续 6 次（约 1 分钟）才放弃；查到 404（worker 重启过，任务没了）就记为失败。连接方式见上（Unix socket）。
- **采集账号只存在 worker 里**，Node 不存：用途由它属于哪个池决定，self 池的账号就是它要采集的账号（`role.accountId = userId`）。删掉一个被追踪账号自己的登录，它的自动采集一起关掉。
- **自动采集的状态存在 `auto_collect` 和 `collect_runs`**（`schema.sql`）：
  - `auto_collect`：每个账号的间隔、随机浮动、阶段（off / trial / on）、下次采集时间。没有这一行就是关闭。
  - `collect_runs`：每次向 worker 要列表记一行（试跑和定时采集都算），记下结果、失败原因、和上次快照的比对结果，以及写入了哪次快照。“上次采集”和“试跑结果”都从这里读，不另存。
  - 试跑拉到的整份列表暂存在 `collect_runs.snapshot`，确认时原样写入。确认、关闭或重新试跑后清空，不把整份列表留在库里。
- **试跑只比对不写入**：`previewSnapshot` 在事务里照常调用 `importSnapshot`，拿到变化后回滚，所以试跑和正式导入的比对结果是同一份实现算出来的。
- **确认**：写入试跑的那份快照。试跑之后又导入了更新的归档，这份快照就不是最新的了，拒绝确认，要求重新试跑。下次采集时间从快照时间开始算（浮动同下）。
- **定时采集**：`start.ts` 每分钟调用一次 `tick`（worker 就绪时），到点的账号各采一次，同一个账号同时只有一次。下次采集时间在开始时就定下（现在 + 间隔），失败也不提前重试。间隔按每个账号设定的百分比随机浮动（`nextRunAt`；可选准点、±10%、±15%、±25%，默认 ±15%，在设置页改），免得每次都在同样的钟点采、几个账号一直同时开始。改间隔或浮动时从上次采集开始重新算。浮动只管什么时候开始，一次采集里的请求节奏仍由 twscrape 管。拉到的人数和资料对不上时不写入，记一次失败。
- **人数核对的阈值**（`countMatches`）：差 3 人以内，或不超过 0.5%。资料里的人数有缓存、会滞后，所以留一点余量。这是初值，等真实试跑后再调。
- 服务重启时，没跑完的采集记为“中断”。
- **任务中心的数据**（`GET /api/collector/runs?limit=`，最多 200）：从 `collect_runs` 读，从新到旧；进行中的那几次合上内存里的最新进度（`httpWorker.collect` 每次查到进度就回调，`collector.ts` 按 runId 记下，结束时删掉）。进度只给人看，不入库，服务重启后没跑完的照常记为中断。
- 改设置的请求都经过 Hono 的 CSRF 中间件：浏览器从本站页面发出的请求带 `Sec-Fetch-Site: same-origin`，经过 Tunnel 也一样。

### 采集账号与分工

每个登录到 worker 里的 X 账号只做一类事，靠“放进哪个 twscrape 账号池”来保证，不改 twscrape 的代码（它的池会在池内任挑一个可用账号）：

- **查资料池**（`accounts-lookup.db`）：只放真小号，只用来查用户资料（`user_by_id`；twscrape 0.21 没有批量按 ID 查的接口）。
- **self 池**（每个被追踪的账号一个，`accounts-self-<id>.db`）：里面只有这个账号自己，只用来拉它自己的 follower 和 following。池里的账号 ID 就是要采集的账号 ID（cookie 是否真属于它无法核实，见下面“添加”）。
  - 用自己的号拉自己的列表，可能比别人看到的更全，锁推账号的列表也只有本人或关注者能看到。代价是这个号要经过非官方接口，有被限制的风险。所以 **self 采集是每个账号单独的开关，默认关闭**，不开就只靠归档导入，这个号不会通过 twscrape 发出任何请求。
- **接口约定**在 `src/shared/collector.ts`（`GET /api/collector`，`/api/collector/logins…`，`/api/collector/accounts/:id/auto` 和 `…/trial`，任务中心的 `/api/collector/runs`）。前端设置页和 Node 的路由（`src/server/collector.ts`）已经做好；Python worker 也已做好，还没用真实 cookie 跑过。
- **全部在网页上管理**（“采集账号”设置页），不需要登录机器敲命令：
  - 添加：粘贴 `auth_token` 和 `ct0`，或者浏览器扩展导出的整段 cookie（Cookie 请求头、Cookie-Editor 的 JSON、cookies.txt 都认）。前端用 `parseXCookies` 解析，只上传这两项；后端用同一份 `xCookiesSchema` 校验。worker 存进对应的池。不做账号密码登录：X 的登录流程经常要额外验证，cookie 更稳。
  - 选用途：查资料，或者采集某个被追踪的账号。
  - **cookie 属于谁由用户说明**：twscrape 没有“当前登录的是谁”的查询，我们又不自己拼请求（`viewer` 之类），也不额外上传 `twid` cookie。查资料的小号在页面上手填 handle，worker 用 `user_by_login` 查出 ID 和名字；self 采集不用填，worker 用 `user_by_id(被追踪账号 ID)` 查出现在的 handle（归档里的 handle 可能已经改过）。代价：填错了发现不了。self 采集填错的话，请求会由别的号发出，但拉的仍是目标账号的列表，数据本身没错。页面上提示用户确认。
  - 状态：可用、被限流（到几点）、cookie 失效、最近一次使用。失效了可以重新粘贴，也可以删除。
  - **cookie 只写不读**：只存在 worker 的账号库里，Node 不保存，任何接口都不把它返回给前端。worker 的错误信息不回显请求内容；twscrape 的日志只写账号的主键（用户 ID），不写 cookie。
  - **代理（可选）**：每个采集账号可以填一个 http、https 或 socks5 代理（可带用户名密码，必须写端口；格式在 `src/shared/collector.ts` 的 `PROXY_PATTERN`，worker 里有同一个正则，契约样例保证一致）。添加时填，或者在菜单“设置代理”里换、清掉。这个号的所有请求都走它，包括添加、更新 cookie、换代理前试连的那一次查询；不填就从本机网络发出（走 WARP）。代理的密码和 cookie 一样只写不读，接口返回的代理把密码换成 `***`，错误信息里夹带的地址也遮住。

### worker 里的采集账号（`collector/src/tidemarx_worker/logins.py`）

- **存储**：数据目录（家目录里的 `data/worker`，权限 700）里每个池一个 twscrape 账号库（`accounts-lookup.db`、`accounts-self-<ID>.db`），另有 `worker.db` 的 `logins` 表登记每个采集账号的池、handle、名字和添加时间（twscrape 的库里没有地方放这些）。一个 X 账号只能登记一次，所以一个号不会同时在两个池里。
- **twscrape 账号的主键填用户 ID**：twscrape 以 `username` 为主键，但这个字段只用来区分账号和写日志，不发给 X。填 ID，对方改了 handle 也不用动池子。
- **添加和更新 cookie 都先试一次**：建一个只有这份 cookie 的临时池，查一次用户（查资料号按 handle，self 按 ID，更新 cookie 时按已登记的 ID），查到了才写进正式的池，更新时顺便刷新 handle 和名字。这样请求一定是用这份 cookie 发的，失败也不会弄脏正式的池。临时池以 `raise_when_no_account=True`、`wait_timeout=0` 创建：cookie 失效时 twscrape 会把账号标成 inactive，默认返回 `None`（和“查无此人”分不清），这样改成抛错，再看账号是否 inactive，区分“cookie 登录不上”（400，带上 X 的错误）和“被限流”（429）。
- **cookie 交给 twscrape 时编码成 base64(JSON)**：它的 `parse_cookies` 先试着按 base64 解码，普通的 `a=b; c=d` 可能被解成乱码。
- **状态**从 twscrape 的账号算：inactive 是失效；有还没到期的锁是被限流，`limitedUntil` 取最晚的那个。twscrape 取账号时也会先锁 15 分钟、用完解开，两种锁从数据上分不开（没有限流头时它也按 15 分钟锁），所以采集进行中的账号不显示限流。
- **代理**存在 twscrape 账号的 `proxy` 字段（它的 `add_account_cookies` 不收代理，读出来改了再存回去），发请求和生成 `x-client-transaction-id` 时都用它，socks5 由 twscrape 改成 socks5h（域名在代理那边解析）。环境变量 `TWS_PROXY` 在 twscrape 里优先于账号自己的代理，worker 启动时清掉它，代理只有设置页这一个事实来源。换代理时先用池里现有的 cookie 经新代理查一次自己，通了才保存。
- **连不上和被限流分开报**：twscrape 连不上时不抛错，同一个账号重试两次后“冷却 60 秒”再试，从外面看和被限流一样。worker 挂了一个 loguru 接收器（`twlog.py`），按账号记下 twscrape 最后一条警告（它的警告里写着 `username=<主键>`），据此把“连不上 X（经由代理…）：<错误>”和“被限流”分开。这只影响错误信息的措辞，取不到就退回“被限流”；升级 twscrape 时看一眼它的日志格式。
- **写入顺序**：添加时先在 `worker.db` 里开事务登记，再写池子，最后提交；删除时先删池子里的账号（self 池整个文件删掉），再删登记。中途失败不会留下一个没登记、却还能被拿去发请求的 cookie。
  - 网页要先登录（见“登录”）。所有写操作的接口加 Hono 的 CSRF 中间件。

### worker 里的采集（`collect.py`、`jobs.py`）

- **为什么是后台任务**：拉大账号加上等限流可能要几个小时。同步接口行不通：Node 的 fetch（undici）等响应头默认只等 5 分钟，一个挂几个小时的请求也经不起任何一边重启。所以 `POST /collect` 当场做完检查（没有 self 登录、这个号正在采集都直接返回 409），然后在 worker 进程里起一个 asyncio 任务，返回任务 ID；`GET /collect/:id` 返回进行中（阶段、已拉人数、资料里的人数、最近一次有进展的时间）、完成（整份列表）或失败（原因）。
- **不引入队列系统**：任务状态的事实来源是 Node 的 `collect_runs`，调度是 Node 的 `tick`；拉到一半的列表续不上（翻页游标会过期、列表也在变），重启后只能记为失败；失败有意不自动重试。所以 worker 的任务只在内存里，结束的保留 1 小时等 Node 来取，之后清掉。要分到多台机器、或者出现必须跨重启保留的任务时再考虑队列。
- **看门狗**：超过 45 分钟没有任何进展就取消采集，并报出 twscrape 最后一条警告。代理或网络一直不通时，twscrape 每次只冷却 60 秒，永远等不到 20 分钟的限流上限，没有看门狗任务就不会结束。
- **只用这个账号自己的 self 池**发请求，先查资料（拿到资料里的人数），再拉 follower、following。池子以 `raise_when_no_account=True`、`wait_timeout=20 分钟` 创建：限流时 twscrape 等窗口结束再接着翻，等超过 20 分钟就报“被限流”；cookie 失效（账号被标成 inactive）报“cookie 失效了”，带上 X 的错误；连不上报“连不上 X”（见上“连不上和被限流分开报”）。
- **顺序和去重**：twscrape 按 X 返回的条目顺序给出用户，跨页的重复它已去掉；worker 再按第一次出现去一次重。完整性由 Node 用资料里的人数核对。
- **快照时间取拉完的时刻**：翻页期间发生的变化可能已经被拉到，事件的时间上界（`not_after`）必须不早于它们。采集顺带刷新登记里的 handle 和名字。

### 开始追踪一个账号

1. **导入一份归档作为基线**，和现在一样。归档是官方给的完整列表，顺序可靠；GraphQL 拿到的列表是否完整还没验证，不适合当基线。
2. 在网页上**添加这个账号的 self 采集账号**，并**打开“自动采集”**（默认关闭），设好间隔。
3. **试跑：只比对不写入**。第一次采集拿到的列表和当前列表比一遍，不写事件，页面上显示结果（新增、取关、取关后又关注的人数，以及拿到的人数和资料里 `followers_count`、`friends_count` 是否一致）。确认后这次才正式写入，之后按间隔定时采集。几千个取关、人数差很多，说明列表不全或顺序和归档不一致，就不开启。
   - 这一步同时验证了“列表是否完整”和“是否严格按关注时间排序”：归档就是标准答案。
4. 归档生成时间和第一次采集之间隔多久都没关系，这段时间的变化按区间记为“发生在两次快照之间”。

### 列表完整性

- **比对假设拿到的是完整列表**。被截断的列表会被比对成大量取关并写进事件，所以每次采集都核对人数：拿到的人数和 `followers_count`、`friends_count` 相差超过一个小阈值，就不写事件，记一次失败。
- 已知风险：twscrape issue #247 报告过 following 只拿到约 10%。v0.18.0 修了一部分原因，但维护者说 X 可能仍会截断，没人证实修复后能拿全。twscrape 分页时还会静默跳过解析失败的单条。
- 翻页期间列表会变（有人新关注或取关），可能重复或漏掉几条：worker 负责去重（Node 收到重复 ID 会把这次采集记为失败）。把这次快照标记为“非原子”还没做，见 TODO。
- 如果确实拿不全，退路是增量：列表按关注时间倒序，新关注总在最上面，只拉开头几页，拉到和上次快照衔接上就停，新关注仍然准确；取关只靠归档导入或人数变化提示。这会改变“采集产出完整 `Snapshot`”的设计，等第一次试跑的结果出来再定。

### 名字、头像等资料

- **大部分来自采集**：列表接口本来就返回每个人的完整用户对象，worker 把每人一份资料（handle、名字、头像、简介、认证标记、是否锁推）随列表交给 Node（`CollectResult.profiles`），collector 拿到就存，即使这次的列表因为人数对不上没有写入。`Snapshot` 仍然只有 ID，比对只看 ID。
- **存在 `profiles` 表**：以用户 ID 为主键，存最近一次看到的资料、看到的时间（`seen_at`）和最近一次看到或查过的时间（`checked_at`），直接覆盖，不参与比对，不记历史（见 TODO）。
- **缺的逐个查**：只靠归档导入的账号、取关之后不在列表里的人，资料要单独查。twscrape 0.21 没有批量按 ID 查的接口（`UsersByRestIds`），按项目原则不自己补，所以 worker 用查资料池的 `user_by_id` 逐个查（`collector/src/tidemarx_worker/lookup.py`）：
  - 前端 `POST /api/profiles {ids}`（最多 500 个）拿库里有的资料；没有的、或者 `checked_at` 超过 30 天的，Node 去重后排队（`src/server/profiles.ts`），一批 10 个交给 worker，同一时间只有一批在查。响应里的 `pending` 是还在排队的 ID，前端过几秒再要。
  - worker 的池子以 `wait_timeout=0` 创建：所有查资料账号都被限流或失效（或者根本没有查资料账号）时立刻停下，没查的标成 deferred；Node 把这一批和队列里剩下的都放 10 分钟，期间再有人来要也不排队，翻页再快也不会变成连串请求。worker 没运行时同样处理。
  - 查资料期间 twscrape 给用到的账号加“正在用”的锁，worker 把查资料池的账号标成正在用，设置页不显示成限流。
- **查不到的人**（`user_by_id` 返回空：注销、被封或不存在，分不清）：记为 `unavailable` 和查询时间，保留上次看到的资料。界面显示上次的名字（没有就显示 ID）和“已不可用”，单人页写明什么时候查过。
- **简介和认证标记**和名字、头像在同一个用户对象里，不多发请求。简介存 X 给的原文，里面的网址是 t.co 短链；同一个对象的 entities 里有每个短链的原地址和显示文字（twscrape 的 `descriptionLinks`），worker 只留出现在简介里的那些（`descriptionLinks` 里还混着“网站”一栏），存在 `description_links`。链接的边界因此以 X 为准，不靠前端从文字里猜。认证标记按 `verified_type` 分金标（Business）、灰标（Government），其余带 `is_blue_verified` 的是蓝标。
- 头像只存 `pbs.twimg.com` 的 URL，浏览器直接加载（`referrerPolicy="no-referrer"`）。对方换头像后旧 URL 会 404，退回名字首字母，等下次采集或 30 天后重查时刷新。
- 官方 API 的用户查询（第三方资料说每人约 $0.01，用之前去 docs.x.com 核实）和归档 `tweets.js` 里 @ 过的人，降为备选。

### 其他

- **请求从这台常开的机器发出，走 WARP**：用户的 twscrape 项目一直这样跑，几个月没出问题。WARP 和 Cloudflare Worker 的出口同属 AS13335，但 Worker 发出的请求会被自动加上 `CF-Worker` 头，出口 IP 和机房还会随请求漂移，所以不用 Worker 发 X 的请求（这也是不选 Workers 的原因之一）。给某个采集账号填了代理时，它的请求改从代理出去（见“采集账号与分工”）。
- 官方 Account Activity webhook 要求有一个公网能访问的地址：通过 Cloudflare Tunnel 可以接收，但机器关着时会漏收，所以只能当作补充数据源，不能当成唯一的数据来源。

## 依赖版本

`package.json` 里的版本都固定到确切版本，`package-lock.json` 一起提交。选版本时只用发布满两周的版本，并核对过彼此的 peer 依赖。

- `vite` 8.4.0、`@vitejs/plugin-react` 6.3.0：一起升级，升级后跑 `npm run check`、`npm run build`，并用 `npm run dev` 访问一次 `/api/health`。
- `vitest` 4.1.12：升级后跑 `npm test`。
- `better-sqlite3` 13.2.0：原生模块，升级 Node 主版本后要重新安装依赖。它自带的 SQLite 版本（现在是 3.54.1）随包变化，升级后跑 `npm test`。类型定义 `@types/better-sqlite3` 9.6.0 落后于主版本，但 API 没变，以 `npm run typecheck` 能通过为准。
- `hono` 4.13.23、`@hono/node-server` 2.1.11：一起升级，升级后跑 `npm run check`，并用 `npm start` 访问一次首页和 `/api/health`。
- `tsx` 4.23.15：开发时直接运行 TS（`npm run dev`、`npm run tidemarx`）。生产运行的是打包好的 `dist/server`（`docs/install.md`“发布物”），所以它在 devDependencies 里。
- `tar` 8.0.4：`scripts/release.ts` 打可复现的发布物。7.x 有一批解压时的安全问题（8.0.2 起修复），8.x 是重写过的 API（从内存写条目、`portable`）。升级后跑 `npx vitest run scripts`，并把 `npm run release -- build --allow-dirty` 跑两次，确认 `SHA256SUMS` 相同。
- 依赖分两类：`dependencies` 只放服务端运行时要用的（安装时 `npm ci --omit=dev` 只装这些），前端的库、构建和测试工具都放 `devDependencies`。
- `concurrently` 10.0.7：只用于 `npm run dev` 同时启动两个进程。
- 依赖的安装脚本一律不运行（`package.json` 的 `allowScripts`），理由见 `docs/install.md`“发布物”。
- `typescript` 7.0.2（原生版 tsc），只负责类型检查，构建不经过它。

worker（`collector/pyproject.toml`）同样固定确切版本，`collector/uv.lock` 带哈希一起提交。`[tool.uv] exclude-newer` 把解析日期定在一个满两周的时间点，传递依赖也按它解析，升级时把它往后挪。

- `twscrape` 0.21.1：升级后跑 `npm run check`，重新看一眼它的 `telemetry.py` 和 `http.py`（遥测、HTTP 后端），再在设置页试跑一次，看拉到的人数和资料是否吻合。
- `fastapi` 0.165.0、`uvicorn` 0.55.0、`pydantic` 2.14.4：升级后跑 `npm run check`，并用 `npm run dev` 打开一次设置页。
- `pytest` 9.2.0：升级后跑 `npm run test:worker`。
- Node、uv、Python 的版本：Node 和 uv 在 `runtime.env`，Python 在 `collector/.python-version`，开发和安装都只用 uv 下载的那份（理由和升级步骤见 `docs/install.md`“运行时”“升级运行时”）。
- `hono` 停在 4.x：5.0 发布还不到两周。
- `@zip.js/zip.js` 2.25.0：读取归档 zip，浏览器和 Node（测试）都能用。升级后跑 `npm test`，并在浏览器里选一个真实 zip 走一遍。
- `recharts` 3.11.3、`react-is` 19.3.1：图表。`react-is` 是 recharts 的 peer 依赖，版本跟 `react` 保持一致，升级 React 时一起升。升级后跑 `npm run typecheck`、`npm run build`，并在亮色和暗色下各打开一次概览页，看趋势图、柱状图和悬停提示。
- `@base-ui/react` 1.9.0：概览下拉菜单使用 X Analytics 同款的 Base UI Select，日期范围选择器的弹出层用它的 Popover，复用弹层定位、键盘导航和焦点恢复。升级后跑 `npm run check` 和 `npm run build`，在概览页验证键盘选择、Escape 关闭和窄屏弹层定位。
- `react-day-picker` 10.0.2：日期范围选择器里的月历（键盘在格子间移动、读屏标注、按周排列），不引它自带的样式，外观在 `styles.css` 的 `.x-date-*` 里照 X 重画。10.0.3 发布还不到两周。它依赖 `date-fns`。升级后跑 `npm run typecheck`、`npm run build`，并在亮色、暗色和手机宽度下打开一次选择器，选开始、结束，跨月翻页，看选中的带和两头的圆。
- `react-icons` 5.7.0：界面图标（只用 Feather 那一套 `react-icons/fi`；认证标记用 Material 的 `MdVerified`，Feather 没有这种花边徽章），和 ArchiveX 用同一个版本。升级后跑 `npm run typecheck`、`npm run build`，并在宽屏、窄屏、手机宽度下各看一眼侧边栏和列表的图标。
- `linkifyjs`、`linkify-react`、`linkify-plugin-mention`、`linkify-plugin-hashtag` 4.4.0（同一个仓库，版本一起升）：识别简介里的 @提及和 #话题。升级后跑 `npm run typecheck`，并在变化页看一眼带中文标点的简介（提及、话题在标点处断开）。
- `wouter` 3.13.0：前端路由。升级后跑 `npm run typecheck`、`npm run build`，并用 `npm start` 直接打开一个账号页的地址（验证 SPA 回落）和页面间跳转。
- `zod` 4.6.7：校验归档结构，以后也用来校验 API 的请求体。升级后跑 `npm test`。
