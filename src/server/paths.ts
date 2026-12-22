import os from "node:os";
import path from "node:path";

// 家目录和其中各个文件的位置，只在这里算（设计见 docs/install.md“家目录”）。
// 对外只有一个设置：TIDEMARX_HOME，没设时是 ~/.tidemarx。开发环境由 scripts/dev-env.sh 设成仓库里的 .dev/home。
// worker 不自己算，由 Node 启动时用命令行参数传给它（workerProcess.ts）。

export interface Paths {
  home: string;
  /** 网页的数据库。 */
  db: string;
  /** worker 的数据目录：twscrape 的账号库（含 cookie）和 worker.db。 */
  workerData: string;
  /** worker 的采集账号登记。由 worker 新建（文件名和 collector/src/tidemarx_worker/logins.py 一致），由 Node 在启动 worker 前迁移。 */
  workerDb: string;
  /** 下载的图片和视频（src/server/posts/media.ts）。不在升级前的备份里。 */
  media: string;
  /** 升级数据前的备份（src/server/migrations/migrate.ts）。 */
  backups: string;
  /** worker 监听的 Unix socket，所在目录只有本用户能进。 */
  workerSocket: string;
  /** 服务的控制 socket：单实例锁，tidemarx status 经它问运行中的服务（control.ts）。 */
  serverSocket: string;
  logs: string;
  /** 后台服务的输出（launchd、systemd 都写到这里）。 */
  serviceLog: string;
  /** 最近一次网页上的更新时安装脚本的输出（src/server/updates.ts）。 */
  updateLog: string;
  /** 配置：端口、监听地址（config.ts）。 */
  config: string;
  /** 安装脚本生成的命令（后台服务运行它的 start）；开发环境没有。 */
  launcher: string;
}

/**
 * 代码的根目录：开发时是仓库，安装后是 versions/<版本>/。和家目录无关。
 * 这个文件开发时在 src/server/，发布物里打包进 dist/server/，两处到根目录的层数相同（见 vite.server.config.ts），所以它要留在 src/server/ 顶层。
 * 代码目录里的位置只在这里算。
 */
export const CODE_ROOT = path.resolve(import.meta.dirname, "../..");

/** 构建好的前端（生产模式下由服务提供）。 */
export const WEB_DIR = path.join(CODE_ROOT, "dist", "web");

/** 发布物里记下版本和提交的文件（由 scripts/release.ts 的 build 写入）；开发时没有。 */
export const RELEASE_FILE = path.join(CODE_ROOT, "release.json");

/** 表结构（db.ts 按它建库、核对结构哈希）。 */
export const SCHEMA_FILE = path.join(CODE_ROOT, "schema.sql");

/** worker.db 的表结构：worker 按它建库，Node 把它算进结构哈希和迁移后的核对。 */
export const WORKER_SCHEMA_FILE = path.join(CODE_ROOT, "collector", "src", "tidemarx_worker", "schema.sql");

/** worker 用的 Python：worker 依赖装在 collector/.venv（开发时 scripts/dev-setup.sh，安装时安装脚本用 uv sync 建）。 */
export const WORKER_PYTHON = path.join(CODE_ROOT, "collector", ".venv", "bin", "python");

/** 家目录：TIDEMARX_HOME（相对路径按当前目录算），没设或为空时是 ~/.tidemarx。 */
export function resolveHome(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.TIDEMARX_HOME || path.join(os.homedir(), ".tidemarx"));
}

export function homePaths(home: string): Paths {
  return {
    home,
    db: path.join(home, "data", "tidemarx.sqlite"),
    workerData: path.join(home, "data", "worker"),
    workerDb: path.join(home, "data", "worker", "worker.db"),
    media: path.join(home, "data", "media"),
    backups: path.join(home, "data", "backups"),
    workerSocket: path.join(home, "run", "worker.sock"),
    serverSocket: path.join(home, "run", "server.sock"),
    logs: path.join(home, "logs"),
    serviceLog: path.join(home, "logs", "server.log"),
    updateLog: path.join(home, "logs", "update.log"),
    config: path.join(home, "config.env"),
    launcher: path.join(home, "bin", "tidemarx"),
  };
}
