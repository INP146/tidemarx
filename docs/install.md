# 安装与运行

怎么把 tidemarx 装到自己的机器上、怎么常驻和更新，以及开发环境怎么和它对应。还没验证过的地方见 `docs/TODO.md`。整体架构见 `docs/architecture.md`，发布流程见 `docs/release.md`。

参考的成熟做法是 Hermes Agent（NousResearch/hermes-agent）：同样是“常驻服务 + 依赖 Python 环境 + 以后可能有桌面端”。它的安装脚本 `scripts/install.sh`：一个家目录 `~/.hermes` 装下代码、数据和工具；下载固定版本的 uv 并核对哈希，只用自己下载的那份；用 uv 准备 Python，依赖按 `uv.lock` 带哈希安装；命令放进 `~/.local/bin`；后台服务由 `hermes gateway install` 生成（macOS 用 launchd，Linux 用 systemd 用户服务）；桌面端是 Electron 外壳，第一次打开时调用同一个安装脚本。下面和它不同的地方都写明了理由。

## 目标与边界

- 用户机器上唯一的前提是 `curl` 和 `tar`（macOS 和常见 Linux 自带）。不要求预先装 Node、Python 或 uv，也不使用、不修改用户已有的这些环境。
- 每个用户跑的是同一套运行时（Node、Python 的确切版本由我们固定），出了问题能复现。
- 只支持 macOS 和 Linux，**不支持 Windows，以后也不打算支持**。代码可以直接依赖 POSIX（Unix socket、信号、文件权限、符号链接），常驻依赖 launchd / systemd。开发规范见 `AGENTS.md`“平台与运行环境”。
- 开发环境和安装后的形态是同一套：同样固定版本的运行时、同样的家目录布局、同样由 Node 带起 worker 并走 socket，只是代码来自仓库、带热重载（见“开发环境”）。不留“开发时例外”，免得开发时好好的、装出来才出问题。

## 安装渠道

- **唯一的正式渠道是 curl 安装脚本**：`curl -fsSL https://github.com/<仓库>/releases/latest/download/install.sh | sh`。更新用 `tidemarx update`，重跑安装脚本也一样（两者走同一段代码，照 Hermes）。
  - **安装脚本是每个 Release 的附件**（`scripts/install.sh` 由 `release build` 填上版本和仓库，和发布物一起记进 `SHA256SUMS`），不从仓库 main 上取：脚本和发布物版本一一对应，main 上改到一半、还没发布的脚本不会被用户拿到。`releases/latest/download/` 始终指向最新的正式版（预发布 `-rcN` 不算，见 `docs/release.md`“版本号”）。
  - 脚本只做薄薄一层：下载并核对发布物，解开到 `versions/<版本>/`，再载入发布物自带的 `scripts/runtime.sh`，按它的 `runtime.env` 准备运行时。下载、核对运行时的代码只有 `runtime.sh` 一份，开发环境也用它。
  - 参数：`--version X.Y.Z` 装指定版本（预发布写成 `X.Y.Z-rcN`）；`--from-file <tarball>` 装本地构建的发布物（同目录要有 `SHA256SUMS`，安装测试用）；`--no-link` 不链接进 `~/.local/bin`；`--no-setup` 第一次安装后不进入 `tidemarx setup`；`--no-restart` 更新时不重启后台服务（网页上的更新用，见“更新与回退”）。这些参数是对外的约定：旧版本的服务和 `tidemarx update` 会运行新版本的这个脚本，以后的版本都要认它们。
  - **输出**：在终端里先打出标志（ASCII 艺术字，不带颜色），再逐步显示：每步一行，进行中是等待动画，做完换成 ✓ 和用时（超过 2 秒的）；npm、uv 等的详细输出写进临时日志，失败时打出 ✗ 和日志的最后 30 行。输出不是终端时不打标志、没有动画；设了 `NO_COLOR` 或 `TERM=dumb` 时不带颜色。只用 POSIX sh 和 `printf` 的转义，不引入别的工具。
  - **第一次安装后接着设置**：第一次安装（`current` 原来不存在）完成、输出是终端、并且能打开 `/dev/tty` 时，接着运行 `tidemarx setup`（见“第一次设置”）。`curl | sh` 时脚本的标准输入是管道，所以 setup 的输入从 `/dev/tty` 读（rustup 等安装脚本同样如此）。不满足时（CI、重定向了输出）只提示下一步执行 `tidemarx setup`。更新、重装同一个版本时不进入 setup。
  - **PATH**：`~/.local/bin` 不在 PATH 里时，按 `$SHELL` 写进 shell 的配置文件（带标记，只写一次）：zsh 写 `.zshrc`；bash 写 `.bashrc` 和登录时读的那个（`.bash_profile`、`.bash_login`、`.profile` 里第一个存在的，都没有就建 `.profile`）；fish 写 `conf.d/tidemarx.fish`；其他写 `.profile`。脚本改不了当前终端的 PATH，所以在全部输出的最后给出要执行的 `export`。只在第一次安装或者输出是终端时写：网页上的更新由后台服务运行，它的 PATH 不代表用户的终端。`--no-link` 时不写。卸载不删这一行：`~/.local/bin` 是公用目录，别的程序可能也靠它。
