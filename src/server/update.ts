import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Paths } from "./paths";
import { readReleaseInfo, refuseInDevelopment } from "./releaseInfo";

// x-follower update [--version X.Y.Z]：下载那个版本（默认最新的正式版）的安装脚本并运行。更新和重新安装走同一段代码
// （scripts/install.sh，设计见 docs/install.md“更新与回退”）。用 curl 下载：它默认就认 https_proxy 等代理设置，和安装时一样。

export function releaseAssetUrl(repository: string, asset: string, version?: string): string {
  return version
    ? `https://github.com/${repository}/releases/download/v${version}/${asset}`
    : `https://github.com/${repository}/releases/latest/download/${asset}`;
}

function curl(url: string, file: string): boolean {
  const r = spawnSync("curl", ["-fL", "--retry", "3", "--proto", "=https", "--tlsv1.2", "-sS", "-o", file, url], { stdio: ["ignore", "inherit", "inherit"] });
  return r.status === 0;
}

export async function update(paths: Paths, version?: string): Promise<number> {
  const info = readReleaseInfo();
  if (!info) return refuseInDevelopment("update");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "x-follower-update-"));
  try {
    const script = path.join(tmp, "install.sh");
    const sums = path.join(tmp, "SHA256SUMS");
    console.log(`下载${version ? ` ${version} 的` : "最新版的"}安装脚本 …`);
    if (!curl(releaseAssetUrl(info.repository, "install.sh", version), script) || !curl(releaseAssetUrl(info.repository, "SHA256SUMS", version), sums)) {
      console.error("下载失败，没有更新。");
      return 1;
    }
    const expected = /^([0-9a-f]{64}) {2}install\.sh$/m.exec(fs.readFileSync(sums, "utf8"))?.[1];
    const actual = createHash("sha256").update(fs.readFileSync(script)).digest("hex");
    if (expected !== actual) {
      console.error("安装脚本的哈希和 SHA256SUMS 对不上，没有更新。");
      return 1;
    }
    const r = spawnSync("sh", [script, ...(version ? ["--version", version] : [])], {
      stdio: "inherit",
      env: { ...process.env, X_FOLLOWER_HOME: paths.home },
    });
    return r.status ?? 1;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
