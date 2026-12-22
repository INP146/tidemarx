import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import Database from "better-sqlite3";

// 把 ArchiveX 下载的图片和视频整理成 tidemarx 的目录结构：<帖子ID>/<序号>.<扩展名>。用法和设计见 docs/posts.md“从 ArchiveX 导入”。
// 只在同一块盘上改名，不复制内容。默认只报告，--apply 才动文件；动之前先把新旧位置写进对照表，--undo 照它改回去。
// 只动图片和视频，ArchiveX 的 JSON 和数据库都不碰。从不覆盖已有的文件。

/** 对照表，在新目录里。每行一个 JSON：{ from, to }，分别相对旧目录和新目录。 */
export const MOVES_FILE = ".archivex-moves.jsonl";
const READERS = 16;
const EXTENSION: Record<string, string> = { ".jpg": "jpg", ".jpeg": "jpg", ".png": "png", ".webp": "webp", ".gif": "gif", ".mp4": "mp4" };

export interface Move {
  from: string;
  to: string;
}
export interface Plan {
  /** 要改名的。 */
  moves: Move[];
  /** 上次已经整理好的。 */
  done: number;
  bytes: number;
  /** 留在原处的，和原因。 */
  left: { from: string; reason: string }[];
}

/** ArchiveX 下载好的一个文件。 */
export interface MediaFile {
  post_id: string;
  media_type: string;
  source_url: string;
  local_path: string;
  sha256: string | null;
}
/** ArchiveX 存的帖子 JSON（twscrape 的 Tweet）里媒体的部分。 */
export interface RawMedia {
  photos?: { url: string }[] | null;
  videos?: { variants?: { url: string }[] | null }[] | null;
  animated?: { videoUrl: string }[] | null;
}

/** 一条帖子的媒体地址，按 tidemarx 的序号：图片、视频、GIF（collector 的 posts.py `to_media`）。视频的几个版本都算同一个。 */
export function mediaUrls(m: RawMedia | null | undefined): string[][] {
  return [
    ...(m?.photos ?? []).map((p) => [p.url]),
    ...(m?.videos ?? []).map((v) => (v.variants ?? []).map((x) => x.url)),
    ...(m?.animated ?? []).map((g) => [g.videoUrl]),
  ];
}

/** 同一个文件，X 前后给的地址参数会变（视频的 ?tag=）。 */
export const withoutQuery = (url: string) => url.split("?")[0];

/**
 * 一条帖子下载好的文件各排第几，两个脚本都按这个来。JSON 里列出的按它的顺序；没列出的（X 后来不给了）按下载的先后接在后面。
 * 和已经排上的内容一样的是重复下载，不排。扩展名不认识的也不排。
 */
export function placeMedia(media: RawMedia | null | undefined, files: MediaFile[]): { placed: Map<MediaFile, { position: number; file: string }>; left: Map<MediaFile, string> } {
  const urls = mediaUrls(media);
  const positions = new Map<number, MediaFile>();
  const rest: MediaFile[] = [];
  for (const f of files) {
    const position = urls.findIndex((u, i) => !positions.has(i) && u.some((x) => withoutQuery(x) === withoutQuery(f.source_url)));
    if (position < 0) rest.push(f);
    else positions.set(position, f);
  }
  const left = new Map<MediaFile, string>();
  const contents = new Set([...positions.values()].map((f) => f.sha256));
  let next = urls.length;
  for (const f of rest) {
    if (f.sha256 !== null && contents.has(f.sha256)) left.set(f, "和同一条帖子里的另一个文件内容一样");
    else {
      positions.set(next++, f);
      contents.add(f.sha256);
    }
  }
  const placed = new Map<MediaFile, { position: number; file: string }>();
  for (const [position, f] of positions) {
    const ext = EXTENSION[path.extname(f.local_path).toLowerCase()];
    if (ext) placed.set(f, { position, file: path.join(f.post_id, `${position}.${ext}`) });
    else left.set(f, "不认识的扩展名");
  }
  return { placed, left };
}