- **不做 npm、brew**：`npm i -g` 的前提是用户已有 Node，装上的东西默认用用户的 Node 跑，和“运行时由我们固定”矛盾；brew 的规矩是用它自己的 Node 和 Python。要兼得只能让它们变成“下载并运行安装脚本”的薄入口，多维护一个渠道却没有额外收益。以后真有人要，再按这种薄入口做。
- **不做 Docker**（至少第一版）：宿主机安装已经覆盖了“装到服务器上”，多一个渠道就多一套要测的形态。以后有用户要再加，底层的家目录布局和命令可以照搬进镜像。
- **桌面端（dmg 等）以后再说**：做法照 Hermes，Electron 窗口加载本地服务，第一次打开时调用同一个安装脚本，不另写后端。还要考虑 Apple 的签名和公证。

## 家目录

所有东西都在一个目录里，默认 `~/.tidemarx`，可以用 `TIDEMARX_HOME` 改。不用各平台的惯例位置（`~/Library/Application Support`、XDG）：一个目录跨平台一致，备份、迁移、卸载都只涉及它（Hermes 同样如此）。

```
~/.tidemarx/                 权限 700
  bin/tidemarx               命令（安装脚本生成的 sh 启动器，写死了家目录，用 current 的 runtime.env 指定的 Node 运行 current/dist/server/cli.js），链接到 ~/.local/bin
  versions/<版本>/              一个发布版本的全部代码（解开的发布物，见“发布物”），加上安装时建的 node_modules/、collector/.venv/
  current -> versions/<版本>    当前使用的版本；更新时原子地换这个链接
  tools/
    node-v<版本>-<平台>/         固定版本的 Node
    uv-<版本>-<平台>/            固定版本的 uv
    python/                    uv 下载的固定版本 Python（UV_PYTHON_INSTALL_DIR）
  cache/                       uv 的缓存（UV_CACHE_DIR），卸载时一起删，不留在 ~/.cache
  data/                        tidemarx.sqlite、worker/（采集账号的 cookie 库）、media/（下载的图片和视频）、backups/（升级数据前的备份，不含 media/）
  run/server.sock              服务的控制 socket（单实例锁、status 用）
  run/worker.sock              worker 的 socket
  logs/                        服务日志
  config.env                   端口、更新渠道、媒体目录等配置，权限 600
```

- 数据只在 `data/`，代码只在 `versions/`：升级、回退只动 `current`，不碰数据。
- 对外只有 `TIDEMARX_HOME` 这一个路径设置，数据库、worker 数据、socket、日志的位置都由它推出，只在一处算（`src/server/paths.ts`）。不给单个文件留环境变量：多一个就多一种“数据库在家目录外面”的布局，`status`、`update` 的备份、`uninstall` 都得跟着考虑。唯一的例外是 `config.env` 的 `MEDIA_DIR`：图片和视频会到几百 GB，常要放到另一块盘上；它们本来就不在升级前的备份里。指定的目录要用户自己先建好，tidemarx 不新建：外接盘没插时建出来的会写到系统盘上。目录不在时下载停着，设置页说明原因，插回来自动接着下载，网页的其余部分照常用。`uninstall --purge` 不删家目录外面的媒体，只说明在哪。开发时的家目录是仓库里的 `.dev/home/`（见“开发环境”）。
- Unix socket 的路径有长度上限（macOS 104 字节、Linux 108 字节），`TIDEMARX_HOME` 很深时启动直接报错说明，不静默截断。

## 运行时：固定版本、核对哈希、不和用户的环境混用

