import os from "node:os";
import path from "node:path";

// 家目录和其中各个文件的位置，只在这里算（设计见 docs/install.md“家目录”）。
// 对外只有一个设置：X_FOLLOWER_HOME，没设时是 ~/.x-follower。开发环境由 scripts/dev-env.sh 设成仓库里的 .dev/home。
// worker 在由 Node 带起之前也按同样的布局自己算 socket 和数据目录（collector/src/x_follower_worker/__main__.py），
// 等 Node 带起 worker、把路径传给它以后，布局就只剩这一处（见 docs/TODO.md）。

export interface Paths {
  home: string;
  /** 网页的数据库。 */
  db: string;
  /** worker 的数据目录：twscrape 的账号库（含 cookie）和 worker.db。 */
  workerData: string;
  /** worker 监听的 Unix socket，所在目录只有本用户能进。 */
  workerSocket: string;
  logs: string;
}

/** 家目录：X_FOLLOWER_HOME（相对路径按当前目录算），没设或为空时是 ~/.x-follower。 */
export function resolveHome(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.X_FOLLOWER_HOME || path.join(os.homedir(), ".x-follower"));
}

export function homePaths(home: string): Paths {
  return {
    home,
    db: path.join(home, "data", "x-follower.sqlite"),
    workerData: path.join(home, "data", "worker"),
    workerSocket: path.join(home, "run", "worker.sock"),
    logs: path.join(home, "logs"),
  };
}
