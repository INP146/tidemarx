import { gunzipSync } from "node:zlib";
import type { BioLink, FeedFilter, FeedItem, FeedPage, PersonSummary, Post, PostMedia, PostStats, PostThread, SiteStats } from "../../shared/api";
import type { DB } from "../db";
import { currentHandle } from "../handles";

// 帖子的读取：首页和个人的时间线、单帖。只读库里的，不会因为打开页面去查 X。
//
// 翻页按 (时间, ID) 定位，不用 offset：看的时候有新帖入库，offset 会重复或漏掉。
// 每一路（一个账号的时间线、一个人写的、他转发的）都有按时间排的索引，各取最新的几条再合并。

export interface Position {
  at: string;
  id: string;
}

const encode = (p: Position) => `${p.at}_${p.id}`;
/** 地址里的游标；格式不对为空。 */
export function parseCursor(raw: string): Position | undefined {
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)_([1-9]\d{0,19})$/.exec(raw);
  return m ? { at: m[1]!, id: m[2]! } : undefined;
}

const IS_REPLY = "(p.reply_to_id IS NOT NULL OR p.reply_to_user_id IS NOT NULL)";
const HAS_MEDIA = "EXISTS (SELECT 1 FROM post_media m WHERE m.post_id = p.post_id)";
/** 各个标签要哪些。媒体不分是不是回复，不含转发的。 */
const WANTED: Record<FeedFilter, string> = { posts: `NOT ${IS_REPLY}`, replies: IS_REPLY, media: HAS_MEDIA };

export interface FeedRow extends Position {
  kind: "post" | "repost";
  accountId: string;
  postId: string;
}

const newestFirst = (a: Position, b: Position) => (a.at !== b.at ? (a.at < b.at ? 1 : -1) : a.id === b.id ? 0 : BigInt(a.id) < BigInt(b.id) ? 1 : -1);

/** 把几路合起来从新到旧排，取一页。每一路要多取一条，才知道后面还有没有。before：各路没有自己从那里开始取时给。 */
export function toPage(db: DB, rows: FeedRow[], limit: number, before?: Position): FeedPage {
  const sorted = (before ? rows.filter((r) => newestFirst(before, r) < 0) : rows).sort(newestFirst);
  const page = sorted.slice(0, limit);
  const read = postReader(db);
  const gap = db.prepare("SELECT status FROM post_gaps WHERE post_id = ? AND reason = 'repost' ORDER BY status = 'pending' DESC LIMIT 1").pluck();
  return {
    items: page.map((r): FeedItem => {
      const post = read(r.postId, true);
      return { id: r.id, kind: r.kind, by: r.accountId, at: r.at, postId: r.postId, post, missing: post ? null : gap.get(r.postId) === "pending" ? "pending" : "unavailable" };
    }),
    next: sorted.length > limit ? encode(page.at(-1)!) : null,
  };
}

/** 首页：全部被追踪账号（含停止追踪了的）的时间线。 */
export function homeFeed(db: DB, filter: FeedFilter, before: Position | undefined, limit: number): FeedPage {
  const accounts = db.prepare("SELECT account_id FROM accounts").pluck().all() as string[];
  const one = db.prepare(
    `SELECT t.item_id AS id, t.at, t.kind, t.account_id AS accountId, t.post_id AS postId
     FROM post_timeline t LEFT JOIN posts p ON t.kind = 'post' AND p.post_id = t.post_id
     WHERE t.account_id = @account AND (@at IS NULL OR (t.at, t.item_id) < (@at, @id)) AND ${WANTED[filter]}
     ORDER BY t.at DESC, t.item_id DESC LIMIT @limit`,
  );
  const at = { at: before?.at ?? null, id: before?.id ?? null, limit: limit + 1 };
  return toPage(db, accounts.flatMap((account) => one.all({ account, ...at }) as FeedRow[]), limit);
}

/**
 * 一个人的帖子：存下的他写的，加上他转发的（只有被追踪的账号才知道转发了什么）。
 * 他写的不分从哪来：自己的时间线，或者只是被别人引用、转发时带出来的。
 */
export function personFeed(db: DB, userId: string, filter: FeedFilter, before: Position | undefined, limit: number): FeedPage {
  const params = { user: userId, at: before?.at ?? null, id: before?.id ?? null, limit: limit + 1 };
  const rows = db
    .prepare(
      `SELECT p.post_id AS id, p.posted_at AS at, 'post' AS kind, p.author_id AS accountId, p.post_id AS postId FROM posts p
       WHERE p.author_id = @user AND (@at IS NULL OR (p.posted_at, p.post_id) < (@at, @id)) AND ${WANTED[filter]}
       ORDER BY p.posted_at DESC, p.post_id DESC LIMIT @limit`,
    )
    .all(params) as FeedRow[];
  if (filter === "posts") {
    rows.push(
      ...(db
        .prepare(
          `SELECT item_id AS id, at, kind, account_id AS accountId, post_id AS postId FROM post_timeline
           WHERE account_id = @user AND kind = 'repost' AND (@at IS NULL OR (at, item_id) < (@at, @id)) ORDER BY at DESC, item_id DESC LIMIT @limit`,
        )
        .all(params) as FeedRow[]),
    );
  }
  return toPage(db, rows, limit);
}

/** 往上最多找这么多条上文。 */
const MAX_ABOVE = 50;
const MAX_REPLIES = 200;