- **运行时清单**：Node、uv 的确切版本和各平台安装包的 SHA-256，只记在仓库根目录的 `runtime.env` 一处，安装脚本和开发环境的准备脚本都读它。格式是每行一个 `键=值`，不用 JSON：安装脚本运行时机器上还没有 Node，sh 解析 JSON 只能靠 awk 硬拆（Hermes 就是这样），`键=值` 用 sh 和 Node 都能简单可靠地按行读（不 `source` 它）。下载、核对的代码在 `scripts/runtime.sh`，开发环境和安装脚本共用。Python 的版本只记在 `collector/.python-version`（uv 原生就读它，再抄一份进 `runtime.env` 就成了两个事实来源），Python 安装包的哈希由 uv 自己核对。平台只有四种：macOS arm64/x64、Linux x64/arm64（glibc）。
- **Node**：清单里记确切版本和 nodejs.org 官方安装包（`node-v<版本>-<平台>.tar.gz`）的 SHA-256。安装脚本下载、核对、解压到 `tools/`。better-sqlite3 等原生模块用这个 Node 安装，版本永远匹配，用户升级自己的 Node 也不受影响。版本选当时的 Active LTS 里发布满两周的最新版（现在是 26.14.0），开发环境用的也是它（见“开发环境”）。版本核对只读 `runtime.env`；`package.json` 不写 `engines`，免得成为第二个版本来源。
- **不往用户的 PATH 里放 `node`**：只放 `tidemarx` 一个命令。Hermes 把它的 Node 链接进了 `~/.local/bin`，会悄悄改掉用户在终端里用到的 `node`（实际遇到过）。
- **uv**：同样固定版本、记录哈希、从 GitHub Releases 下载到 `tools/`，不用用户已有的 uv，也不运行 uv 官方的 `curl | sh`（照 Hermes）。
- **Python**：worker 的 `.python-version` 写确切版本（现在是 3.14.10：3.13 已转为只修安全问题；3.15 才发布两个月，先不用），`python-preference = "only-managed"`，只用 uv 下载的 Python（来自 python-build-standalone）。**不借用系统 Python**：Hermes 会先找系统里同一小版本的 Python，但只用来启动它自己的包管理器，应用依赖从不装进去；我们没有这一步，借用只能省一次下载，却让运行环境随用户的 Homebrew 等变化（改之前开发环境就跑在 Homebrew 的 3.13.12 上）。
- **worker 依赖**：安装时 `uv sync --frozen` 装进 `versions/<版本>/collector/.venv/`（按 `uv.lock` 带哈希；和开发时同一个相对位置，Node 按代码目录找它，见 `src/server/paths.ts`）。运行时直接用这个 venv 的 Python 启动 worker，不经过 uv，也不联网。

## 发布物

- 发布时构建好一个与平台无关的 tarball `tidemarx-<版本>.tar.gz`，附 `SHA256SUMS`，由 `npm run release -- build`（`scripts/release.ts`）生成，见 `docs/release.md`。解开后的布局和仓库一样，代码里按代码目录找文件的地方（`src/server/paths.ts` 的 `CODE_ROOT`）开发和安装后算法相同：
  - `dist/web/`：构建好的前端；`dist/server/`：打包好的后端 ESM（`vite.server.config.ts`，入口 `dist/server/cli.js`，运行时不再需要 tsx）。npm 包不打进去，靠安装时的 `npm ci`。
  - `collector/` 的源码、`pyproject.toml`、`uv.lock`、`.python-version`；`schema.sql`；`package.json` 和锁文件；`runtime.env` 和 `scripts/runtime.sh`（更新时用新版本的清单准备运行时）。
  - `release.json`：版本和提交，`tidemarx status` 读它；开发时没有这个文件，显示“开发版”。
  - 文件只取 git 跟踪的和构建输出，不会混进 `.venv`、`__pycache__`、`.DS_Store`；`build` 最后解开检查一遍，并运行一次里面的 `tidemarx help`。
- **可复现**：同一个提交构建两次逐字节相同。条目从内存写入、按路径排序、权限统一、mtime 用提交时间、不写属主（node-tar 的 reproducible 做法）。gzip 的字节还取决于 zlib，构建用的是 `runtime.env` 固定的 Node，所以在哪台机器上构建都一样。工作区有没提交的改动时拒绝构建（本机试验可以 `--allow-dirty`，`release.json` 的提交带 `-dirty`）。
- 放在 GitHub Releases。安装脚本取最新的正式版本（或 `--version` 指定），先核对 `SHA256SUMS` 再解压，然后用固定的 Node 执行 `npm ci --omit=dev`、用固定的 uv 在 `collector/` 里执行 `uv sync --frozen --no-dev` 装运行时依赖。运行时的 npm 依赖只有服务端和命令行用的几个（hono、@hono/node-server、better-sqlite3、zod、@date-fns/tz，命令行的 @clack/prompts、picocolors）；`dist/server/cli.js` 本身不静态引用 npm 包（各命令按需加载），`build` 在没装依赖的发布物里跑 `tidemarx help` 自检，前端的库都在 devDependencies，构建时已经打进 `dist/web`。
- **用户机器上不编译、不跑依赖的安装脚本**：npm 11 默认不运行没批准的安装脚本，`package.json` 的 `allowScripts` 把现有的几个明确设成不运行。better-sqlite3 13 的包里自带四个平台的预编译 N-API 二进制（`prebuilds/`），不跑安装脚本也能加载，跨 Node 主版本通用。加新依赖时如果它有安装脚本，`npm install-scripts ls` 会列出来，先想清楚再在 `allowScripts` 里决定。
- 不像 Hermes 那样克隆 git 仓库再在用户机器上构建：那样要装全部开发依赖、在用户机器上跑构建，出错的地方更多。

## 统一的命令 `tidemarx`

