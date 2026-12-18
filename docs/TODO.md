# 暂缓的改进与已知缺口

这里记录两类事：已经想清楚、但现在还不值得做的改进；已知还没做或没验证的地方。做掉一项就删掉一项。

## 已知缺口

<!-- - **一句话标题**：缺什么、影响到哪里、怎么验证或从哪里入手。 -->
- **还没接 X Activity API（XAA，follow 事件的 webhook）**：现在只有快照（归档、twscrape 采集）。和快照怎么混用的设计见 `docs/architecture.md`“多个数据源混用”（其中过期归档只核对、图表按时间分段已经做了，和 webhook 无关）。接的时候要做：
  - 比对基准：现在 `importSnapshot` 拿当前列表比对（`src/server/store.ts`），有了不属于快照的事件（webhook）就会凭空多出“取关后又关注”。要改成和上次快照时的列表比，再用区间里的 webhook 事件细化时间。
  - 人数：快照之后的人数按快照累加事件（`snapshotRows`），不属于快照的事件算不进去，要改成按事件的时间算。
  - 动手之前先核实：inbound 的 `follow.unfollow` 是否真的推送、重放能补多久、`event_uuid` 重放时变不变、follow 事件的价格。
- **“取关后又关注”的解释依赖列表严格按关注时间排序**：如果 X 的排序其实不严格，会被解释成大量“取关后又关注”，而且没有自动检测。数据本身不受影响（写完会核对）。可以考虑：某次比对出的“取关后又关注”占比异常高时，在导入结果里提示用户。
- **多 part 归档的拼接顺序没验证过**：现在假设 part0 最新、按 manifest 顺序首尾相接。拿到一份 follower 多到被拆成多个 part 的真实归档后，确认 part0 末尾和 part1 开头的关注时间是连续的（可以用 Snowflake ID 里的注册时间粗略判断），再删掉这一项。
- **部分归档（isPartialArchive）直接拒绝**：还不知道部分归档里会缺什么。遇到真实的部分归档时，看它的 manifest 里 follower、following 是否完整，再决定是否支持。
- **第一版发布前要补的版本机制**：现在数据库只有一份 `schema.sql`，开发期结构变了就重建。发布第一版之前，照 `.local/examples` 的 Readling 实现迁移链（数据版本 = 应用版本、`next`、冻结结构、真实数据夹具和兜底测试），并补上发布脚本里和数据库有关的部分：`post-release`（在 tag 上冻结 SQLite 夹具、开启 `next`），`prepare` 把 `next` 改成正式版本号，`check` 核对迁移链、冻结的结构、夹具和 tag（替换 `scripts/release.ts` 的 `dataVersioningErrors`，它现在拒绝发布任何版本）。发布流程的其余部分（`prepare`、`check`、`build`、AI 起草说明、`publish` 工作流）已经有了。做法见 `docs/data-versioning.md`“实现”和 `docs/release.md`。
- **仓库要公开，第一版发布前按公开项目改写**：现在的 `AGENTS.md` 和 `docs/` 是按“只给作者自己用、跑在作者的一台常开机器上”写的，仓库会公开，给别人自托管。发布前要做：
  - 改写定位：去掉“只给自己用”“常开机器”“走作者的 WARP”这类前提，改成“每个人部署自己的一份”；个人经历（`AGENTS.md`“设计原则”里视频下载器被 shadowban 那条、`docs/architecture.md` 里作者的 twscrape 项目）只留结论；去掉本机路径（如 `~/Projects/ArchiveX`）。
  - 加 MIT 的 `LICENSE`；外壳样式搬自 ArchiveX（MIT），保留它的版权声明。
  - 写 `README`（只用中文）：功能、安装、截图，以及风险说明：自动采集走非官方接口（twscrape），可能让 X 账号受限；cookie 等于账号权限；默认只用官方归档。
  - 公开前再扫一遍 git 历史，确认没有从真实数据里复制来的 ID（规则见 `AGENTS.md`“构建与测试”）。
- **systemd 用户服务还有两件事没测**：CI（Ubuntu 24.04）上真装过：`service install`、更新后自动重启、`service uninstall` 后没有残留都通过了。还没测的是 `kill -9` 后被 systemd 拉起，以及开 linger 后重启机器、不登录也在运行，这两件要一台真的 Linux。测过再删掉这一项。
- **服务日志不轮转**：后台服务的输出一直追加到 `logs/server.log`。采集时 uvicorn 每次查进度都记一行，长期运行会慢慢变大。要么让 Node 自己写日志并按大小轮转，要么少记 worker 的访问日志；等日志真的变大前做。
- **开发环境只在 macOS arm64 和 Linux x64 上跑过**：Linux x64 由 CI（Ubuntu 24.04）跑 `scripts/dev-setup.sh` 和 `npm run check`。Linux arm64、macOS x64 的 Node、uv 哈希照官方校验文件记了，但没实际下载、解压、跑过。有机器（或 CI 有对应 runner）时跑一遍，再删掉这一项。
- **还没有安装方式**：现在只能克隆仓库用开发方式跑。设计见 `docs/install.md`（curl 安装脚本、家目录、固定版本的运行时、`tidemarx` 命令和后台服务）。开发环境和进程结构、发布物的构建（“实现顺序”的 1–6）已经做完；第 7 步（`install.sh`、`update`、`service`、`uninstall`）也做完了，在 macOS 上实测过（launchd：安装、更新后自动重启、崩溃后拉起、卸掉）。第 8 步写了安装测试（`scripts/test-install.sh`）和 CI（`.github/workflows/validate.yml`），CI 在 Ubuntu 24.04 和 macOS 15 上带后台服务跑通了；剩下的是在一台干净的 macOS 和一台干净的 Linux 上手动从零装、更新、卸载一遍（不预先装任何东西，走 `curl | sh`，这要等第一个正式 Release）。作者自己的部署（哪台机器、Cloudflare Tunnel 怎么配、要不要再挡一层 Access、数据库怎么备份）在这之后由作者决定。

## 暂缓的改进

<!--
### 标题

**内容**：要做什么。

**好处**：做完之后能得到什么。

**为什么暂缓**：现在做的代价是什么，收益为什么还不明显。

**什么时候做**（满足其一）：
- 可以观察到的触发条件

**做法提示**：从哪里开始，分几步，做完要更新哪些文档。
-->

### twscrape 采集器的后续

**内容**：采集器第一版（设计见 `docs/architecture.md`“以后的数据源”）之外，几件先不做的事：
- 资料的历史（改名、换头像）另存一张历史表；现在只存最近一次。
- 头像缓存到本地，对方注销后也能看到；现在只存 URL。
- 采集连续失败时主动提醒（现在只在网页上显示状态）。
- 翻页期间列表变了的快照标记为“非原子”（现在只靠 worker 去重）。

**为什么暂缓**：第一版还没做，列表能否拿全也要等第一次试跑才知道，先把主路径跑通。

**什么时候做**：第一版采集器稳定运行后，按实际需要逐项做。
