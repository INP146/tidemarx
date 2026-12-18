import { z } from "zod";

// 网页上的更新（设计见 docs/install.md“更新与回退”，服务端在 src/server/updates.ts）。

/** 更新到哪些版本（config.env 的 UPDATE_CHANNEL）：stable 只要正式版，prerelease 也要预发布（rc）。 */
export const UPDATE_CHANNELS = ["stable", "prerelease"] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

/** 页面上显示的版本号：vX.Y.Z（和 git tag 一样）。命令行参数（tidemarx update --version）不带 v。 */
export const versionLabel = (version: string) => `v${version}`;

/** GitHub 上比当前新的版本。 */
export interface AvailableRelease {
  version: string;
  publishedAt: string;
  /** Release 的页面（发布说明）。 */
  url: string;
  /** 发布说明的原文（Markdown）。 */
  notes: string;
}

export type UpdateState =
  | { kind: "idle" }
  | {
      kind: "installing";
      version: string;
      startedAt: string;
      /** 安装脚本最近的输出。 */ log: string[];
    }
  | { kind: "failed"; version: string; message: string; log: string[] }
  /** 装好了。restarting：后台服务正在退出、马上会以新版本被拉起；否则（前台运行）要自己重启。 */
  | { kind: "installed"; version: string; restarting: boolean };

/** GET /api/update */
export interface UpdateStatus {
  /** 正在运行的版本；开发环境是 null（不检查、不能在网页上更新）。 */
  current: string | null;
  /** 装成了后台服务：装好以后自动重启。 */
  supervised: boolean;
  channel: UpdateChannel;
  checkedAt: string | null;
  /** 上次检查失败的原因。 */
  checkError: string | null;
  /** 这个渠道里比当前新的最新版本；没有时为 null。 */
  available: AvailableRelease | null;
  state: UpdateState;
}

/** POST /api/update/install：要装的版本，必须是 available 里的那个（页面上看到的和服务端查到的一致）。 */
export const installUpdateBodySchema = z.object({ version: z.string() });
export type InstallUpdateBody = z.infer<typeof installUpdateBodySchema>;