```sh
tidemarx setup              # 第一次设置：设密码、装成后台服务、打开网页（第一次安装后自动运行）
tidemarx start              # 前台运行服务（网页 + API，带起 worker）
tidemarx password           # 设置或重设登录密码
tidemarx status             # 是否在运行、版本、家目录、数据库大小（在运行时退出码 0，没运行时 3）
tidemarx service install    # 装成后台服务并启动；uninstall 卸掉，stop / start 停止、启动（不卸掉），restart 重启
tidemarx update             # 更新到最新版本
tidemarx uninstall          # 卸掉服务和代码；数据默认保留，--purge 才删（--yes 不再确认）
```

- **命令的实现**：入口是 `src/server/cli.ts`，start、password、status 已经有（开发时 `npm run tidemarx -- <命令>`），service、update、uninstall 在第 7 步加。子命令自己分发，不用 commander 之类的库：命令只有几个，它们的帮助文本是英文的，要汉化得覆盖内部格式。参数错误退出码 2。
- **同一个家目录只能运行一个服务**：`start` 先占住 `run/server.sock`（控制 socket）再打开数据库、带起 worker。能连上就说明已经有服务在运行，拒绝启动并给出它的 PID 和网址；连不上（上次被 kill -9 留下的）就删掉重来。不用 PID 文件：PID 会被别的进程复用，“文件里的 PID 还活着”不等于服务还在。`status` 经同一个 socket 问运行中的服务（PID、网址、采集服务是否就绪、启动时间），不打开数据库，服务没运行时也不会建库。目录权限的要求和 worker 的 socket 一样。
- **一个服务，Node 带起 worker**（`src/server/worker/workerProcess.ts`）：用户和服务管理器只看到一个服务。开发时一样（见“开发环境”）。
  - Node 启动时以 `collector/.venv/bin/python -I -m tidemarx_worker --socket <家目录>/run/worker.sock --data <家目录>/data/worker` 启动 worker。路径由 Node 算好传进去，worker 不读 `TIDEMARX_HOME`；命令行参数是两者之间的内部约定，不是给用户的配置。`-I` 让 `PYTHONPATH`、当前目录影响不到加载哪份代码。
  - 健康检查通过才算就绪；定时采集只在就绪时进行（刚启动、正在重启时跳过，不白白用掉一次排期）。
  - worker 退出就按退避重启（1 秒起每次翻倍，最多 60 秒；稳定跑满 60 秒后从头算）；60 秒内没就绪就结束它重来。启动检查没通过（如同一个 socket 上已有 worker）也走同样的重启，日志里有原因。
  - Node 退出时先给 worker SIGTERM，5 秒内没退出就 SIGKILL。worker 在自己的进程组里，终端的 Ctrl-C 只打到 Node，由 Node 收尾。
  - Node 被 `kill -9` 来不及收尾：worker 的标准输入是和 Node 之间的管道，Node 一死管道就断，worker 读到结尾自己正常退出（清掉 socket）。不靠轮询父进程 PID。
  - worker 中途重启时，进行中的采集任务（只在 worker 内存里）没了，Node 查进度查到 404，按现有逻辑记为失败。
- **worker 改用 Unix socket**：目录只有本用户能进，所以本机其他用户的程序连不上 worker，不需要另加共享密钥，也不占端口。开发时也用 socket，不再留 TCP 端口：调试直接 `curl --unix-socket <家目录>/run/worker.sock http://worker/health`。Node 侧用自带 `node:http` 的 `socketPath`，worker 侧用 uvicorn 的 `uds`。
- **后台服务**（`src/server/commands/service.ts`）：`tidemarx service install | uninstall | start | stop | restart`，生成并加载服务配置，都以当前用户身份运行，不需要 root。开发环境里拒绝执行。
  - 服务运行家目录里的 `bin/tidemarx start`，输出写到 `logs/server.log`。停止时只给 Node 发 SIGTERM，由 Node 停掉 worker。
  - 服务名：默认家目录是 `tidemarx`；别的家目录是 `tidemarx-<路径的短哈希>`，几份安装互不冲突。“默认家目录”按 `HOME` 算，所以换了 `HOME` 试装时也是 `tidemarx`。
  - macOS：`~/Library/LaunchAgents/<服务名>.plist`，`launchctl bootstrap gui/<uid>` 加载；`RunAtLoad`，非正常退出才重启（`KeepAlive` 的 `SuccessfulExit=false`）。它只在该用户登录后运行，常开的 Mac 要打开自动登录；要开机就跑、不登录，需要 LaunchDaemon（要 root），第一版不做。只用 SSH 登录时没有 `gui/<uid>` 域，加载会失败并提示。
  - Linux：systemd 用户服务（`$XDG_CONFIG_HOME/systemd/user/`，默认 `~/.config/systemd/user/`），`enable` 再 `restart`；`Restart=on-failure`，`KillMode=mixed`（只给 Node 发 SIGTERM，超时再结束其余进程）。要在不登录时也运行要开 linger：`service install` 检查，没开就执行 `loginctl enable-linger <用户>`，失败（要授权）就提示用 sudo 开。家目录路径里有空白、引号、反斜杠或 `%` 时 systemd 的配置写不了，直接报错。
  - `service install` 时这个家目录的服务正在前台运行，就拒绝（同一个家目录只能运行一个，装上的服务会一直启动失败）。装好或重启后等控制 socket 回答，给出网址和日志位置；20 秒内没起来就提示看日志。
  - 安装脚本更新完，如果正在运行的服务是后台服务，执行新版本的 `service restart --if-installed` 重启它；前台运行的只提示要重启。
  - `service stop` 停止但不卸掉：macOS 上 `launchctl bootout`，plist 留着；Linux 上 `systemctl --user stop`，不 disable。所以下次登录或开机还会自动运行，不想让它再运行要 `service uninstall`。停止后等控制 socket 不再回答；这个家目录的服务是前台运行的（没装后台服务，或者停掉后台服务后还有一个在回答）就提示用 Ctrl-C。
  - `service start` 已经在运行就只报告网址；否则和 `restart` 走同一条路（按这个版本重写配置再加载），等它起来。
  - `status` 里有一行“后台服务”：装了没有、哪种、服务名。