/** 一条帖子，它回复的一串（存下了的，从最早的开始），和存下的对它的回复（从旧到新）。没存这条的内容为空。 */
export function postThread(db: DB, postId: string): PostThread | undefined {
  const read = postReader(db);
  const post = read(postId, true);
  if (!post) return undefined;
  const above: Post[] = [];
  const seen = new Set([postId]);
  for (let id = post.replyTo?.postId; id && !seen.has(id) && above.length < MAX_ABOVE; ) {
    seen.add(id);
    const parent = read(id, true);
    if (!parent) break;
    above.unshift(parent);
    id = parent.replyTo?.postId;
  }
  const replies = db.prepare("SELECT post_id FROM posts WHERE reply_to_id = ? ORDER BY posted_at, post_id LIMIT ?").pluck().all(postId, MAX_REPLIES) as string[];
  return { post, above, replies: replies.map((id) => read(id, true)!) };
}

interface PostRow {
  post_id: string;
  author_id: string;
  reply_to_id: string | null;
  reply_to_user_id: string | null;
  replyToUsername: string | null;
  quoted_id: string | null;
  text: string;
  links: string | null;
  posted_at: string;
  seen_at: string;
  body: Buffer | null;
}

/** 按 ID 读一条帖子；没存内容为空。quoted：带上它引用的那条（只带一层）。 */
function postReader(db: DB) {
  const select = db.prepare(
    `SELECT p.*, ${currentHandle("p.reply_to_user_id")} AS replyToUsername, y.body FROM posts p LEFT JOIN post_payloads y USING (post_id) WHERE p.post_id = ?`,
  );
  const media = db.prepare("SELECT media_id AS id, kind, source_url AS url, status = 'done' AS local, alt_text AS altText, width, height FROM post_media WHERE post_id = ? ORDER BY position");
  const read = (postId: string, quoted: boolean): Post | null => {
    const r = select.get(postId) as PostRow | undefined;
    if (!r) return null;
    return {
      id: r.post_id,
      authorId: r.author_id,
      text: r.text,
      links: r.links ? (JSON.parse(r.links) as BioLink[]) : [],
      postedAt: r.posted_at,
      seenAt: r.seen_at,
      replyTo: r.reply_to_id || r.reply_to_user_id ? { postId: r.reply_to_id, userId: r.reply_to_user_id, username: r.replyToUsername } : null,
      quotedId: r.quoted_id,
      quoted: quoted && r.quoted_id ? read(r.quoted_id, false) : null,
      media: (media.all(postId) as (Omit<PostMedia, "local"> & { local: 0 | 1 })[]).map((m) => ({ ...m, local: m.local === 1 })),
      stats: readStats(r.body),
    };
  };
  return read;
}

/** 互动数，从完整数据里读。里面的 ID 超过 2^53，JSON.parse 会读错，所以只取这几个数字。 */
function readStats(body: Buffer | null): PostStats {
  const raw = body ? (JSON.parse(gunzipSync(body).toString()) as Record<string, unknown>) : {};
  const n = (key: string) => (typeof raw[key] === "number" ? raw[key] : null);
  return { replies: n("replyCount"), reposts: n("retweetCount"), quotes: n("quoteCount"), likes: n("likeCount"), views: n("viewCount") };
}

/** 存下了一个人的多少帖子（含他转发的）、回复和带图片或视频的。 */
export function countPersonPosts(db: DB, userId: string): PersonSummary["posts"] {
  return db
    .prepare(
      `SELECT COUNT(*) FILTER (WHERE NOT ${IS_REPLY}) + (SELECT COUNT(*) FROM post_timeline WHERE account_id = @user AND kind = 'repost') AS posts,
              COUNT(*) FILTER (WHERE ${IS_REPLY}) AS replies,
              COUNT(*) FILTER (WHERE ${HAS_MEDIA}) AS media
       FROM posts p WHERE p.author_id = @user`,
    )
    .get({ user: userId }) as PersonSummary["posts"];
}

/** 一个被追踪账号的时间线存了多少条，有没有开着同步。 */
export function postSummary(db: DB, accountId: string): { stored: number; enabled: boolean } {
  const stored = db.prepare("SELECT COUNT(*) FROM post_timeline WHERE account_id = ?").pluck().get(accountId) as number;
  return { stored, enabled: db.prepare("SELECT 1 FROM auto_collect WHERE account_id = ? AND kind = 'posts' AND phase = 'on'").get(accountId) !== undefined };
}

/** 全站的帖子数据有多少（统计页）。 */
export function postStats(db: DB): SiteStats["posts"] {
  return db
    .prepare(
      `SELECT (SELECT COUNT(DISTINCT account_id) FROM post_timeline) AS accounts,
              (SELECT COUNT(*) FROM post_timeline WHERE kind = 'post') AS own,
              (SELECT COUNT(*) FROM post_timeline WHERE kind = 'repost') AS reposts,
              (SELECT COUNT(*) FROM posts) AS stored,
              (SELECT COUNT(*) FROM post_media) AS media,
              (SELECT COUNT(*) FROM post_media WHERE status = 'done') AS mediaSaved,
              (SELECT COALESCE(SUM(bytes), 0) FROM post_media WHERE status = 'done') AS mediaBytes,
              (SELECT COUNT(*) FROM post_gaps WHERE status = 'pending') AS gaps`,
    )
    .get() as SiteStats["posts"];
}
