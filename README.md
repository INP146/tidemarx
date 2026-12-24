<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.svg">
  <img src="docs/images/banner-light.svg" width="100%" alt="">
</picture>

# tidemarx

<a href="https://react.dev"><img alt="React" src="https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB" /></a>
<a href="https://nodejs.org"><img alt="Node.js" src="https://img.shields.io/badge/Node.js-5FA04E?logo=nodedotjs&logoColor=white" /></a>
<a href="https://www.sqlite.org"><img alt="SQLite" src="https://img.shields.io/badge/SQLite-003B57?logo=sqlite&logoColor=white" /></a>
<a href="https://www.python.org"><img alt="Python" src="https://img.shields.io/badge/Python-3776AB?logo=python&logoColor=white" /></a>
<a href="https://github.com/INP146/tidemarx"><img alt="Repo size" src="https://img.shields.io/github/repo-size/INP146/tidemarx" /></a>
<a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/License-MIT-blue" /></a>

追踪 X（Twitter）账号的关注者和关注的变化：谁新关注了你，谁取关了你，谁取关后又关注回来，以及人数随时间的走势。

自托管：装在你自己的电脑或服务器上，数据只存在你自己的机器上，单用户，网页用密码登录。界面照 X 网页版的样式，手机上也能用（[截图](docs/screenshots.md)）。

## 功能

- **导入官方归档**：在 X 的“设置 → 你的账号 → 下载数据归档”里申请归档，把 zip 拖进网页即可。zip 在浏览器里解析，只上传关注列表，不上传推文、私信等其他内容。每导入一份新的归档，就和上一份比对一次。
- **自动采集（可选，默认关闭）**：添加一个小号的 cookie 后，可以按 handle 追踪任何公开账号，并定时拉取它的列表。锁推账号只能用它自己的号来拉。详见下面的“风险”。
- **变化记录**：新关注、取关、取关后又关注，每条记下发生在哪两次快照之间。可以按关系、日期范围或某两次快照筛选。
- **概览**：关注者、关注的人数走势，以及每段时间的增减。
- **名单**：每个追踪的账号当前的关注者、关注和互关。
- **每个人的详情页**：点开任何人，可以看到这个人的资料，以及和你追踪的账号之间的全部关注、取关记录。
- **多个账号**：一份 tidemarx 可以同时追踪多个账号。“通知”按时间列出所有账号的变化，“搜索”按 handle（包括曾用的）、名字、简介找本地见过的人，“统计”列出数据占了多少空间、哪些账号占得多、磁盘大约还能用多久。不想再追踪的账号可以停止，已有的记录留着。

## 安装

支持 macOS 和 Linux（x64、arm64），只需要 `curl` 和 `tar`，无需 root，也无需预装 Node 或 Python（安装脚本会下载固定版本的运行时，核对哈希后放进 `~/.tidemarx`，不碰系统里已有的环境）。不支持 Windows。

```sh
curl -fsSL https://github.com/INP146/tidemarx/releases/latest/download/install.sh | sh
```

在待安装设备上运行以上命令，装完会自动进入 `tidemarx setup`：设置网页登录密码，装成后台服务（macOS 用 launchd，Linux 用 systemd 用户服务），然后在浏览器里打开 `http://127.0.0.1:8787`。

命令链接在 `~/.local/bin/tidemarx`；这个目录不在 PATH 里时，安装脚本会把它写进 shell 的配置文件（`.bashrc`、`.zshrc` 等），新开的终端直接能用。当前终端要先执行一次 `export PATH="$HOME/.local/bin:$PATH"`。

常用命令：

```sh
tidemarx status             # 是否在运行、网址、版本、家目录
tidemarx password           # 重设登录密码（只能在服务器上设）
tidemarx update             # 更新到最新版（默认只要正式版，见下面“更新”；数据保留，升级前自动备份）
tidemarx service install    # 装成后台服务；uninstall 卸掉
tidemarx service stop       # 停止后台服务（start 启动，restart 重启；不卸掉，下次登录或开机还会运行）
tidemarx uninstall          # 卸载程序，数据保留；加 --purge 连数据一起删
```