- **卸载**（`src/server/commands/uninstall.ts`）：`tidemarx uninstall` 卸掉后台服务，删掉 `current`、`versions/`、`bin/`、`tools/`、`cache/`、`run/` 和 `~/.local/bin` 里指向这里的链接（指向别处的不动）；`data/`、`logs/`、`config.env` 留着，重新安装接着用，所以不再确认。`--purge` 连家目录整个删掉（包括采集账号的 cookie），终端里要输入 `purge` 确认，不在终端里时必须加 `--yes`。删之前确认这是 tidemarx 的家目录（有 `versions/` 或 `bin/tidemarx`，并且不是用户主目录或根目录），这个家目录的服务正在前台运行时拒绝。开发环境里拒绝执行。
- **配置 `config.env`**（`src/server/commands/config.ts`）：每行一个 `键=值`，只认 `PORT`（默认 8787）、`HOST`（默认 127.0.0.1）、`UPDATE_CHANNEL`（更新到哪些版本：默认 `stable` 只要正式版，`prerelease` 也要预发布，见“更新与回退”）和 `MEDIA_DIR`（图片和视频放在哪，绝对路径，默认家目录的 `data/media`，见“家目录”），写错的键或值直接报错，同名环境变量优先。第一次 `start` 时没有这个文件就写一份全是注释的模板。改完重启服务生效。
- **网页只监听 127.0.0.1**（`config.env` 里可改端口）。远程访问走 Cloudflare Tunnel，或公网服务器上前面放负责 HTTPS 的反向代理（Caddy 等）；生产模式的登录 cookie 带 Secure，远程只能经 HTTPS 用，在本机直接用 http 打开时例外（见 `docs/architecture.md`“登录”）。
- **命令的输出**：颜色和符号（✓、✗、!）由 `src/server/commands/ui.ts` 统一（picocolors：输出不是终端、`NO_COLOR`、`TERM=dumb` 时自动不带颜色，被脚本 grep、写进日志时是纯文字）；`status` 是对齐的键值。交互（输密码、确认、等待动画）用 `@clack/prompts`（纯 JS，没有原生模块，Astro、Svelte 等的创建向导在用），`setup` 和 `password` 共用（`src/server/commands/prompts.ts`，问新密码的提示只有一份）；`password` 不在终端里时照旧从标准输入读第一行，脚本里能用。`uninstall --purge` 的确认仍用 readline（要输入 `purge`，不是是/否）。

### 第一次设置 `tidemarx setup`

`src/server/commands/setup.ts`。第一次安装后由安装脚本自动运行，之后也可以单独再跑（比如当时跳过了后台服务）。只在终端里运行；每一步都调用已有命令的同一段代码（`password.ts` 的 `setPassword`、`service.ts` 的 `installService`），只负责问和串起来：

1. **登录密码**：没设过就输入两次（至少 8 个字符）；设过就问要不要重设，默认沿用。数据要由新版本的服务先升级、读不了时跳过，最后提醒执行 `tidemarx password`。密码仍然只能在服务器上设，不做“网页上第一次打开时设密码”（见 `docs/architecture.md`“登录”）。
2. **后台服务**：已经在运行（后台或前台）就不动；装了但没在运行就启动；没装就问要不要装（默认装），装好后等控制 socket 回答，最多 20 秒，起不来就给出日志位置。开发环境里跳过（`npm run dev`）。
3. **打开网页**：服务在运行时，在本机的浏览器里打开 `http://127.0.0.1:<端口>`（监听 `0.0.0.0` 时也换成 127.0.0.1）。经 SSH 登录的（看 `SSH_CONNECTION` 等）、没有图形界面的 Linux（没有 `DISPLAY`、`WAYLAND_DISPLAY` 或 `xdg-open`）只给出网址；`--no-browser` 也只给网址。
4. **总结**：网址、家目录、日志、常用命令，以及远程访问要经 Cloudflare Tunnel 或 HTTPS 反向代理。