/** 只读打开 ArchiveX 的数据库。 */
export function openArchive(file: string): Database.Database {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  const version = db.pragma("user_version", { simple: true });
  if (version === 3) return db;
  db.close();
  throw new Error(`只认 user_version = 3 的 ArchiveX 数据库，这份是 ${String(version)}。先用 ArchiveX 自己升级。`);
}

/** 下载好的文件，按帖子分组，每组里先下载的在前。 */
export const downloadedMedia = (db: Database.Database): Map<string, MediaFile[]> =>
  groupBy(
    db
      .prepare(
        "SELECT owner_tweet_id AS post_id, media_type, source_url, local_path, sha256 FROM media WHERE download_status = 'completed' AND local_path IS NOT NULL ORDER BY created_at, id",
      )
      .all() as MediaFile[],
    (f) => f.post_id,
  );

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}

/** 文件大小；没有这个文件为 undefined。 */
export const fileSize = (file: string) => fs.promises.stat(file).then((s) => s.size, (e: NodeJS.ErrnoException) => (e.code === "ENOENT" || e.code === "ENOTDIR" ? undefined : Promise.reject(e)));

/** 算出每个文件该去哪。只读。 */
export async function planMoves(dbFile: string, from: string, to: string, onProgress?: (done: number, total: number) => void): Promise<Plan> {
  const db = openArchive(dbFile);
  let posts: [string, MediaFile[]][];
  let raws: Map<string, string | null>;
  try {
    posts = [...downloadedMedia(db)];
    raws = new Map(db.prepare("SELECT tweet_id, raw_json_path FROM posts").raw().all() as [string, string | null][]);
  } finally {
    db.close();
  }
  const plan: Plan = { moves: [], done: 0, bytes: 0, left: [] };

  async function one([id, files]: [string, MediaFile[]]): Promise<void> {
    const leave = (f: MediaFile, reason: string) => plan.left.push({ from: f.local_path, reason });
    if (!/^\d+$/.test(id)) return files.forEach((f) => leave(f, "帖子 ID 不对"));
    const raw = raws.get(id);
    let media: RawMedia | null | undefined;
    try {
      if (!raw) throw new Error();
      const post = JSON.parse(await fs.promises.readFile(inside(from, raw), "utf8")) as { id_str?: string; media?: RawMedia | null };
      if (post.id_str !== id) throw new Error();
      media = post.media;
    } catch {
      return files.forEach((f) => leave(f, "读不到帖子的原始 JSON，定不了序号"));
    }
    const { placed, left } = placeMedia(media, files);
    for (const [f, reason] of left) leave(f, reason);
    for (const [f, { file: target }] of placed) {
      const [source, existing] = await Promise.all([fileSize(inside(from, f.local_path)), fileSize(path.join(to, target))]);
      if (source === undefined && existing !== undefined) plan.done++;
      else if (source === undefined) leave(f, "数据库里有，文件不在");
      else if (source === 0) leave(f, "空文件");
      else if (existing !== undefined) leave(f, "新位置已经有文件");
      else {
        plan.moves.push({ from: f.local_path, to: target });
        plan.bytes += source;
      }
    }
  }

  let next = 0;
  await Promise.all(
    Array.from({ length: READERS }, async () => {
      while (next < posts.length) {
        await one(posts[next++]!);
        if (next % 2000 === 0) onProgress?.(next, posts.length);
      }
    }),
  );
  return plan;
}

