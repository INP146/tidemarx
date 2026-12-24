import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { MediaActivity, MediaKind, MediaStorage } from "../../shared/api";
import type { DB } from "../db";

// 图片和视频的下载。设计见 docs/posts.md「媒体」。
// 要下载什么直接查 post_media（status = 'pending' 且到点），做完改状态，没有另外的队列，重启后接着来。
// 用 Node 自带的 fetch 直接拿文件，不带 cookie：这不是 X 的接口请求，不经过采集账号。

const CONCURRENCY = 2;
/** 服务器出错、文件不完整时，失败几次以后隔多久再试；用完就标成 failed，由用户手动再试。 */
export const MEDIA_RETRY_MINUTES = [1, 5, 30, 120, 720] as const;
/** 连不上时隔多久再试。不算失败次数：多半是网络断了，不是这个文件的问题。 */
const UNREACHABLE_MINUTES = 5;
/** 剩余空间低于这么多就先不下载，给数据库和系统留着。 */
export const MIN_FREE_BYTES = 1024 ** 3;
/** 多久收不到数据就当作断了。 */
const IDLE_MS = 60_000;
/** 速度按最近几秒收到的算。 */
const SPEED_SECONDS = 5;
const MAX_REDIRECTS = 3;
/** 明确拿不到的，重试没用。 */
const GONE = new Set([401, 403, 404, 410]);
/** 地址来自外部数据，不能让它指向别处（比如内网）；重定向后也要在这里面。 */
const HOSTS = new Set(["pbs.twimg.com", "video.twimg.com"]);
/** 认得的类型和存下的扩展名；提供文件时按扩展名写回类型。 */
const EXTENSION: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "video/mp4": "mp4" };
const CONTENT_TYPE = Object.fromEntries(Object.entries(EXTENSION).map(([type, ext]) => [`.${ext}`, type]));

interface MediaRow {
  media_id: number;
  post_id: string;
  position: number;
  kind: MediaKind;
  source_url: string;
  attempts: number;
}

/** 正在下载的一个。进度只给人看，不入库。 */
interface Download {
  media: MediaRow;
  abort: AbortController;
  bytes: number;
  total: number | null;
}

/** 这个文件的问题。permanent：再试也没用。 */
class MediaError extends Error {
  constructor(
    message: string,
    readonly permanent = false,
  ) {
    super(message);
  }
}
/** 和单个文件无关、这一轮都不用再试的：连不上、磁盘不够或写不进去。 */
class Paused extends Error {
  constructor(
    message: string,
    readonly unreachable = false,
  ) {
    super(message);
  }
}

export interface MediaOptions {
  /** 目录是用户指定的（config.env 的 MEDIA_DIR）：不在时不新建，只等着。多半是外接盘没插，建了会写到系统盘上。 */
  mustExist?: boolean;
  fetch?: typeof fetch;
  now?: () => string;
  freeBytes?: () => number;
}