按 Ctrl-C 或 Esc 随时退出，已经做完的步骤保留。

## 开发环境

开发环境是安装形态的一个变体：运行时、家目录布局、进程结构都一样，区别只在代码来自仓库（前端走 Vite、后端 `tsx watch` 热重载）、家目录在仓库里。

### 准备

```sh
git clone … && cd tidemarx
scripts/dev-setup.sh        # 按 runtime.env 下载 Node、uv 到 .dev/tools/（核对哈希），再装 npm 依赖，uv 按 .python-version 下载 Python 并装 worker 的依赖
source scripts/dev-env.sh   # 把 .dev/tools 里的 node、npm、uv 放到 PATH 最前面（像 Python venv 的 activate）
```

- `dev-setup.sh` 和 `install.sh` 共用下载、核对运行时的那段代码，不各写一份。版本或哈希变了，重跑它就更新到新版本。
- 不想每次手动 `source`：仓库附一个 `.envrc`，装了 direnv 的人进目录自动生效（可选，不强制）。不用 mise、nvm、fnm 这类版本管理器：它们各自有一份版本声明，和 `runtime.env` 成了两个事实来源，而且不核对我们记的哈希。
- **用错了运行时直接报错**：`npm run dev`、`npm run check` 等脚本开头先核对 Node 和 uv 的版本和 `runtime.env` 一致（`scripts/check-runtime.mjs`，由 `package.json` 的 pre 脚本调用），不一致就退出并提示 `source scripts/dev-env.sh`，不带着别的版本继续跑（原生模块是按固定的 Node 编译的，换个版本轻则加载失败，重则行为不同）。worker 一侧由 `python-preference = "only-managed"` 和确切的 `.python-version` 保证。
- `.dev/` 整个被 git 忽略。删掉它再跑 `dev-setup.sh` 就是一个全新的开发环境。
- `collector/.venv` 仍放在 `collector/` 里（编辑器按惯例在这里找），但由 `.dev/tools` 里的 uv 和 Python 建出来。

### 家目录和数据

- 开发用的家目录是 `.dev/home/`，布局和 `~/.tidemarx` 一样（`data/`、`run/`、`logs/`、`config.env`），没有 `versions/` 和 `current`（代码就是仓库本身）。由 `scripts/dev-env.sh` 设 `TIDEMARX_HOME` 指过去，和安装后用的是同一个设置、同一份代码，不是代码里的开发分支。它总是覆盖 shell 里已有的 `TIDEMARX_HOME`（那可能指向装好的那份）；npm 脚本开头检查它设了没有，没 source 过 `dev-env.sh` 就不会落到 `~/.tidemarx`。
- 做试验换一个临时家目录，不动 `.dev/home`：`TIDEMARX_HOME=.local/try/<名字> npm run dev`。
- 测试不碰任何家目录：内存数据库、临时目录、假 worker，照现在的做法。

### 跑起来

- `npm run dev` = Vite（前端，5173）+ 后端（`tsx watch`，按开发家目录的 `config.env` 监听，默认 8787）。Vite 的 `/api` 转发地址用同一个函数（`peekConfig`）从 `config.env` 和同名环境变量算出，不写死；和装好的 tidemarx 同时运行时，在 `.dev/home/config.env` 里给开发环境换一个 `PORT`。端口被占时 `start` 报错退出，说明去哪里换端口。worker 由 Node 带起、走 `.dev/home/run/worker.sock`，和安装后一样，没有另起的 worker 进程。`tsx watch --include 'collector/src/**/*.py'` 让改了 worker 的 Python 代码时也重启 Node，worker 跟着换成新代码；Node 里没有开发模式的分支。
- worker 用 `collector/.venv` 的 Python 直接启动，不经过 `uv run`（和安装后一样）；`npm run dev`、`server`、`start` 开头先 `uv sync --frozen`，`uv.lock` 变了也不会带着旧依赖跑。
- 在终端按 Ctrl-C 时，`concurrently` 会再给后端补一个 SIGTERM，`tsx watch` 收到第二个信号就直接 SIGKILL 掉 Node（日志里有 “Force killing”）。这时 worker 靠标准输入的管道断开自己退出，不会留下。
- 命令也和安装后一样，通过 `npm run tidemarx -- <子命令>` 调用：`start`、`password`、`status`（`npm run dev` 里的后端就是 `start`）。以后加的 `service`、`update`、`uninstall` 在开发环境里拒绝执行（开发环境不装成后台服务、不自更新）。
- `status` 的“版本”在开发时显示“开发版”和代码目录：版本号来自代码目录的 `package.json`，发布构建时才写进去（见 `docs/release.md`）。
- 端口被占时换端口：`config.env` 或 `PORT=8797`，配一个临时家目录，就不会和常开的 `npm run dev` 抢 socket 和数据库。

