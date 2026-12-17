import fs from "node:fs";
import { z } from "zod";
import { RELEASE_FILE } from "../paths";

// 发布物里的 release.json（由 scripts/release.ts 的 build 写入）：版本、提交、GitHub 仓库。
// 开发时没有这个文件。“是不是开发环境”只在这里判断（AGENTS.md“平台与运行环境”）：
// 开发环境不自更新、不装成后台服务，其余行为和安装后一样。

const releaseInfoSchema = z.object({ version: z.string(), commit: z.string(), repository: z.string() });
export type ReleaseInfo = z.infer<typeof releaseInfoSchema>;

/** 发布物的信息；开发时（没有 release.json）是 undefined。 */
export function readReleaseInfo(file = RELEASE_FILE): ReleaseInfo | undefined {
  if (!fs.existsSync(file)) return undefined;
  return releaseInfoSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
}

/** 开发环境里不能用的命令统一这样拒绝。 */
export function refuseInDevelopment(command: string): number {
  console.error(`开发环境里不能用 ${command}：代码就是仓库本身。更新用 git pull 再运行 scripts/dev-setup.sh。`);
  return 1;
}