/** 按计划改名。中途断了重新跑一遍（重新算计划）就接着来。 */
export function applyMoves(moves: Move[], from: string, to: string): void {
  if (moves.length === 0) return;
  fs.mkdirSync(to, { recursive: true });
  if (fs.statSync(from).dev !== fs.statSync(to).dev) throw new Error("新旧目录不在同一块盘上，不能只改名。什么都没动。");
  // 先记下全部要动的，再动第一个。
  const fd = fs.openSync(path.join(to, MOVES_FILE), "a");
  try {
    fs.writeFileSync(fd, moves.map((m) => `${JSON.stringify(m)}\n`).join(""));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  for (const m of moves) rename(inside(from, m.from), inside(to, m.to));
}

/** 照对照表改回去。返回改回了几个，和两边都没有、或者旧位置又有了文件而没动的几个。 */
export function undoMoves(from: string, to: string): { restored: number; skipped: number } {
  const lines = fs.readFileSync(path.join(to, MOVES_FILE), "utf8").split("\n").filter(Boolean);
  // 同一个文件可能记了几次（中途断了又重跑）。
  const moves = new Map(lines.map((l) => [l, JSON.parse(l) as Move]));
  const result = { restored: 0, skipped: 0 };
  for (const m of moves.values()) {
    const [old, now] = [inside(from, m.from), inside(to, m.to)];
    if (fs.existsSync(old)) {
      if (fs.existsSync(now)) result.skipped++;
    } else if (!fs.existsSync(now)) result.skipped++;
    else {
      rename(now, old);
      result.restored++;
    }
  }
  return result;
}

function rename(source: string, target: string): void {
  // renameSync 会直接覆盖，先看一眼。
  if (fs.existsSync(target)) throw new Error(`${target} 已经有文件，停在这里。没有覆盖它。`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.renameSync(source, target);
}

/** 数据库、对照表里的相对路径不能指到目录外面。 */
export function inside(root: string, relative: string): string {
  const full = path.resolve(root, relative);
  if (!full.startsWith(path.resolve(root) + path.sep)) throw new Error(`路径指到了目录外面：${relative}`);
  return full;
}

const USAGE = `用法（先停掉 ArchiveX，再把它的数据库复制一份出来）：
  npx tsx scripts/archivexMedia.ts --db <数据库的副本> --from <ArchiveX 的 data/archive> --to <新的媒体目录> [--report <文件>] [--apply]
  npx tsx scripts/archivexMedia.ts --undo --from <ArchiveX 的 data/archive> --to <新的媒体目录>

不加 --apply 只报告，不动文件。新旧目录要在同一块盘上。--report 把留在原处的文件和原因写进文件。`;

async function main(): Promise<number> {
  const { values: v } = parseArgs({
    options: { db: { type: "string" }, from: { type: "string" }, to: { type: "string" }, report: { type: "string" }, apply: { type: "boolean" }, undo: { type: "boolean" } },
  });
  if (!v.from || !v.to || (v.undo ? v.apply || v.db : !v.db)) {
    console.error(USAGE);
    return 1;
  }
  if (v.undo) {
    const { restored, skipped } = undoMoves(v.from, v.to);
    console.log(`改回了 ${restored} 个${skipped ? `，${skipped} 个没动（新位置没有文件，或者旧位置又有了文件）` : ""}。`);
    return skipped ? 1 : 0;
  }
  const plan = await planMoves(v.db!, v.from, v.to, (done, total) => console.log(`  看了 ${done} / ${total} 条帖子`));
  console.log(`要改名 ${plan.moves.length} 个（${(plan.bytes / 1024 ** 3).toFixed(1)} GB），已经整理好 ${plan.done} 个，留在原处 ${plan.left.length} 个。`);
  for (const [reason, items] of groupBy(plan.left, (l) => l.reason)) console.log(`  ${reason}：${items.length} 个`);
  if (v.report) fs.writeFileSync(v.report, plan.left.map((l) => `${l.reason}\t${l.from}\n`).join(""), { mode: 0o600 });
  if (!v.apply) {
    console.log("只是报告，没有动文件。");
    return 0;
  }
  applyMoves(plan.moves, v.from, v.to);
  console.log(`改好了 ${plan.moves.length} 个。对照表在 ${path.join(v.to, MOVES_FILE)}，不要删。`);
  return 0;
}

if (import.meta.main) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      console.error(e instanceof Error ? e.message : e);
      process.exitCode = 1;
    },
  );
}
