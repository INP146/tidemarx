import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Paths } from "../paths";
import { ConfigError, peekConfig } from "./config";
import { readReleaseInfo, refuseInDevelopment } from "./releaseInfo";

// tidemarx update [--version X.Y.Z]：下载那个版本的安装脚本并运行。更新和重新安装走同一段代码
// （scripts/install.sh，设计见 docs/install.md“更新与回退”）。网页上的更新（src/server/updates.ts）也用这里的 fetchInstaller。
// 不指定版本时按 config.env 的 UPDATE_CHANNEL：stable（默认）是最新的正式版（releases/latest）；
// prerelease 先查出包括预发布在内最新的版本（和网页上的更新同一段代码）。
// 用 curl 下载：它默认就认 https_proxy 等代理设置，和安装时一样。

export function releaseAssetUrl(repository: string, asset: string, version?: string): string {
  return version
    ? `https://github.com/${repository}/releases/download/v${version}/${asset}`
    : `https://github.com/${repository}/releases/latest/download/${asset}`;
}

/** 用 curl 下载一个文件，成功时返回 true。不阻塞事件循环（服务里也用）。 */
export function curlDownload(url: string, file: string): Promise<boolean> {
  return new Promise((resolve) => {
    const p = spawn("curl", ["-fL", "--retry", "3", "--proto", "=https", "--tlsv1.2", "-sS", "-o", file, url], { stdio: ["ignore", "ignore", "inherit"] });
    p.on("error", () => resolve(false));
    p.on("close", (code) => resolve(code === 0));
  });
}

/** 下载那个版本（不指定时是最新的正式版）的 install.sh，按同一个 Release 的 SHA256SUMS 核对，返回它在 dir 里的路径。 */
export async function fetchInstaller(repository: string, version: string | undefined, dir: string): Promise<string> {
  const script = path.join(dir, "install.sh");
  const sums = path.join(dir, "SHA256SUMS");
  if (!(await curlDownload(releaseAssetUrl(repository, "install.sh", version), script)) || !(await curlDownload(releaseAssetUrl(repository, "SHA256SUMS", version), sums))) {
    throw new Error("下载安装脚本失败");
  }
  const expected = /^([0-9a-f]{64}) {2}install\.sh$/m.exec(fs.readFileSync(sums, "utf8"))?.[1];
  const actual = createHash("sha256").update(fs.readFileSync(script)).digest("hex");
  if (expected !== actual) throw new Error("安装脚本的哈希和 SHA256SUMS 对不上");
  return script;
}

export async function update(paths: Paths, version?: string): Promise<number> {
  const info = readReleaseInfo();
  if (!info) return refuseInDevelopment("update");
  if (version === undefined) {
    let channel;
    try {
      channel = peekConfig(paths.config).updateChannel;
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      console.error(`${e.message}，没有更新。`);
      return 1;
    }
    if (channel === "prerelease") {
      // 动态引入：updates.ts 也引用这个文件（fetchInstaller）。
      const { githubNewestRelease } = await import("../updates");
      try {
        const newest = await githubNewestRelease(info.repository, "prerelease");
        if (!newest) {
          console.error("GitHub 上还没有任何发布，没有更新。");
          return 1;
        }
        console.log(`UPDATE_CHANNEL=prerelease：最新的是 ${newest.version}。`);
        version = newest.version;
      } catch (e) {
        console.error(`查最新版本失败：${e instanceof Error ? e.message : String(e)}，没有更新。`);
        return 1;
      }
    }
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tidemarx-update-"));
  try {
    console.log(`下载${version ? ` ${version} 的` : "最新版的"}安装脚本 …`);
    let script: string;
    try {
      script = await fetchInstaller(info.repository, version, tmp);
    } catch (e) {
      console.error(`${e instanceof Error ? e.message : String(e)}，没有更新。`);
      return 1;
    }
    const code = await new Promise<number>((resolve) => {
      const p = spawn("sh", [script, ...(version ? ["--version", version] : [])], { stdio: "inherit", env: { ...process.env, TIDEMARX_HOME: paths.home } });
      p.on("error", () => resolve(1));
      p.on("close", (c) => resolve(c ?? 1));
    });
    return code;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
