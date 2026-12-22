import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { saveAccount } from "../src/server/accounts";
import { peekConfig } from "../src/server/commands/config";
import { queryStatus } from "../src/server/commands/control";
import { type DB, openDatabase } from "../src/server/db";
import { handleObserver } from "../src/server/handles";
import { homePaths, resolveHome } from "../src/server/paths";
import { postSaver } from "../src/server/posts/store";
import { observePerson, saveProfiles } from "../src/server/profiles";
import { type WorkerPost, type WorkerProfile, workerPostSchema, workerProfileSchema } from "../src/server/worker/worker";
import { downloadedMedia, fileSize, inside, type MediaFile, openArchive, placeMedia, withoutQuery } from "./archivexMedia";

// 把 ArchiveX 的账号、帖子、转发和没补上的记录导入 tidemarx。用法和规则见 docs/posts.md“从 ArchiveX 导入”。
// 只读 ArchiveX 的数据库副本和 JSON；不导入 cookie，自动同步都不打开。图片和视频不动，只记下它们在哪（整理由 archivexMedia.ts 做）。
// 全部写在一个事务里，最后核对数量。默认算完就回滚，只报告；--apply 才留下。可以重复执行。

const BATCH = 256;

// ---- ArchiveX 存的 JSON：twscrape 的 Tweet → 协议。规则和 collector 的 posts.py `to_post`、collect.py `to_profile` 一样 ----

interface RawLink {
  url?: string | null;
  text?: string | null;
  tcourl?: string | null;
}
interface RawUser {
  id_str?: string;
  username?: string;
  displayname?: string | null;
  profileImageUrl?: string | null;
  profileBannerUrl?: string | null;
  protected?: boolean | null;
  rawDescription?: string | null;
  descriptionLinks?: RawLink[] | null;
  location?: string | null;
  created?: string | null;
  followersCount?: number | null;
  friendsCount?: number | null;
  statusesCount?: number | null;
  blue?: boolean | null;
  blueType?: string | null;
  verified?: boolean | null;
}
interface RawSize {
  id_str?: string | null;
  altText?: string | null;
  width?: number | null;
  height?: number | null;
}
interface RawTweet {
  id_str?: string;
  user?: RawUser | null;
  date?: string;
  rawContent?: string | null;
  links?: RawLink[] | null;
  inReplyToTweetIdStr?: string | null;
  inReplyToUser?: { id_str?: string } | null;
  quotedTweetIdStr?: string | null;
  quotedTweet?: RawTweet | null;
  media?: {
    photos?: (RawSize & { url: string })[] | null;
    videos?: (RawSize & { variants?: { url: string; contentType?: string; bitrate?: unknown }[] | null })[] | null;
    animated?: (RawSize & { videoUrl: string })[] | null;
  } | null;
}

/** JSON 里的 ID 有超过 2^53 的数字，普通的 JSON.parse 会改掉末几位。这样的数字原样留着，再写成 JSON 时不变。 */
export function parseExact(text: string): unknown {
  const { rawJSON } = JSON as unknown as { rawJSON: (source: string) => unknown };
  const revive = (_key: string, value: unknown, context?: { source?: string }) =>
    typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value) ? rawJSON(context!.source!) : value;
  return JSON.parse(text, revive as (key: string, value: unknown) => unknown);
}

/** X 给的普通帖子正文里 & < > 是转义过的，长文的不是。 */
const plainText = (text: string) =>
  /[<>]|&(?!(?:amp|lt|gt);)/.test(text) ? text : text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

function links(text: string, raw: RawLink[] | null | undefined) {
  const out = new Map<string, { shortUrl: string; url: string; display: string }>();
  for (const l of raw ?? []) {
    if (l.tcourl && l.url && text.includes(l.tcourl) && !out.has(l.tcourl)) out.set(l.tcourl, { shortUrl: l.tcourl, url: l.url, display: l.text || l.url });
  }
  return [...out.values()];
}

