import { BlobReader, type Entry, TextWriter, ZipReader } from "@zip.js/zip.js";
import { MANIFEST_PATH } from "./manifest";
import type { ArchiveFiles } from "./snapshot";

/**
 * 把 zip 包装成 ArchiveFiles。只解压被读到的那几个条目，媒体等大文件不碰。
 * 有些工具重新打包时会多套一层目录（如 twitter-2026-xx/data/...），按 manifest 所在位置推出前缀。
 */
export async function openZipArchive(zip: Blob): Promise<ArchiveFiles & { close(): Promise<void> }> {
  const reader = new ZipReader(new BlobReader(zip));
  const entries = await reader.getEntries();
  const byName = new Map<string, Entry>(entries.map((e) => [e.filename, e]));
  const manifest = entries.find((e) => e.filename === MANIFEST_PATH || e.filename.endsWith(`/${MANIFEST_PATH}`));
  const prefix = manifest ? manifest.filename.slice(0, -MANIFEST_PATH.length) : "";

  return {
    async readText(path) {
      const entry = byName.get(prefix + path);
      if (!entry || entry.directory) return undefined;
      return entry.getData(new TextWriter("utf-8"));
    },
    close: () => reader.close(),
  };
}
