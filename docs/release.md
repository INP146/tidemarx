# 发布

发布物是一个与平台无关的 tarball、填好版本的安装脚本和 `SHA256SUMS`，放在 GitHub Releases，由安装脚本和 `tidemarx update` 下载（内容和安装方式见 `docs/install.md`“发布物”）。还没有发布过任何版本。

流程照 EnglishReader（`.local/examples` 里的 Readling）的 App 发布改写：脚本换成 TypeScript（用 `runtime.env` 固定的 Node 跑，测试走 vitest），版本号在 `package.json`，CI 等待 `validate` 的做法和发布说明的审阅标记照搬。

## 通用约定

- **脚本负责准备和校验，人负责提交、打 tag、推送。** 发布脚本（`scripts/release.ts`，`npm run release -- <子命令>`）从不提交、打 tag 或推送。
- **发布说明**放在 `docs/releases/<tag>.md`，同时用作 GitHub Release 的正文；发布失败的 tag 也保留它的说明，作为记录。
- **已推送的 tag 不移动、不删除。** 校验或构建失败，或者发布后发现问题，修好以后用下一个版本号重新发布。

## 版本号

- **只有一个事实来源**：`package.json` 的 `version`（`0.0.0` 表示还没发布过）。`package-lock.json` 里的两处由 `prepare` 用 `npm version` 跟着改，`check` 核对它们一致；发布物里的 `release.json` 是 `build` 从它生成的。其他地方要用版本号时都从这里读，不另写一份。
- **worker 没有自己的版本**：`collector/pyproject.toml` 的 `version` 是 Python 包要求的字段，固定为 `0.0.0`，不跟着发布改（worker 只随发布物一起发布，不单独分发）。`check` 要求它保持 `0.0.0`，免得有人把它当成第二个版本号去“同步”。
- **格式**：SemVer 的 `X.Y.Z`，预发布只用 `X.Y.Z-rcN`（如 `0.1.0-rc1`），tag 为 `v<版本>`。格式和比较只在 `src/server/commands/version.ts`（`tidemarx update --version` 也用它）：`0.1.0-rc1 < 0.1.0-rc2 < 0.1.0-rc10 < 0.1.0 < 0.1.1`，rc 的序号按数字比。
- **开发期间版本号停在上一个已发布版本**，到 `prepare` 时才根据实际改动决定发 patch 还是 minor。看起来“没更新”的版本号是有意的，不要去“修正”。`check` 要求已经合进 HEAD 的 `v*` tag 都不比它新。
- **预发布**不会成为 GitHub 的 Latest Release，所以 `releases/latest/download/` 和不带参数的 `tidemarx update` 都不会装到它；要用那个 Release 自己的 `install.sh`，或者 `tidemarx update --version 0.1.0-rc1`。用来在正式版之前走一遍真实的 `curl | sh`。

## 发布脚本

| 命令 | 作用 |
|---|---|
| `prepare <版本> [--dry-run] [--base-tag <tag>]` | 核对当前状态（同 `check`），要求新版本比当前高；先算好迁移链要改的文件（开发中的 `next` 改成这个版本号、步骤文件 `<上一版>_to_next.ts` 改名，把两份表结构冻结到 `src/server/migrations/schemas/<版本>/`；上一版发布后没开启 `next` 时补一个空步骤），再起草 `docs/releases/v<版本>.md`（交给 AI 或只写模板），起草成功后才写迁移链、用 `npm version` 改 `package.json` 和锁文件，所以起草失败时这些都不变。比较基准默认是上一个版本的 tag，首次发布按整个仓库起草。`--dry-run` 只检查设置和比较基准、列出将修改的文件，不调用 AI 也不写文件。 |
| `check [tag] [--require-notes]` | 核对 `package.json`、锁文件、`pyproject.toml` 的版本，仓库地址，以及数据版本（`scripts/releaseData.ts` 的 `dataErrors`）：迁移链的写法和顺序、每对相邻版本一个首尾对上的步骤、没有链外的步骤、每个已发布版本冻结的表结构和夹具、版本号等于链上最后一个已发布版本、合进 HEAD 的每个 tag 都在链上并且它冻结的表结构和步骤和 tag 上的一样。传入 tag 时要求它和版本号一致、是迁移链的末尾、不是 `0.0.0`；`--require-notes` 要求发布说明的标题对、三个章节都写了、没有 `RELEASE_TODO`。 |
| `build [--allow-dirty] [--allow-unreleased]` | 先核对版本号几处一致（迁移链、夹具和 tag 由发布前的 `check <tag>` 把关，安装测试构建第二个版本时只改了版本号），再构建发布物 `dist/release/tidemarx-<版本>.tar.gz`、`install.sh` 和 `SHA256SUMS`。同一份代码构建两次逐字节一致。工作区有没提交的改动时拒绝（`--allow-dirty` 只用于本机试验）；版本号还是 `0.0.0` 时拒绝（`--allow-unreleased` 给安装测试用）。 |
| `post-release [tag]` | 打完 tag 后在 tag 上运行（要求 HEAD 就是这个 tag、跟踪的文件没有改动）：用这一版的代码生成数据夹具 `src/server/migrations/fixtures/<版本>/`（vitest 写网页的库，pytest 写 worker 的库，已经有了就沿用），再开启下一版的 `next`（空步骤 `<版本>_to_next.ts`）。下一版的版本号这时不用定，留到下一次 `prepare`。 |