### 测试

- `npm run check`：类型检查 + 全部测试（含 worker 的 pytest），现在的范围不变。
- **安装测试**（`scripts/test-install.sh`，`npm run test:install`）：构建两个版本的发布物（当前版本和补丁号加一），在干净的环境里（`env -i`，只有 HOME、SHELL、系统 PATH 和一个 UTF-8 的 locale）走一遍：安装（`--no-setup`）→ `status` → `password` → 写 `config.env` → 启动，请求页面和 `/api/auth/session` → 更新（前台运行的继续用旧版本，`status` 说明；重启后用上新版本，数据还在）→ 停止 → `uninstall`（数据留着）→ 重新安装接着用（输出重定向到文件，验证不在终端里时不进入 setup、只提示）→ `uninstall --purge`。`setup` 的交互部分没有自动测试，改了它要在终端里实际走一遍。确认家目录、`current`、PATH 里的命令都按预期出现和消失。
  - 本地在 `.local/try/test-install/` 下的临时 HOME 里跑，不注册后台服务。网络慢时加 `--seed-tools` 用开发环境里核对过的运行时，省掉下载（卸载后重新安装那一步仍会下载）。跳过的部分在输出里写明，不当成测过。
  - CI（`.github/workflows/validate.yml`）在 Ubuntu 和 macOS 上用 `--service` 跑：用真实的 HOME（systemd 用户服务只认用户自己的 `~/.config`），以后台服务代替前台运行，并验证更新后服务自动重启。Ubuntu 上先 `loginctl enable-linger` 让 systemd 用户实例起来。
  - 保留 locale 是有意的：`env -i` 清掉 locale 时，shell 脚本里 `$变量` 紧跟中文的问题看不出来，而真实用户的终端都是 UTF-8（安装脚本因此在最后一步失败过，见 `AGENTS.md`“已知坑”）。
  - 改了 `runtime.env`、家目录布局、安装或更新的代码、`tidemarx` 的命令时必须跑；发布前 CI 上必须通过。
- `service install` 要真的注册 launchd / systemd，只在 CI 的一次性机器上测，本地测试跳过它，并在输出里写明“跳过了”，不当成通过。

### 升级运行时

1. 改 `runtime.env` 的版本（Python 改 `collector/.python-version`），填上新安装包的 SHA-256：从 nodejs.org 的 `SHASUMS256.txt`（先用 Node 发布者的 GPG 公钥验签）和 uv Release 附带的 `.sha256` 取，不自己下载后现算。
2. `scripts/dev-setup.sh` 重建开发环境（依赖要按新 Node 重新编译或下载预编译包）。
3. `npm run check` 和安装测试都通过，再提交。提交说明写升级的理由。

## 更新与回退

