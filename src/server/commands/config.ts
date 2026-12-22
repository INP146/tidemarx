import fs from "node:fs";
import path from "node:path";
import { UPDATE_CHANNELS, type UpdateChannel } from "../../shared/update";

// 家目录里的 config.env：服务的端口和监听地址、更新到哪些版本、图片和视频放在哪（设计见 docs/install.md“家目录”）。
// 格式和 runtime.env 一样，每行一个“键=值”，# 开头是注释。只认下面这些键，写错的键直接报错，免得改了没生效还以为生效了。
// 同名的环境变量优先（临时换个端口试验时用）。改完要重启服务。
// 键名是和用户的约定，第一版发布后改动要带迁移（AGENTS.md“不可逆的东西”）。

export interface Config {
  port: number;
  host: string;
  /** 更新到哪些版本：stable 只要正式版；prerelease 也要预发布（rc），装着 rc 测试新版本时用。 */
  updateChannel: UpdateChannel;
  /** 图片和视频放在哪（绝对路径）；没设时在家目录的 data/media（paths.ts）。 */
  mediaDir?: string;
}

const KEYS = ["PORT", "HOST", "UPDATE_CHANNEL", "MEDIA_DIR"] as const;

export const DEFAULT_CONFIG: Config = { port: 8787, host: "127.0.0.1", updateChannel: "stable" };

/** 第一次 start 时家目录里还没有 config.env，就写进这个模板（只有注释，都是默认值）。 */
export const CONFIG_TEMPLATE = `# tidemarx 的配置。改完重启服务生效（tidemarx service restart，或者重新 start）。
# 同名的环境变量优先。

# 网页的端口
# PORT=8787

# 监听的地址。默认只让本机访问，远程访问走 Cloudflare Tunnel 或反向代理（Caddy 等）。
# HOST=127.0.0.1

# 更新到哪些版本（网页上的更新和 tidemarx update）：stable 只要正式版；prerelease 也要预发布（rc）
# UPDATE_CHANNEL=stable

# 下载的图片和视频放在哪，默认在家目录的 data/media。可以放到别的盘上，写绝对路径。
# 这个目录要自己先建好；外接盘要用盘里的一个目录，不要直接写盘的根目录。改了以后，已经下载的要自己搬过去。
# MEDIA_DIR=/Volumes/Disk/tidemarx-media
`;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export function parseConfig(text: string, env: NodeJS.ProcessEnv = {}, source = "config.env"): Config {
  const values = new Map<string, string>();
  text.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    const eq = line.indexOf("=");
    if (eq <= 0) throw new ConfigError(`${source} 第 ${i + 1} 行不是“键=值”：${line}`);
    const key = line.slice(0, eq).trim();
    if (!(KEYS as readonly string[]).includes(key)) throw new ConfigError(`${source} 第 ${i + 1} 行：不认识的键 ${key}（只有 ${KEYS.join("、")}）`);
    values.set(key, line.slice(eq + 1).trim());
  });
  for (const key of KEYS) if (env[key]) values.set(key, env[key]!);

  const config = { ...DEFAULT_CONFIG };
  const port = values.get("PORT");
  if (port !== undefined) {
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new ConfigError(`PORT 应为 1–65535 的整数：${port}`);
    config.port = Number(port);
  }
  const host = values.get("HOST");
  if (host !== undefined) {
    if (host === "") throw new ConfigError("HOST 不能为空");
    config.host = host;
  }
  const channel = values.get("UPDATE_CHANNEL");
  if (channel !== undefined) {
    if (!(UPDATE_CHANNELS as readonly string[]).includes(channel)) throw new ConfigError(`UPDATE_CHANNEL 应为 ${UPDATE_CHANNELS.join(" 或 ")}：${channel}`);
    config.updateChannel = channel as UpdateChannel;
  }
  const mediaDir = values.get("MEDIA_DIR");
  if (mediaDir !== undefined) {
    if (!path.isAbsolute(mediaDir)) throw new ConfigError(`MEDIA_DIR 应为绝对路径（以 / 开头，不认 ~）：${mediaDir}`);
    config.mediaDir = path.resolve(mediaDir);
  }
  return config;
}

/** 只读不写：没有 config.env 时按默认值（加上环境变量）。开发时 Vite 用它找后端的端口（vite.config.ts）。 */
export function peekConfig(file: string, env: NodeJS.ProcessEnv = process.env): Config {
  return parseConfig(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "", env, file);
}

/** 读家目录里的 config.env；还没有这个文件时先写一份模板（用户知道去哪里改），再按默认值（加上环境变量）。 */
export function readConfig(file: string, env: NodeJS.ProcessEnv = process.env): Config {
  if (!fs.existsSync(file)) fs.writeFileSync(file, CONFIG_TEMPLATE, { mode: 0o600, flag: "wx" });
  return parseConfig(fs.readFileSync(file, "utf8"), env, file);
}