export function createMedia(db: DB, dir: string, options: MediaOptions = {}) {
  const get = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date().toISOString());
  const freeBytes =
    options.freeBytes ??
    (() => {
      const s = fs.statfsSync(dir);
      return s.bavail * s.bsize;
    });
  const later = (minutes: number) => new Date(Date.parse(now()) + minutes * 60_000).toISOString();
  /** 没下载完的都在这里，下载好了才改名到正式的位置。 */
  const tmp = path.join(dir, ".tmp");
  const active = new Map<number, Download>();
  /** 现在这一轮的合计；没在下载为空。 */
  let batch: MediaActivity["batch"] = null;
  /** 最近几秒，每秒收到多少。 */
  const received = new Map<number, number>();
  const second = () => Math.floor(performance.now() / 1000);
  /** 收到了一块数据。 */
  function receive(d: Download, bytes: number): void {
    d.bytes += bytes;
    if (batch) batch.bytes += bytes;
    const s = second();
    received.set(s, (received.get(s) ?? 0) + bytes);
    for (const old of received.keys()) if (old < s - SPEED_SECONDS) received.delete(old);
  }
  /** 只算已经过完的那几秒，正在过的这一秒还不全。 */
  function speed(): number {
    const s = second();
    let bytes = 0;
    for (const [at, n] of received) if (at < s && at >= s - SPEED_SECONDS) bytes += n;
    return Math.round(bytes / SPEED_SECONDS);
  }
  let round: Promise<void> | null = null;
  let paused: string | null = null;
  let stopped = false;

  /** 指定的目录现在不在：下载停着，已经下载的也看不了。 */
  const missing = () => (options.mustExist && !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? `找不到存图片和视频的目录 ${dir}（外接盘没插？）` : null);

  const nextDue = db.prepare(
    `SELECT media_id, post_id, position, kind, source_url, attempts FROM post_media
     WHERE status = 'pending' AND (next_at IS NULL OR next_at <= ?) AND media_id > ? ORDER BY media_id LIMIT 1`,
  );

  async function request(address: string, signal: AbortSignal): Promise<Response> {
    let url = new URL(address);
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      if (url.protocol !== "https:" || !HOSTS.has(url.host) || url.username) throw new MediaError(`不是 X 的媒体服务器：${url.host}`, true);
      let res: Response;
      try {
        res = await get(url, { redirect: "manual", signal });
      } catch (e) {
        throw new Paused(`连不上 ${url.host}（${reason(e)}）`, true);
      }
      const to = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!to) return res;
      await res.body?.cancel();
      url = new URL(to, url);
    }
    throw new MediaError("重定向太多次");
  }

  async function download(d: Download): Promise<{ file: string; sha256: string; bytes: number }> {
    const { media: m, abort } = d;
    const idle = setTimeout(() => abort.abort(new Error("太久没有收到数据")), IDLE_MS);
    const part = path.join(tmp, String(m.media_id));
    try {
      const url = new URL(m.source_url);
      // 不加的话多半是缩小版（见 docs/posts.md「实测结果」）。
      if (m.kind === "photo") url.searchParams.set("name", "orig");
      const res = await request(url.href, abort.signal);
      const refuse = async (e: Error) => {
        await res.body?.cancel();
        throw e;
      };
      if (!res.ok || !res.body) return await refuse(new MediaError(`服务器返回 ${res.status}`, GONE.has(res.status)));
      const type = res.headers.get("content-type")?.split(";")[0]!.trim().toLowerCase() ?? "";
      const ext = EXTENSION[type];
      if (!ext) return await refuse(new MediaError(`不认识的文件类型：${type || "没有写"}`));
      // 压缩过的长度和内容对不上，不能拿来核对。
      const length = res.headers.has("content-encoding") ? null : res.headers.get("content-length");
      const expected = length === null ? null : Number(length);
      d.total = expected;
      if (freeBytes() - (expected ?? 0) < MIN_FREE_BYTES) return await refuse(new Paused("磁盘剩余空间不够，先不下载图片和视频"));

      const hash = createHash("sha256");
      const count = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          idle.refresh();
          hash.update(chunk);
          receive(d, chunk.length);
          done(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), count, fs.createWriteStream(part, { flush: true }), { signal: abort.signal });
      const { bytes } = d;
      if (bytes === 0 || (expected !== null && bytes !== expected)) throw new MediaError(`文件不完整：收到 ${bytes} 字节，应该有 ${expected ?? "更多"}`);
      const file = path.join(m.post_id, `${m.position}.${ext}`);
      fs.mkdirSync(path.join(dir, m.post_id), { recursive: true });
      fs.renameSync(part, path.join(dir, file));
      return { file, sha256: hash.digest("hex"), bytes };
    } finally {
      clearTimeout(idle);
      fs.rmSync(part, { force: true });
    }
  }

  /** 下载一个并记下结果。返回这一轮要不要继续。 */
  async function handle(m: MediaRow): Promise<boolean> {
    const d: Download = { media: m, abort: new AbortController(), bytes: 0, total: null };
    active.set(m.media_id, d);
    try {
      const { file, sha256, bytes } = await download(d);
      if (stopped) return false;
      db.prepare("UPDATE post_media SET status = 'done', file = ?, sha256 = ?, bytes = ?, next_at = NULL, error = NULL WHERE media_id = ?").run(file, sha256, bytes, m.media_id);
      paused = null;
      if (batch) batch.done++;
      return true;
    } catch (e) {
      // 退出时打断的：什么都不记，下次启动重新下载。
      if (stopped) return false;
      if (e instanceof Paused || isLocal(e)) {
        paused = e instanceof Paused ? e.message : `存不下来：${reason(e)}`;
        if (e instanceof Paused && e.unreachable) db.prepare("UPDATE post_media SET next_at = ?, error = ? WHERE media_id = ?").run(later(UNREACHABLE_MINUTES), e.message, m.media_id);
        return false;
      }
      const minutes = e instanceof MediaError && e.permanent ? undefined : MEDIA_RETRY_MINUTES[m.attempts];
      db.prepare("UPDATE post_media SET status = ?, attempts = attempts + 1, next_at = ?, error = ? WHERE media_id = ? AND status = 'pending'").run(
        minutes === undefined ? "failed" : "pending",
        minutes === undefined ? null : later(minutes),
        e instanceof MediaError ? e.message : `下载中断：${reason(e)}`,
        m.media_id,
      );
      if (batch) batch.failed++;
      return true;
    } finally {
      active.delete(m.media_id);
    }
  }

  /** 把到点的都下载一遍，同时几个。已经在做时不重复开始。 */
  function run(): void {
    if (round || stopped || missing()) return;
    let after = 0;
    let stop = false;
    const lane = async () => {
      while (!stop && !stopped) {
        const m = nextDue.get(now(), after) as MediaRow | undefined;
        if (!m) return;
        after = m.media_id;
        if (!(await handle(m))) stop = true;
      }
    };
    batch = { startedAt: now(), done: 0, failed: 0, bytes: 0 };
    round = (async () => {
      try {
        fs.mkdirSync(tmp, { recursive: true });
        await Promise.all(Array.from({ length: CONCURRENCY }, lane));
      } catch (e) {
        paused = `下载出错：${reason(e)}`;
        console.error("下载图片和视频失败", e);
      } finally {
        round = null;
        batch = null;
      }
    })();
  }

  function storage(): MediaStorage {
    const r = db
      .prepare(
        `SELECT COUNT(*) FILTER (WHERE status = 'done') AS done, COALESCE(SUM(bytes) FILTER (WHERE status = 'done'), 0) AS bytes,
                COUNT(*) FILTER (WHERE status = 'pending') AS pending, COUNT(*) FILTER (WHERE status = 'failed') AS failed,
                COUNT(*) FILTER (WHERE status = 'skipped') AS skipped FROM post_media`,
      )
      .get() as Omit<MediaStorage, "freeBytes" | "paused">;
    let free: number | null = null;
    try {
      free = freeBytes();
    } catch {
      // 目录还没建：还没下载过。
    }
    return { ...r, freeBytes: free, paused: missing() ?? (r.pending > 0 ? paused : null) };
  }

  function activity(): MediaActivity {
    const pending = { photo: 0, video: 0, gif: 0 };
    let failed = 0;
    const counts = db.prepare("SELECT status, kind, COUNT(*) AS n FROM post_media WHERE status IN ('pending', 'failed') GROUP BY status, kind").all() as { status: string; kind: MediaKind; n: number }[];
    for (const c of counts) {
      if (c.status === "pending") pending[c.kind] = c.n;
      else failed += c.n;
    }
    const total = pending.photo + pending.video + pending.gif;
    const waiting = total > 0 ? (db.prepare("SELECT COUNT(*) AS n, MIN(next_at) AS at FROM post_media WHERE status = 'pending' AND next_at > ?").get(now()) as { n: number; at: string | null }) : { n: 0, at: null };
    const authorOf = db.prepare("SELECT author_id FROM posts WHERE post_id = ?").pluck();
    return {
      active: [...active.values()].map((d) => ({
        id: d.media.media_id,
        postId: d.media.post_id,
        authorId: authorOf.get(d.media.post_id) as string,
        kind: d.media.kind,
        bytes: d.bytes,
        total: d.total,
      })),
      batch: active.size > 0 ? batch : null,
      bytesPerSecond: speed(),
      pending,
      retrying: waiting.n,
      retryAt: waiting.at,
      failed,
      paused: missing() ?? (total > 0 ? paused : null),
    };
  }

  return {
    /** 服务启动时：上次没下载完的不要了，重新下载。 */
    recover(): void {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch (e) {
        // 目录在外接盘上、系统没让访问时，网页的其余部分照常用。
        console.error(`清理没下载完的图片和视频失败：${reason(e)}`);
      }
    },
    tick: run,
    storage,
    /** 现在下载到哪了（任务页）。 */
    activity,
    /** 失败的全部再试一次。 */
    retryFailed(): MediaStorage {
      db.prepare("UPDATE post_media SET status = 'pending', attempts = 0, next_at = NULL WHERE status = 'failed'").run();
      run();
      return storage();
    },
    /** 下载好的一个文件；没有为空。只按库里的记录找，地址里没有路径。 */
    file(mediaId: number): { path: string; contentType: string } | undefined {
      const file = db.prepare("SELECT file FROM post_media WHERE media_id = ? AND status = 'done'").pluck().get(mediaId) as string | undefined;
      const contentType = file && CONTENT_TYPE[path.extname(file)];
      return contentType ? { path: path.join(dir, file), contentType } : undefined;
    },
    /** 等这一轮做完（测试用）。 */
    settled: async () => {
      while (round) await round;
    },
    /** 退出：打断正在下载的，等它们收尾，之后不再写库。 */
    async stop() {
      stopped = true;
      for (const d of active.values()) d.abort.abort();
      await round;
    },
  };
}