- `tidemarx update [--version X.Y.Z]`：下载那个版本（不指定时按 `config.env` 的 `UPDATE_CHANNEL`：`stable` 是最新的正式版，`prerelease` 是包括预发布在内最新的版本）的 `install.sh` 和 `SHA256SUMS`，核对后运行。新版本装进 `versions/<新版本>/`、依赖装好后才原子地切换 `current`（先建新链接再改名覆盖）。用 curl 下载，和安装时一样认 `https_proxy` 等代理设置。开发环境里拒绝执行（判断只在 `src/server/commands/releaseInfo.ts` 一处：没有 `release.json` 就是开发环境）。
- 正在运行的服务继续用旧版本：Node 按真实路径找代码目录，`current` 换了也不影响已经启动的进程，重启后才用上新版本。装成后台服务的，`install.sh` 最后用 `tidemarx service restart` 重启它；`service restart` 也按新版本重新写一遍 launchd / systemd 的配置，服务的配置跟着版本走。
- **网页上的更新**（设置页“版本”，`src/server/updates.ts`、`src/web/pages/settings/update.tsx`）：服务每天查一次 GitHub API 的 Release 列表（启动一分钟后第一次；页面上也可以手动查），按 `UPDATE_CHANNEL` 筛选（`stable` 去掉预发布）后取版本号最大的，比当前新就显示版本号和发布说明。只能装查到的那一个：回退和装指定的版本用命令行（降级在网页上没有意义，偷到会话的人也不能拿它把服务弄挂）。开发环境不查也不能装，测试这条路径就在装好的机器上设 `UPDATE_CHANNEL=prerelease`、发一个新的 rc。
  - 提示（`src/web/updateNotice.tsx`）：页面上的版本号都写成 `vX.Y.Z`（和 tag 一样；命令行参数不带 `v`）。服务查到新版本以后，第一次打开网站弹一个窗口（版本号、发布说明，“去更新”到设置页）；之后每个页面标题栏的右边挂着“有新版本”，直到装上。弹过哪个版本记在浏览器的 localStorage 里，不进库：只是“别再弹”的提示，换个设备再弹一次也无妨。只看打开网站时取到的状态，在设置页手动查到的不弹。
  - 装：服务下载那个版本的 `install.sh`（和 `tidemarx update` 同一段代码，核对哈希），带 `--no-restart` 运行，输出显示在页面上，也写进 `logs/update.log`。这期间旧版本照常提供网页。
  - 换：不能让安装脚本用 `service restart` 重启：它是服务的子进程，macOS 上 `launchctl bootout` 会连它一起结束，`bootstrap` 就执行不到，服务停掉。所以装成后台服务的（launchd / systemd 的配置里设了 `TIDEMARX_SERVICE=1`），装好后服务以退出码 75 退出，由 launchd（`KeepAlive` 的 `SuccessfulExit = false`）/ systemd（`Restart=on-failure`）拉起，启动器按 `current` 找到新版本，再照常升级数据；页面等服务回来、版本变了就刷新。前台运行的没人拉起，只装好、提示重启。正在进行的采集会中断，下次照常采集。
  - 新版本升级数据失败时服务起不来，网页也打不开（数据由事务回滚，没有坏）：在服务器上 `tidemarx update --version <原版本>`。确认对话框里写明这一点。
  - 安装测试（`--service`）拆开验证了这两半：`--no-restart` 只切换 `current`，服务非正常退出后被拉起时用上新切换的版本。从网页触发、真的从 GitHub 下载的完整一遍，在装着 rc 的机器上设 `UPDATE_CHANNEL=prerelease`、发下一个 rc 时手动走（见 `docs/TODO.md`）。
- 保留当前和上一个版本的目录（回退用）、正在运行的服务用的版本，以及它们用到的 Node、uv；其余的删掉。正在运行的版本经控制 socket 问（它报告自己的代码目录）：连续更新两次而不重启时，服务还在用更早的那个目录，删了它页面和 worker 就会坏掉（实测发生过）。服务回答了却说不出代码目录时这次不清理。`status` 在运行的版本和已安装的不同时会写出来。
- 数据只升不降：`db.ts` 拒绝打开更新版本写过的库，所以数据升级后不能简单回退到旧版本。`update` 只换代码，不碰数据；新版本的 `tidemarx start` 在占住单实例锁、带起 worker 之前按迁移链升级，升级前用 `VACUUM INTO` 把 `data/` 里的每个库备份到 `data/backups/<原版本>-<时间>/`（保留到下一次升级成功为止），不由安装脚本复制文件：服务可能正开着库，直接复制 WAL 模式的库文件不安全。升级失败时数据原样、服务不启动，`tidemarx update --version <原版本>` 换回旧代码就能接着用。其他命令（如 `password`）遇到要升级的数据就拒绝，免得旧服务还在跑时被新版本抢先升级。详见 `docs/data-versioning.md`。

## 实现顺序

大改动，分步做，每步都跑完整测试。1–5 是开发环境和进程结构，先做，做完开发环境就是最终的样子（记在 `docs/TODO.md`）；6–8 是安装方式，在它们之后：

1. 运行时清单和开发环境：`runtime.env`、`scripts/runtime.sh`、`scripts/dev-setup.sh`、`scripts/dev-env.sh`、脚本开头的版本核对；worker 只用 uv 下载的固定版本 Python。
2. worker 改用 Unix socket，Node 的 `httpWorker` 连 socket，契约测试跟着改。
3. 统一路径：家目录和 `paths` 模块，开发用 `.dev/home/`，替换分散的环境变量和 `data/`。
4. Node 启动、监视 worker 子进程；`npm run dev` 不再另起 worker。
5. `tidemarx` 命令的骨架：start、password、status（`npm run password` 并进来）。
6. 生产构建：后端编译成 JS，构建发布 tarball 和 `SHA256SUMS`（和发布脚本一起，见 `docs/release.md`）。
7. `install.sh`，以及 `tidemarx` 的 service、update、uninstall。
8. 安装测试脚本和 CI（Ubuntu、macOS），并在一台干净的 macOS 和一台干净的 Linux 上手动从零装一遍、更新一遍、卸载一遍。

## 已定的取舍

- 安装脚本从每个 Release 的附件下载，不从仓库 main 上取（见“安装渠道”）。
- Linux 第一版只做 systemd 用户服务，不做系统级服务（`--system`）：开了 linger（`loginctl enable-linger`，给自己的用户开一般不需要 root）以后，用户服务不登录也会开机运行，效果接近系统级，又不需要 root。以后有人需要再加。
