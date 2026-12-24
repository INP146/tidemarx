import fs from "node:fs";
import path from "node:path";
import type { DiskSpace, SiteStorage } from "../shared/api";
import type { DB } from "./db";
import type { Paths } from "./paths";
import { MIN_FREE_BYTES } from "./posts/media";
import { GROWTH_DAYS, postsStorage } from "./posts/storage";

// 统计页的「储存空间」：数据库、备份的大小看文件，图片和视频的从库里加（posts/storage.ts），在这里拼到一起。

const size = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;

/** 一个目录里全部文件的大小；没有这个目录是 0。只用在文件不多的目录上。 */
function folderBytes(dir: string): number {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { recursive: true, withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw e;
  }
  return entries.reduce((sum, e) => sum + (e.isFile() ? size(path.join(e.parentPath, e.name)) : 0), 0);
}

function disk(dir: string): (DiskSpace & { device: number }) | null {
  try {
    const s = fs.statfsSync(dir);
    return { freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize, device: fs.statSync(dir).dev };
  } catch {
    return null;
  }
}

const space = (d: ReturnType<typeof disk>): DiskSpace | null => d && { freeBytes: d.freeBytes, totalBytes: d.totalBytes };

/** mediaDir：config.env 里另外指定的图片和视频目录；没指定就在家目录里。 */
export function siteStorage(db: DB, paths: Paths, mediaDir: string | undefined, now = new Date().toISOString()): SiteStorage {
  const { photo, video, gif, ...posts } = postsStorage(db, now);
  const home = disk(path.dirname(paths.db));
  const external = mediaDir === undefined ? home : disk(mediaDir);
  return {
    parts: {
      photo,
      video,
      gif,
      database: { bytes: ["", "-wal", "-shm"].reduce((sum, suffix) => sum + size(paths.db + suffix), 0) + folderBytes(paths.workerData) },
      backups: { bytes: folderBytes(paths.backups) },
    },
    ...posts,
    recentDays: GROWTH_DAYS,
    reservedBytes: MIN_FREE_BYTES,
    disk: space(home),
    mediaDisk: external && home && external.device === home.device ? "same" : space(external),
  };
}