所有东西都在 `~/.tidemarx` 里（可以用环境变量 `TIDEMARX_HOME` 改到别处），数据在其中的 `data/`，后台服务的日志在 `logs/server.log`，端口等设置写在 `config.env`。

### 更新

服务每天查一次有没有新版本，有的话打开网页时会提示，在“设置 → 版本”里看发布说明、一键安装；也可以在服务器上运行 `tidemarx update`。

默认只更新到正式版。想提前试预发布版（`-rcN`），在 `~/.tidemarx/config.env` 里加一行，然后重启服务（`tidemarx service restart`）：

```sh
UPDATE_CHANNEL=prerelease   # 默认 stable：只要正式版
```

之后网页上的更新和不带 `--version` 的 `tidemarx update` 都会包括预发布版。改回 `stable` 后不会自动降级，只是之后只提示正式版。也可以直接装指定的版本：`tidemarx update --version 0.1.0-rc3`。

### 远程访问

服务只监听本机（`127.0.0.1`）。要在手机上或别处打开，可以：

- 用 [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) 把它发布到你的域名下：家里的机器不用开放端口。愿意的话，可以再加一层 Cloudflare Access。
- 在公网服务器上，前面放一个负责 HTTPS 的反向代理（如 Caddy, Nginx 等）。

远程访问必须经过 HTTPS：登录 cookie 带 `Secure`，用 http 加局域网 IP 打开时登录不了。在服务所在的机器上直接打开 `http://127.0.0.1:<端口>` 不受这个限制。

## 风险

关于使用“自动采集”的风险，请先读完这一节再打开自动采集。

- **自动采集走的是非官方接口。** 采集用 [twscrape](https://github.com/vladkens/twscrape) 模拟网页端发请求到 GraphQL, 这不是 X 允许的用法，被用于采集的账号可能被限流、要求验证、限制功能，甚至被封。所以：
  - 自动采集默认关闭。不打开的话，tidemarx 只读你上传的官方归档，不会向 X 发出任何请求。
  - 打开后默认用小号去拉别人的公开列表，被追踪的账号本身不经过非官方接口。只有锁推账号必须用它自己的号来拉，你要在这个账号的“采集设置”里明确选择这样做。
  - 建议给小号配一个代理（设置页可填，可防止污染被用于登陆大号的 IP），不要用你在意的号当小号。
- **cookie 等于账号的登录权限。** 添加采集账号时粘贴的 `auth_token` 和 `ct0`，拿到的人可以完全控制那个账号。tidemarx 只把它们存在本机的 `~/.tidemarx/data/worker/` 里（目录权限 700），任何接口都不会把它们返回给网页。请保管好这台机器和网页的登录密码，备份 `~/.tidemarx` 时也要注意。
- **采集到的列表可能不完整。** X 会漏掉一部分人：被封、停用、状态异常的号不出现在列表里。每次采集都会核对人数，缺口突然变大时不写入，但少量缺失可能被记成取关。官方归档是最准的数据来源。
- 这是个人项目，没有任何担保（见 `LICENSE`）。

## 文档

- [`docs/install.md`](docs/install.md)：安装、家目录、后台服务、更新与回退的设计
- [`docs/architecture.md`](docs/architecture.md)：架构、比对算法、数据模型、采集器
- [`docs/TODO.md`](docs/TODO.md)：已知缺口和暂缓的改进
- [`AGENTS.md`](AGENTS.md)：开发环境、目录结构、测试和约定

从源码运行（开发环境）：

```sh
scripts/dev-setup.sh       # 下载固定版本的运行时、装依赖（只需要 curl 和 tar）
source scripts/dev-env.sh  # 每个新 shell 一次
npm run tidemarx -- password
npm run dev                # http://localhost:5173
npm run check              # 类型检查和全部测试
```

## 许可

请在项目中保留原版权声明和 MIT 协议文本，详见 [MIT LICENSE](LICENSE).