export type Media = ReturnType<typeof createMedia>;

/** 写临时文件、改名这些本机的错（磁盘满、没有权限）。网络的错包在 TypeError 里。 */
const isLocal = (e: unknown) => e instanceof Error && !(e instanceof TypeError) && typeof (e as NodeJS.ErrnoException).syscall === "string";

/** 一句话的原因。不带地址：错误信息会存进库、显示在页面上。 */
function reason(e: unknown): string {
  const cause = e instanceof Error && e.cause instanceof Error ? e.cause : e;
  if (!(cause instanceof Error)) return "未知错误";
  return (cause as NodeJS.ErrnoException).code ?? cause.message;
}

/** 某些账号的时间线带来的帖子，和它们引用的（引用里还有引用也算）。 */
const scope = (name: string, accounts: string) => `${name}(post_id) AS (
  SELECT t.post_id FROM post_timeline t JOIN post_settings s USING (account_id) WHERE ${accounts}
  UNION SELECT p.quoted_id FROM ${name} JOIN posts p USING (post_id) WHERE p.quoted_id IS NOT NULL)`;

/**
 * 开关“图片和视频”以后，已经存下的帖子跟着变：打开，以前没要的开始下载；关掉，还没下载的不再下载，
 * 除非别的开着的账号也带来了它。下载好的都不动。
 */
export function setMediaWanted(db: DB, accountId: string, wanted: boolean): void {
  if (wanted) {
    db.prepare(
      `WITH RECURSIVE ${scope("mine", "account_id = ?")} UPDATE post_media SET status = 'pending', attempts = 0, next_at = NULL WHERE status = 'skipped' AND post_id IN mine`,
    ).run(accountId);
  } else {
    db.prepare(
      `WITH RECURSIVE ${scope("mine", "account_id = @id")}, ${scope("others", "account_id <> @id AND s.media = 1")}
       UPDATE post_media SET status = 'skipped', next_at = NULL WHERE status = 'pending' AND post_id IN mine AND post_id NOT IN others`,
    ).run({ id: accountId });
  }
}