迁移链在 `src/server/migrations/chain.ts` 末尾，由发布脚本整段生成（各步骤的 import 和 `CHAIN`），`prepare`、`post-release` 改它，不要手改；`check` 会发现手改过的。数据版本的规则见 `docs/data-versioning.md`。

## 发布说明

- 格式：标题 `# tidemarx v<版本> 发布说明`，必需的章节是“主要变更”“安装与更新”“升级与兼容”（`scripts/releaseNotes.ts`）。“安装与更新”由模板按版本和仓库生成（安装命令、`tidemarx update`、校验方法，预发布另有说明），其余两节由 AI 或人填写。
- **AI 起草**（`scripts/releaseAi.ts`）：在仓库根目录的 `.env`（不提交，模板见 `.env.example`）里设一次：

  ```dotenv
  RELEASE_AI_PROVIDER=claude      # codex / claude / none；没有 .env 时是 none，只生成模板
  RELEASE_AI_MODEL=               # 留空沿用 CLI 自己的设置，不需要 API key
  RELEASE_AI_TIMEOUT_SECONDS=600
  ```

  - shell 里已经设了的同名变量优先于 `.env`；脚本只读这三个键（Node 的 `util.parseEnv`），不执行 `.env`。CI 的 `check` 不读 `.env`，也不调用 AI。
  - `prepare` 先把模板写进 `docs/releases/<tag>.md`，再在仓库根目录非交互地运行本机已登录的 CLI：codex 用 `exec --sandbox workspace-write`；claude 用 `-p`，只允许读文件、搜索、编辑和写入、`git`。
  - Agent 自己读 `AGENTS.md`、本文档、`docs/install.md` 和以前的发布说明，查看比较基准到当前工作区（含未提交的改动）的提交和差异，填写发布说明。比较基准 tag 必须存在并且在 HEAD 的历史里，否则在写任何文件之前就拒绝。
  - 脚本读回写好的文件，检查标题和必需的章节；草稿顶部总带一个 `RELEASE_TODO` 审阅标记（agent 删掉了也会补回），人审阅完删掉全部 `RELEASE_TODO` 后，`check --require-notes` 才能通过。
  - 生成失败、超时或格式不对时，删掉这次新建的草稿，版本号不变；已有的发布说明从不覆盖。claude 失败时报出它给的原因（如网络错误），不显示 stderr。

## CI

- `validate`（`.github/workflows/validate.yml`）：在 PR 和推送 main 时运行。`release check`、全部测试，并在 Ubuntu 和 macOS 上跑安装测试（`docs/install.md`“开发环境 → 测试”）。
- `publish`（`.github/workflows/publish.yml`）：推送 `v*.*.*` tag 时运行。不重跑测试：等这个提交推送到 main 时的 `validate` 成功（还在跑就等；失败了，或者 5 分钟内找不到这次运行，就拒绝发布，所以 tag 必须打在已经推送到 main 的提交上）；同时运行 `check <tag> --require-notes`。两者都通过后用固定的 Node 构建，核对 `SHA256SUMS`，以 `docs/releases/<tag>.md` 为正文创建 GitHub Release，附上 tarball、`install.sh` 和 `SHA256SUMS`。正式版设为 Latest（`--latest`），`-rcN` 标成预发布（`--prerelease --latest=false`）。已经存在的 Release 不覆盖。
- 两条 CI 的 checkout 都带全部历史（`fetch-depth: 0`）：`check` 要看已经合进来的 tag。

## 发版前的手动检查

<!-- 列出自动化测试没覆盖、改到相关代码时要手动走一遍的交互。 -->

测试被跳过不等于通过。看测试输出时，要确认关键用例确实跑了。

## 日常发版

```sh
npm run release -- prepare 0.1.0 --dry-run
npm run release -- prepare 0.1.0
# 审阅（none 模式下是填写）docs/releases/v0.1.0.md，删掉全部 RELEASE_TODO
npm run release -- check --require-notes
npm run check
git diff && git status --short
git add -A && git commit -m "Release v0.1.0"
git push origin main
# 等 main 上的 validate 成功再打 tag（提前打也行，publish 会等它，但它失败时这个 tag 就作废了）
git tag -a v0.1.0 -m "tidemarx v0.1.0"
git push origin v0.1.0
# 收尾：趁 main 还停在发布提交上（HEAD 就是 tag 指向的提交）冻结该版本的夹具，开启下一版的 next
npm run release -- post-release v0.1.0
git add -A && git commit -m "Open development after v0.1.0" && git push origin main
```

下一版改表结构时（`schema.sql` 或 `collector/src/tidemarx_worker/schema.sql`），在开发中的步骤 `src/server/migrations/steps/<上一版>_to_next.ts` 里写怎么把上一版的数据改过来，兜底测试（`src/server/migrations/fixtures.test.ts`）会用每个已发布版本的夹具检查。

## 失败与重跑

- 偶发的环境问题：在 Actions 的 `Publish` 页面重跑失败的 job，已创建的 Release 不会被覆盖。main 上的 `Validate` 偶发失败时，先重跑那次运行，成功后再重跑 `Publish`。
- 代码、版本号或说明有错：修好以后，用下一个版本号（如 `0.1.0-rc2` 或 `0.1.1`）重新 `prepare`。失败的 tag 已经合进 main，也算一个版本，和成功的发布一样先收尾再发下一个；起草下一版的说明时用 `--base-tag` 指向用户实际拿到的上一版，并在说明里写明失败的那一版没有发布物。