function toMedia(m: RawTweet["media"]): WorkerPost["media"] {
  const item = (kind: "photo" | "video" | "gif", url: string, r: RawSize) => ({ xMediaId: r.id_str ?? null, kind, url, altText: r.altText ?? null, width: r.width ?? null, height: r.height ?? null });
  const rate = (v: { bitrate?: unknown }) => (typeof v.bitrate === "number" ? v.bitrate : 0);
  return [
    ...(m?.photos ?? []).map((p) => item("photo", p.url, p)),
    ...(m?.videos ?? []).map((v) => {
      const usable = (v.variants ?? []).filter((x) => x.url && x.contentType === "video/mp4");
      if (usable.length === 0) throw new Error("视频没有能用的版本"); // 跳过它会让后面的序号对不上
      return item("video", usable.reduce((a, b) => (rate(b) > rate(a) ? b : a)).url, v);
    }),
    ...(m?.animated ?? []).map((g) => item("gif", g.videoUrl, g)),
  ];
}

export function toPost(t: RawTweet, direct: boolean): WorkerPost {
  const text = plainText(t.rawContent ?? "");
  return workerPostSchema.parse({
    id: t.id_str,
    authorId: t.user?.id_str,
    replyToId: t.inReplyToTweetIdStr || null,
    replyToUserId: t.inReplyToUser?.id_str || null,
    quotedId: t.quotedTweet?.id_str || t.quotedTweetIdStr || null,
    text,
    links: links(text, t.links),
    postedAt: new Date(t.date!).toISOString(),
    media: toMedia(t.media),
    direct,
    payload: JSON.stringify({ ...t, retweetedTweet: null, quotedTweet: null }),
  });
}

/** 没有 handle 的是 twscrape 的占位，不当资料。 */
export function toProfile(u: RawUser | null | undefined): WorkerProfile | null {
  if (!u?.username) return null;
  const description = u.rawDescription ?? "";
  const kind = (u.blueType ?? "").toLowerCase();
  const joined = u.created ? new Date(u.created) : null;
  return workerProfileSchema.parse({
    id: u.id_str,
    username: u.username,
    displayName: u.displayname ?? "",
    avatarUrl: u.profileImageUrl || null,
    protected: Boolean(u.protected),
    description,
    descriptionLinks: links(description, u.descriptionLinks),
    verified: kind === "business" || kind === "government" ? kind : u.blue || u.verified ? "blue" : null,
    bannerUrl: u.profileBannerUrl || null,
    location: u.location ?? "",
    joinedAt: joined && joined.getUTCFullYear() > 1970 ? joined.toISOString() : null,
    followersCount: Math.max(u.followersCount ?? 0, 0),
    followingCount: Math.max(u.friendsCount ?? 0, 0),
    postsCount: Math.max(u.statusesCount ?? 0, 0),
  });
}

// ---- 导入 ----

export interface ImportReport {
  accounts: { source: number; added: number };
  /** source：有内容的帖子；placeholders：只有 ID 的占位行，不导入；embedded：只在别的帖子里出现过、这次一起存下的。 */
  posts: { source: number; added: number; updated: number; embedded: number; placeholders: number };
  timeline: { source: number; added: number };
  gaps: { source: number; added: number };
  /** ready：已经在新位置；waiting：还在 ArchiveX 的目录里，等 archivexMedia.ts 整理；download：没有文件，以后重新下载。 */
  media: { ready: number; waiting: number; download: number };
  /** 读不了的帖子，和原因。自己的帖子记进待补，以后重新去查。 */
  unreadable: { id: string; reason: string }[];
  /** 核对出来的问题；不为空就是没导全。 */
  problems: string[];
}

interface PostRow {
  id: string;
  author: string;
  raw: string;
  /** 引用的哪条。ArchiveX 有时从别处知道，JSON 里没有。 */
  quoted: string | null;
  direct: 0 | 1;
  first_seen_at: string;
  seen_at: string;
}

const iso = (t: string) => new Date(t).toISOString();
const newerId = (a: string, b: string) => (BigInt(a) > BigInt(b) ? a : b);

export interface ImportOptions {
  /** ArchiveX 数据库的副本。 */
  archive: string;
  /** ArchiveX 的 data/archive。 */
  from: string;
  /** tidemarx 的媒体目录。 */
  mediaDir: string;
  apply: boolean;
  now?: () => string;
  onProgress?: (done: number, total: number) => void;
}

export async function importArchive(db: DB, options: ImportOptions): Promise<ImportReport> {
  const source = openArchive(options.archive);
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      const report = await run(db, source, options);
      db.exec(options.apply && report.problems.length === 0 ? "COMMIT" : "ROLLBACK");
      return report;
    } catch (e) {
      if (db.inTransaction) db.exec("ROLLBACK");
      throw e;
    }
  } finally {
    source.close();
  }
}

