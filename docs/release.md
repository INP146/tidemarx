# 发布

发布物是一个与平台无关的 tarball 和 `SHA256SUMS`，放在 GitHub Releases，由安装脚本下载（内容和安装方式见 `docs/install.md`“发布物”）。还没有发布过任何版本。

## 通用约定

- **版本号只有一个事实来源**：`package.json` 的 `version`（`0.0.0` 表示还没发布过）。其他地方要用版本号时都从这里读，不要另写一份；发布物里的 `release.json` 是 `build` 从它生成的。采用 SemVer，tag 为 `v<版本>`。
- **开发期间版本号停在上一个已发布版本**，到准备发布时才根据实际改动决定发 patch 还是 minor。看起来“没更新”的版本号是有意的，不要去“修正”。
- **脚本负责准备和校验，人负责提交、打 tag、推送。** 发布脚本（`scripts/release.ts`，`npm run release -- <子命令>`）提供下面这些子命令，并且从不提交、打 tag 或推送。现在只实现了 `build`，其余和版本机制一起做（见 `docs/TODO.md`）：

  | 命令 | 作用 |
  |---|---|
  | `prepare <版本> [--dry-run]` | 校验新版本号比上一个高，起草发布说明，最后才改版本号，这样起草失败时什么都没变。`--dry-run` 只列出将要修改的文件。 |
  | `check [tag] [--require-notes]` | 核对版本号、迁移链、夹具等一致；传入 tag 时要求它和版本号一致；`--require-notes` 要求发布说明已经填写完、并且没有审阅标记。 |
  | `build [--allow-dirty]` | 构建发布物 `dist/release/x-follower-<版本>.tar.gz`。同一份代码构建两次，结果逐字节一致，并生成 `SHA256SUMS`。工作区有没提交的改动时拒绝（`--allow-dirty` 只用于本机试验）。 |
  | `post-release [tag]` | 在 tag 上运行，做发布后的收尾：冻结该版本的测试夹具，开启下一版的开发阶段。 |

- **发布说明**放在 `docs/releases/<tag>.md`，同时用作 GitHub Release 的正文；发布失败的 tag 也保留它的说明，作为记录。
  - 可以由 AI 起草：读本仓库的文档和上一个 tag 以来的差异。
  - 草稿顶部总带一个 `RELEASE_TODO` 审阅标记，人审阅完删掉后，`check --require-notes` 才能通过。
- **CI 分两条**：
  - `validate`（`.github/workflows/validate.yml`，已有）：在 PR 和推送 main 时运行全部测试，并在 Ubuntu 和 macOS 上跑安装测试（`docs/install.md`“开发环境 → 测试”）。
  - `publish`（还没有，和版本机制一起做）：推送 tag 时触发，不重跑测试，只确认被打 tag 的提交在 main 上的 `validate` 已经通过，再构建并创建 Release，已存在的 Release 不覆盖。所以 tag 必须打在已经推送到 main 的提交上。
- **已推送的 tag 不移动、不删除。** 校验或构建失败，或者发布后发现问题，修好以后用下一个版本号重新发布。失败的 tag 照常做发布后的收尾。

## 发版前的手动检查

<!-- 列出自动化测试没覆盖、改到相关代码时要手动走一遍的交互。 -->

测试被跳过不等于通过。看测试输出时，要确认关键用例确实跑了。

## 日常发版

```sh
<脚本> prepare X.Y.Z --dry-run
<脚本> prepare X.Y.Z
# 审阅 docs/releases/vX.Y.Z.md，删掉全部 RELEASE_TODO
<脚本> check --require-notes
# 跑完整测试
git add -A && git commit -m "Release vX.Y.Z"
git push origin main
# 等 main 上的 validate 成功
git tag -a vX.Y.Z -m "vX.Y.Z"
git push origin vX.Y.Z
# Actions 成功后，在 tag 上收尾
<脚本> post-release vX.Y.Z
git add -A && git commit -m "Open development after vX.Y.Z" && git push origin main
```

## 失败与重跑

- 偶发的环境问题：直接重跑失败的 job，已创建的 Release 不会被覆盖。
- 代码、版本号或说明有错：修好以后，用下一个版本号重新 `prepare`。
