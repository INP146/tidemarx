# 数据版本与迁移

<!-- 适用于会在用户那边留下持久数据的项目，包括本地文件、数据库、配置、缓存格式、对外 API 的存储结构。没有这类数据就删掉本文件。
     第一个公开版本发布之后，所有存储格式的变化都按本文处理。 -->

## 基本原则

1. **数据分两类。**
   - **源数据**：丢了就无法找回（用户内容、进度、设置、密钥）。这类数据由迁移步骤转换格式。
   - **派生数据**：可以从源数据重新算出来（缓存、索引、渲染结果、缩略图）。这类数据不做格式转换，由迁移步骤要求从源数据**重建**。不要把派生数据当成源数据，只生成一次。
2. **整份数据只有一个版本**，即最后一次迁移到的应用版本。不给每个文件各定一套版本号。
3. **只在相邻的已发布版本之间迁移。** 每对相邻版本之间恰好有一个步骤，数据没有变化也写一个空步骤。跨多个版本升级时依次执行，不写跨版本的捷径步骤。
4. **步骤是纯函数**：输入上一版的冻结快照，输出下一版的快照和要求的重建，不引用会继续变化的现行模型。
5. **版本发布后，它的快照和步骤就冻结**，不再修改、不再删除。开发中的那一步可以随便改。
6. **下一版的版本号到发布时才定。** 开发中的步骤用占位名 `next` 命名；`prepare` 时改成真正的版本号，发布后由 `post-release` 开启新的 `next`。
7. **不允许带着数据降级。** 数据版本比应用新时，不读也不写，只提示用户安装新版本。
8. **存下来的枚举要容忍未知值。** 遇到不认识的取值，丢掉这一条或退回默认值，不能让整个文件解码失败。
9. **配置键名只在一处定义**，一旦发布就不再挪作他用。
10. **落盘要可恢复**：先写临时文件和日志，再逐个替换，原文件留作备份。中途中断时，下次启动把未完成的替换做完；任何一步失败都保留原文件。

## 兜底检查

- 每个已发布版本保存一份**真实数据目录**作为测试夹具（由 `post-release` 用 tag 上的代码生成）。每次测试都要求每个夹具都能迁移到当前版本，并能被现行模型加载。
- 派生数据的生成逻辑变了，而开发中的步骤没有要求重建时，测试失败。
- 发布脚本的 `check` 核对迁移链、快照、步骤、夹具与 git tag 是否一致。

## 实现

参考实现是作者的另一个项目 Readling（不在本仓库；`DataVersion.swift`、`Migrator.swift`、`Snapshots/`、`Migrations/`、`DataMigrationTests.swift`、`Tools/app_release.py`），照它的结构改写成 SQLite 的版本。具体做法见 `docs/architecture.md`“数据库版本”。

| Readling | tidemarx |
|---|---|
| `DataVersion.chain`、`migrations` | `src/server/migrations/chain.ts` 的 `CHAIN`（版本和步骤），`chainErrors` 核对首尾相接 |
| `data-version.json` | `tidemarx.sqlite` 的 `data_version` 表（版本 + 两份表结构的哈希），管整个 `data/` |
| `Migration_<A>_to_<B>.swift` | `src/server/migrations/steps/<A>_to_<B>.ts`：`{ from, to, up({ db, hasWorker }) }`，只写 SQL |
| `Snapshots/V<版本>.swift` | 冻结的表结构 `src/server/migrations/schemas/<版本>/`（网页的库和 `worker.db` 各一份）；开发中的结构就是 `schema.sql` 和 `collector/src/tidemarx_worker/schema.sql` |
| `Migrator`（日志化提交、`.bak`） | `src/server/migrations/migrate.ts`：`VACUUM INTO` 备份，一个事务里跑完全部步骤，失败整体回滚 |
| 降级时整屏提示 | `openDatabase` 不读也不写，`start` 报错退出 |

- **已经做了**：迁移链、版本标签和排序、升级本身（备份、跨两个库的事务、回滚、外键检查、只由 `start` 升级），测试在 `src/server/db.test.ts`、`src/server/migrations/chain.test.ts`。已发布的版本（`0.1.0-rc1` 起）都在链上，最后是开发中的 `next`。
- **夹具和兜底测试**（`src/server/migrations/fixtures.test.ts`）：
  - 每个已发布版本一份，放在 `src/server/migrations/fixtures/<版本>/`，在它的 tag 上设 `TIDEMARX_WRITE_FIXTURE=<目录>` 由两边的测试写出：网页的库和 `facts.json` 由 `src/server/migrations/testing/fixture.ts` 的 `writeFixture` 写（经过真实的导入、试跑和定时采集、登录接口，每张表都有数据）；`worker/`（`worker.db` 和 twscrape 的账号库，cookie 是假的）和 `worker-logins.json` 由 `collector/tests/test_fixture.py` 经 worker 的接口写。数据是合成的，ID 一眼能看出是编的。
  - 每个夹具升级到当前版本后核对：版本是当前的；现行代码读出来的几项读数（`readFacts`：各账号的当前列表、每次快照的增减、自动采集的状态、采集记录、资料、时区、密码能登录）和当时记下的 `facts.json` 一样；两个库的结构和按当前两份表结构新建的一致（`describeSchema` 比较 `pragma table_xinfo`、索引和外键，不比较建表语句的文本：`ALTER TABLE` 之后存下的语句和直接新建的写法不同；CHECK 约束 pragma 看不到，比较不到）；`worker.db` 里登记的采集账号还在。
  - 接口的返回形状变了，改 `readFacts` 里的映射，不改已经冻结的 `facts.json`。
  - 刚 `prepare` 完、还没 `post-release` 的那一版（链的末尾是正式版本）还没有夹具：它的数据就是这份代码写出的。哪些版本应该已经有夹具由 `src/server/migrations/fixtureVersions.ts` 的 `versionsWithFixtures` 决定，发布脚本的 `check` 和兜底测试共用，所以发布提交上的 `validate` 不会因为缺这一版的夹具失败。
  - 测试总会用这份代码现写一份夹具走一遍同样的核对（还没有收尾的已发布版本时只有这一条），并确认丢了数据时核对会失败。
- **发布脚本**（`scripts/releaseData.ts`，用法见 `docs/release.md`）：迁移链在 `chain.ts` 末尾，由脚本整段生成（各步骤的 import 和 `CHAIN`），比 Readling 用正则改任意写法的源码稳。`prepare` 把 `next` 改成版本号、步骤文件改名、把两份表结构冻结到 `schemas/<版本>/`；`check` 核对迁移链、步骤、冻结的结构、夹具、版本号和 tag，并且要求已发布版本冻结的表结构和步骤和它的 tag 上的一样；`post-release` 在 tag 上生成夹具、开启新的 `next`。步骤文件里写字面量 `to: "next"`，不 import `NEXT`：`chain.ts` import 步骤，步骤再从它取值就成了循环引用。