async function run(db: DB, source: ReturnType<typeof openArchive>, { from, mediaDir, now = () => new Date().toISOString(), onProgress }: ImportOptions): Promise<ImportReport> {
  const at = now();
  const count = (sql: string) => db.prepare(sql).pluck().get() as number;
  const before = { accounts: count("SELECT COUNT(*) FROM accounts"), timeline: count("SELECT COUNT(*) FROM post_timeline"), gaps: count("SELECT COUNT(*) FROM post_gaps") };
  const unreadable: ImportReport["unreadable"] = [];
  const problems: string[] = [];

  // 归档类型这几列是后来加的，没改版本号；没有就是全部开启。
  const columns = (table: string) => new Set((source.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name));
  const accountColumns = columns("observed_accounts");
  const wanted = (name: string) => (accountColumns.has(name) ? `a.${name}` : "1");
  const accounts = source
    .prepare(
      `SELECT a.x_user_id AS id, u.current_username AS username, COALESCE(u.display_name, '') AS displayName, a.created_at, u.updated_at,
              ${wanted("archive_originals")} AS originals, ${wanted("archive_replies")} AS replies, ${wanted("archive_reposts")} AS reposts,
              (SELECT MAX(finished_at) FROM sync_runs r WHERE r.observed_account_x_user_id = a.x_user_id AND r.status = 'success') AS synced_at
       FROM observed_accounts a JOIN x_users u USING (x_user_id)`,
    )
    .all() as { id: string; username: string; displayName: string; created_at: string; updated_at: string; originals: number; replies: number; reposts: number; synced_at: string | null }[];

  // 每个人什么时候被看到用哪个 handle，最后按时间记。
  const seenAs = new Map<string, { username: string; at: string }[]>();
  const sighting = (id: string, username: string, when: string) => {
    const list = seenAs.get(id);
    if (list) list.push({ username, at: when });
    else seenAs.set(id, [{ username, at: when }]);
  };
  const latest = new Map<string, { profile: WorkerProfile; at: string }>();

  for (const a of accounts) {
    saveAccount(db, a.id, iso(a.created_at));
    observePerson(db, a, iso(a.updated_at));
  }
  for (const h of source.prepare("SELECT x_user_id AS id, username, observed_from, last_observed_at FROM observed_account_username_history").iterate() as Iterable<{ id: string; username: string; observed_from: string; last_observed_at: string }>) {
    sighting(h.id, h.username, iso(h.observed_from));
    sighting(h.id, h.username, iso(h.last_observed_at));
  }

  // ---- 帖子 ----
  const rows = source
    .prepare(
      `SELECT tweet_id AS id, author_x_user_id AS author, raw_json_path AS raw, CASE post_type WHEN 'quote' THEN reference_tweet_id END AS quoted, capture_source = 'timeline' AND availability = 'available' AS direct, first_seen_at, updated_at AS seen_at
       FROM posts WHERE raw_json_path IS NOT NULL ORDER BY tweet_id`,
    )
    .all() as PostRow[];
  const files = downloadedMedia(source);
  const known = db.prepare("SELECT direct, seen_at FROM posts WHERE post_id = ?");
  const savePost = postSaver(db);
  const firstSeen = db.prepare("UPDATE posts SET first_seen_at = @at WHERE post_id = @id AND first_seen_at > @at");
  const embedded = new Set<string>();
  const posts = { source: rows.length, added: 0, updated: 0, embedded: 0, placeholders: source.prepare("SELECT COUNT(*) FROM posts WHERE raw_json_path IS NULL").pluck().get() as number };

  /** 存一条和它引用的。直接拿到的胜过嵌在别处的，一样时留更新的：tidemarx 自己同步到的更新版本不会被盖掉。 */
  const save = (t: RawTweet, direct: boolean, first: string, when: string, depth = 0) => {
    let p: WorkerPost;
    try {
      p = toPost(t, direct);
    } catch (e) {
      if (depth > 0) return; // 引用里的那份不完整：外层照存，引用只留 ID
      throw e;
    }
    const old = known.get(p.id) as { direct: 0 | 1; seen_at: string } | undefined;
    const own = Number(direct);
    if (!old || own > old.direct || (own === old.direct && when > old.seen_at)) {
      savePost(p, true, when);
      if (depth > 0 && !old) embedded.add(p.id);
      else if (depth === 0) {
        if (!old || embedded.delete(p.id)) posts.added++;
        else posts.updated++;
      }
    } else if (depth === 0 && embedded.delete(p.id)) posts.added++;
    firstSeen.run({ id: p.id, at: first });
    const profile = toProfile(t.user);
    if (profile) {
      sighting(profile.id, profile.username, when);
      const last = latest.get(profile.id);
      if (!last || when > last.at) latest.set(profile.id, { profile, at: when });
    }
    if (t.quotedTweet && depth < 5) save(t.quotedTweet, false, first, when, depth + 1);
  };

  const media = { ready: 0, waiting: 0, download: 0 };
  const mediaRow = db.prepare("SELECT kind, source_url, status FROM post_media WHERE post_id = ? AND position = ?");
  const mediaDone = db.prepare("UPDATE post_media SET status = 'done', file = @file, sha256 = @sha256, bytes = @bytes, next_at = NULL, error = NULL WHERE post_id = @id AND position = @position");
  const mediaAdd = db.prepare("INSERT INTO post_media (post_id, position, kind, source_url, status) VALUES (?, ?, ?, ?, 'pending')");
  const KIND: Record<string, "photo" | "video" | "gif"> = { image: "photo", video: "video", gif: "gif" };
  const saveFile = (f: MediaFile, position: number, file: string, bytes: number) => {
    const kind = KIND[f.media_type];
    if (!kind) return problems.push(`不认识的媒体类型 ${f.media_type}`);
    const row = mediaRow.get(f.post_id, position) as { kind: string; source_url: string; status: string } | undefined;
    if (!row) mediaAdd.run(f.post_id, position, kind, f.source_url);
    // 帖子以后改过图片时，同一个序号可能已经是别的。
    else if (row.kind !== kind || (kind === "photo" && withoutQuery(row.source_url) !== withoutQuery(f.source_url))) return problems.push(`帖子 ${f.post_id} 的第 ${position} 个图片或视频和 tidemarx 里的不是同一个`);
    if (row?.status !== "done") mediaDone.run({ id: f.post_id, position, file, sha256: f.sha256, bytes });
  };

  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = await Promise.all(
      rows.slice(i, i + BATCH).map(async (row) => {
        try {
          const tweet = parseExact(await fs.promises.readFile(inside(from, row.raw), "utf8")) as RawTweet;
          if (tweet.id_str !== row.id) throw new Error("内容是另一条帖子的");
          if (tweet.user?.id_str !== row.author) throw new Error("作者和数据库里的对不上");
          const { placed } = placeMedia(tweet.media, files.get(row.id) ?? []);
          const found = await Promise.all(
            [...placed].map(async ([f, p]) => {
              const ready = await fileSize(path.join(mediaDir, p.file));
              return { f, ...p, ready: Boolean(ready), bytes: ready || (await fileSize(inside(from, f.local_path))) };
            }),
          );
          return { row, tweet, found };
        } catch (e) {
          // 盘拔了之类的不是这一条的问题。
          if ((e as NodeJS.ErrnoException).code && (e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
          return { row, reason: e instanceof SyntaxError ? "JSON 是坏的" : e instanceof Error && !(e as NodeJS.ErrnoException).code ? e.message : "JSON 文件不在" };
        }
      }),
    );
    for (const r of batch) {
      if (!r.tweet) {
        unreadable.push({ id: r.row.id, reason: r.reason });
        continue;
      }
      try {
        toPost(r.tweet, true); // 先整条检查一遍，免得存了一半
      } catch (e) {
        unreadable.push({ id: r.row.id, reason: `JSON 缺东西（${e instanceof Error ? e.name : "未知错误"}）` });
        continue;
      }
      if (!r.tweet.quotedTweet && r.row.quoted) r.tweet.quotedTweetIdStr ??= r.row.quoted;
      save(r.tweet, r.row.direct === 1, iso(r.row.first_seen_at), iso(r.row.seen_at));
      for (const { f, position, file, ready, bytes } of r.found) {
        if (!bytes) continue; // 文件不在，留着重新下载
        saveFile(f, position, file, bytes);
        if (ready) media.ready++;
        else media.waiting++;
      }
    }
    if ((i / BATCH) % 40 === 39) onProgress?.(i + batch.length, rows.length);
  }
  posts.embedded = embedded.size;

  // ---- 资料和 handle ----
  for (const { profile, at: when } of latest.values()) saveProfiles(db, [profile], when);
  const observe = handleObserver(db);
  for (const [id, list] of seenAs) {
    list.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    // 连续看到同一个 handle 的，记头尾就够了。
    list.forEach((s, i) => {
      if (list[i - 1]?.username !== s.username || list[i + 1]?.username !== s.username) observe(id, s.username, s.at);
    });
  }

  // ---- 时间线 ----
  const items = source
    .prepare(
      `SELECT o.observed_account_x_user_id AS account, o.tweet_id AS id, 'post' AS kind, o.tweet_id AS post, p.author_x_user_id AS owner, p.posted_at AS at, o.first_observed_at AS seen
       FROM archive_post_observations o JOIN posts p USING (tweet_id)
       UNION ALL
       SELECT o.observed_account_x_user_id, o.repost_tweet_id, 'repost', r.origin_tweet_id, r.reposter_x_user_id, r.reposted_at, o.first_observed_at
       FROM archive_repost_observations o JOIN reposts r USING (repost_tweet_id)`,
    )
    .all() as { account: string; id: string; kind: "post" | "repost"; post: string; owner: string; at: string; seen: string }[];
  const stored = db.prepare("SELECT 1 FROM posts WHERE post_id = ?").pluck();
  const addItem = db.prepare(
    "INSERT INTO post_timeline (account_id, item_id, kind, post_id, at, first_seen_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET first_seen_at = MIN(first_seen_at, excluded.first_seen_at)",
  );
  const addGap = db.prepare("INSERT INTO post_gaps (account_id, post_id, reason, status, next_at, first_seen_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING");
  const syncedAt = new Map(accounts.map((a) => [a.id, a.synced_at]));
  const newest = new Map<string, string>();
  let expected = 0;
  for (const i of items) {
    if (i.owner !== i.account) {
      problems.push(`${i.id} 不是账号 ${i.account} 自己的，却在它的时间线上`);
      continue;
    }
    // 最后一次成功的同步以前看到的才算：之后没跑完的那几次，中间可能有漏。
    const synced = syncedAt.get(i.account);
    if (synced && i.seen <= synced) newest.set(i.account, newerId(i.id, newest.get(i.account) ?? "0"));
    const has = stored.get(i.post) !== undefined;
    if (!has) addGap.run(i.account, i.post, i.kind === "repost" ? "repost" : "parse", "pending", at, iso(i.seen));
    // 转发的原帖没有内容也照样是一条；自己的帖子等补到内容再进时间线。
    if (!has && i.kind === "post") continue;
    addItem.run(i.account, i.id, i.kind, i.post, iso(i.at), iso(i.seen));
    expected++;
  }

  // ---- 设置和进度：已经在 tidemarx 里设过的不动 ----
  const addSettings = db.prepare("INSERT INTO post_settings (account_id, originals, replies, reposts, media, caught_up_to) VALUES (?, ?, ?, ?, 1, ?) ON CONFLICT DO NOTHING");
  for (const a of accounts) addSettings.run(a.id, a.originals, a.replies, a.reposts, newest.get(a.id) ?? null);

  // ---- 还没补上的 ----
  const exhausted = columns("archive_post_fetches").has("retry_exhausted") ? "retry_exhausted" : "0";
  const fetches = source
    .prepare(`SELECT observed_account_x_user_id AS account, tweet_id AS id, status, ${exhausted} AS exhausted, first_seen_at FROM archive_post_fetches WHERE status <> 'completed'`)
    .all() as { account: string; id: string; status: "pending" | "unavailable" | "ignored"; exhausted: 0 | 1; first_seen_at: string }[];
  const onTimeline = db.prepare("SELECT 1 FROM post_timeline WHERE account_id = ? AND item_id = ?").pluck();
  for (const f of fetches) {
    if (onTimeline.get(f.account, f.id) !== undefined) continue;
    const status = f.status === "pending" && f.exhausted ? "gave_up" : f.status;
    addGap.run(f.account, f.id, "collapsed", status, status === "pending" ? at : null, iso(f.first_seen_at));
  }

  // ---- 核对 ----
  const failed = new Set(unreadable.map((u) => u.id));
  const lost = rows.filter((r) => !failed.has(r.id) && stored.get(r.id) === undefined).length;
  if (lost > 0) problems.push(`${lost} 条帖子没有存进去`);
  const present = items.filter((i) => onTimeline.get(i.account, i.id) !== undefined).length;
  if (present < expected) problems.push(`时间线应该有 ${expected} 条，只有 ${present} 条`);
  const broken = db.pragma("foreign_key_check") as unknown[];
  if (broken.length > 0) problems.push(`${broken.length} 处外键对不上`);
  media.download = count("SELECT COUNT(*) FROM post_media WHERE status = 'pending'");
  return {
    accounts: { source: accounts.length, added: count("SELECT COUNT(*) FROM accounts") - before.accounts },
    posts,
    timeline: { source: items.length, added: count("SELECT COUNT(*) FROM post_timeline") - before.timeline },
    gaps: { source: fetches.length, added: count("SELECT COUNT(*) FROM post_gaps") - before.gaps },
    media,
    unreadable,
    problems,
  };
}

// ---- 命令 ----

const USAGE = `用法（先停掉 ArchiveX，把它的数据库复制一份出来；tidemarx 也要停着）：
  npx tsx scripts/archivexPosts.ts --db <数据库的副本> --from <ArchiveX 的 data/archive> [--home <tidemarx 的家目录>] [--apply]

不加 --apply 只报告，什么都不留下。家目录默认是 TIDEMARX_HOME，再默认 ~/.tidemarx；图片和视频按它的 MEDIA_DIR 找。`;

async function main(): Promise<number> {
  const { values: v } = parseArgs({ options: { db: { type: "string" }, from: { type: "string" }, home: { type: "string" }, apply: { type: "boolean", default: false } } });
  if (!v.db || !v.from) {
    console.error(USAGE);
    return 1;
  }
  const paths = homePaths(v.home ? path.resolve(v.home) : resolveHome());
  if (!fs.existsSync(paths.db)) {
    console.error(`${paths.home} 里还没有数据库，先启动过一次 tidemarx 再导入。`);
    return 1;
  }
  if (await queryStatus(paths.serverSocket).catch(() => true)) {
    console.error(`${paths.home} 的服务正在运行（或者没法确认它停了），先停掉再导入。`);
    return 1;
  }
  const db = openDatabase(paths.db);
  try {
    if (v.apply) {
      const backup = path.join(paths.backups, `before-archivex-${new Date().toISOString().replace(/[-:]/g, "")}.sqlite`);
      fs.mkdirSync(paths.backups, { recursive: true, mode: 0o700 });
      db.prepare("VACUUM INTO ?").run(backup);
      fs.chmodSync(backup, 0o600);
      console.log(`导入前的数据库备份在 ${backup}`);
    }
    const mediaDir = peekConfig(paths.config).mediaDir ?? paths.media;
    const r = await importArchive(db, { archive: v.db, from: v.from, mediaDir, apply: v.apply, onProgress: (done, total) => console.log(`  ${done} / ${total} 条帖子`) });
    console.log(`账号：${r.accounts.source} 个，新加 ${r.accounts.added} 个`);
    console.log(`帖子：${r.posts.source} 条有内容，新存 ${r.posts.added} 条，更新 ${r.posts.updated} 条；另外存下只在别的帖子里引用过的 ${r.posts.embedded} 条；占位的 ${r.posts.placeholders} 条不导入`);
    console.log(`时间线：${r.timeline.source} 条，新加 ${r.timeline.added} 条`);
    console.log(`没补上的：${r.gaps.source} 条，新加 ${r.gaps.added} 条`);
    console.log(`图片和视频（目录 ${mediaDir}）：已经在新位置的 ${r.media.ready} 个，还没整理的 ${r.media.waiting} 个，服务启动后要下载的 ${r.media.download} 个`);
    for (const u of r.unreadable) console.log(`  读不了：${u.id}（${u.reason}）`);
    for (const p of r.problems.slice(0, 20)) console.error(`  对不上：${p}`);
    if (r.problems.length > 0) console.error(`有 ${r.problems.length} 处对不上，什么都没留下。`);
    else if (!v.apply) console.log("只是报告，什么都没留下。");
    else console.log(r.media.waiting > 0 ? "导入好了。还没整理的图片和视频，运行 archivexMedia.ts --apply 以后才看得到。" : "导入好了。");
    return r.problems.length > 0 ? 1 : 0;
  } finally {
    db.close();
  }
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
