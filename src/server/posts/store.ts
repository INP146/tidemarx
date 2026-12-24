import { gzipSync } from "node:zlib";
import type { CollectVia } from "../../shared/collector";
import type { DB } from "../db";
import { saveProfiles } from "../profiles";
import type { PostDetailsResult, TimelinePage, WorkerPost } from "../worker/worker";

// 帖子的入库：时间线的一页、补档查到的单帖。设计见 docs/posts.md「数据模型」。
// 不知道什么时候该拉、什么时候该停，那些在 collect.ts。

/** 存哪些、下不下载媒体（post_settings）。 */
export interface PostSettings {
  originals: boolean;
  replies: boolean;
  reposts: boolean;
  media: boolean;
}

export type GapReason = "collapsed" | "parse" | "repost";

const isReply = (p: WorkerPost) => p.replyToId !== null || p.replyToUserId !== null;
/** 设置里要不要存这条（不是转发的）。 */
const wants = (p: WorkerPost, s: PostSettings) => (isReply(p) ? s.replies : s.originals);
const iso = (t: string) => new Date(t).toISOString();

/** 存一条帖子的内容和媒体（没有事务，由调用方包）。从 ArchiveX 导入的脚本也用它（scripts/archivexPosts.ts）。 */
export function postSaver(db: DB) {
  const select = db.prepare("SELECT author_id, direct FROM posts WHERE post_id = ?");
  const upsert = db.prepare(
    `INSERT INTO posts (post_id, author_id, reply_to_id, reply_to_user_id, quoted_id, text, links, posted_at, direct, first_seen_at, seen_at)
     VALUES (@id, @authorId, @replyToId, @replyToUserId, @quotedId, @text, @links, @postedAt, @direct, @at, @at)
     ON CONFLICT (post_id) DO UPDATE SET reply_to_id = excluded.reply_to_id, reply_to_user_id = excluded.reply_to_user_id, quoted_id = excluded.quoted_id,
       text = excluded.text, links = excluded.links, posted_at = excluded.posted_at, direct = excluded.direct, seen_at = excluded.seen_at`,
  );
  const payload = db.prepare(
    "INSERT INTO post_payloads (post_id, format, body) VALUES (?, 'twscrape+gzip', ?) ON CONFLICT (post_id) DO UPDATE SET format = excluded.format, body = excluded.body",
  );
  // 已经有的媒体不动（可能下载好了）；只在以前没要、现在要时改成待下载。
  const media = db.prepare(
    `INSERT INTO post_media (post_id, position, x_media_id, kind, source_url, alt_text, width, height, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (post_id, position) DO UPDATE SET status = 'pending' WHERE status = 'skipped' AND excluded.status = 'pending'`,
  );
  return (p: WorkerPost, wantMedia: boolean, at: string) => {
    const known = select.get(p.id) as { author_id: string; direct: 0 | 1 } | undefined;
    // 帖子不会换作者：对不上说明响应或解析有问题，不能盖掉已有的。
    if (known && known.author_id !== p.authorId) throw new Error(`帖子 ${p.id} 的作者对不上：存下的是 ${known.author_id}，这次是 ${p.authorId}`);
    // 嵌在别的帖子里的版本可能缺字段，不盖掉直接拿到的。
    if (!known?.direct || p.direct) {
      upsert.run({
        id: p.id, authorId: p.authorId, replyToId: p.replyToId, replyToUserId: p.replyToUserId, quotedId: p.quotedId, text: p.text,
        links: p.links.length > 0 ? JSON.stringify(p.links) : null, postedAt: iso(p.postedAt), direct: p.direct ? 1 : 0, at,
      });
      payload.run(p.id, gzipSync(p.payload));
    }
    p.media.forEach((m, i) => media.run(p.id, i, m.xMediaId, m.kind, m.url, m.altText, m.width, m.height, wantMedia ? "pending" : "skipped"));
  };
}

const itemSaver = (db: DB) =>
  db.prepare("INSERT INTO post_timeline (account_id, item_id, kind, post_id, at, first_seen_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING");

/** 存时间线的一页：按设置只留要的，没拿到内容的记进 post_gaps。返回新存下几条（不算置顶：它每页都带着，“看到几条”里也不算）。整页在一个事务里。 */
export function savePage(db: DB, accountId: string, page: TimelinePage, settings: PostSettings, at: string): { added: number } {
  const posts = new Map(page.posts.map((p) => [p.id, p]));
  const wanted = page.items.filter((i) => {
    if (i.kind === "repost") return settings.reposts;
    const post = posts.get(i.postId);
    if (!post) throw new Error(`采集服务给了条目 ${i.id}，却没有它的内容`);
    return wants(post, settings);
  });
  // 要存的条目、它们的内容，和内容里引用的。
  const keep = new Map<string, WorkerPost>();
  const add = (id: string | null) => {
    const post = id === null ? undefined : posts.get(id);
    if (!post || keep.has(post.id)) return;
    keep.set(post.id, post);
    add(post.quotedId);
  };
  for (const i of wanted) add(i.postId);
  const authors = new Set([...keep.values()].map((p) => p.authorId)).add(accountId);

  return db.transaction(() => {
    const savePost = postSaver(db);
    const saveItem = itemSaver(db);
    const storedPost = db.prepare("SELECT author_id, posted_at FROM posts WHERE post_id = ?");
    const clearGap = db.prepare("DELETE FROM post_gaps WHERE post_id = ? AND (account_id = ? OR reason = 'repost')");
    const hasGap = db.prepare("SELECT 1 FROM post_gaps WHERE account_id = ? AND post_id = ?");
    // 折叠时记下过、后来又被转发的，改记成转发的原帖：不然查到以后会当成会话里别人的帖子丢掉；已经丢掉的重新去查。
    const addGap = db.prepare(
      `INSERT INTO post_gaps (account_id, post_id, reason, status, next_at, first_seen_at) VALUES (?, ?, ?, 'pending', ?, ?)
       ON CONFLICT (account_id, post_id) DO UPDATE SET reason = 'repost', status = CASE status WHEN 'ignored' THEN 'pending' ELSE status END,
         next_at = CASE status WHEN 'ignored' THEN excluded.next_at ELSE next_at END
       WHERE excluded.reason = 'repost' AND reason <> 'repost'`,
    );
    saveProfiles(db, page.profiles.filter((p) => authors.has(p.id)), at);
    const owed: WorkerPost[] = [];
    for (const p of keep.values()) {
      savePost(p, settings.media, at);
      if (p.authorId === accountId && hasGap.get(accountId, p.id)) {
        // 等着补的自己的帖子，被自己转发、引用时带出了内容：不用再查，但要进时间线。这一类关着就留着，重新打开再补。
        if (wants(p, settings)) owed.push(p);
        else {
          clearGap.run(p.id, null);
          continue;
        }
      }
      clearGap.run(p.id, accountId);
    }
    let added = 0;
    for (const i of wanted) {
      const { changes } = saveItem.run(accountId, i.id, i.kind, i.postId, iso(i.at), at);
      if (!i.pinned) added += changes;
    }
    for (const p of owed) added += saveItem.run(accountId, p.id, "post", p.id, iso(p.postedAt), at).changes;
    for (const m of page.missing) {
      // 折叠的会话里都是回复，转发的原帖只有存转发时才要；解析不出来的不知道是哪种，都查。
      if (m.reason === "collapsed" && !settings.replies) continue;
      if (m.reason === "repost" && !settings.reposts) continue;
      const known = storedPost.get(m.id) as { author_id: string; posted_at: string } | undefined;
      if (!known) addGap.run(accountId, m.id, m.reason, at, at);
      // 别处已经带出过它的内容，不用再查；是账号自己的就补进时间线。
      else if (known.author_id === accountId && m.reason !== "repost") added += saveItem.run(accountId, m.id, "post", m.id, known.posted_at, at).changes;
    }
    return { added };
  })();
}

// ---- 补档 ----

/** 失败几次以后隔多久再查；用完就不再自动查（gave_up）。 */
export const GAP_RETRY_HOURS = [1, 6, 24, 72] as const;

// 到点该查的。发现以后才关掉的类型先不查，留着，重新打开再说；解析不出来的不知道是哪种，都查。
const WANTED = `post_gaps g JOIN post_settings s USING (account_id)
  WHERE g.status = 'pending' AND (g.reason = 'parse' OR (g.reason = 'collapsed' AND s.replies = 1) OR (g.reason = 'repost' AND s.reposts = 1))`;
const DUE = `${WANTED} AND g.next_at <= ?`;

/** 开着同步的账号里，哪个有到点该查的；几个都有时先做等得最久的。 */
export const accountWithDueGaps = (db: DB, at: string) =>
  db
    .prepare(
      `SELECT account_id AS accountId, s.via, MIN(g.next_at) AS due FROM ${DUE} AND s.group_id IS NOT NULL GROUP BY account_id ORDER BY due LIMIT 1`,
    )
    .get(at) as { accountId: string; via: CollectVia } | undefined;

/** 开着同步的账号里一共还有多少要查的，其中多少到点了。 */
export const waitingGaps = (db: DB, at: string) =>
  db.prepare(`SELECT COUNT(*) AS pending, COUNT(*) FILTER (WHERE g.next_at <= ?) AS due FROM ${WANTED} AND s.group_id IS NOT NULL`).get(at) as { pending: number; due: number };

/** 一个账号到点该查的，先发现的先查。 */
export const dueGaps = (db: DB, accountId: string, at: string, limit: number): string[] =>
  db.prepare(`SELECT g.post_id FROM ${DUE} AND account_id = ? ORDER BY g.next_at, g.post_id LIMIT ?`).pluck().all(at, accountId, limit) as string[];

/** 记下一批补档的结果。每条各记各的，一条出错不影响别的。 */
export function saveDetails(db: DB, accountId: string, requested: readonly string[], r: PostDetailsResult, settings: PostSettings, at: string): void {
  const asked = new Set(requested);
  const posts = new Map(r.posts.map((p) => [p.id, p]));
  db.transaction(() => {
    const savePost = postSaver(db);
    const saveItem = itemSaver(db);
    const reasonOf = db.prepare("SELECT reason FROM post_gaps WHERE account_id = ? AND post_id = ?").pluck();
    const drop = db.prepare("DELETE FROM post_gaps WHERE account_id = ? AND post_id = ?");
    const mark = db.prepare("UPDATE post_gaps SET status = ?, next_at = NULL, last_error = NULL WHERE account_id = ? AND post_id = ?");
    const authors = new Set<string>();
    const store = (p: WorkerPost | undefined, seen: Set<string>) => {
      if (!p || seen.has(p.id)) return;
      seen.add(p.id);
      savePost(p, settings.media, at);
      authors.add(p.authorId);
      if (p.quotedId) store(posts.get(p.quotedId), seen);
    };
    for (const id of asked) {
      const p = posts.get(id);
      if (!p) continue;
      const own = p.authorId === accountId;
      if (!own && reasonOf.get(accountId, id) !== "repost") {
        mark.run("ignored", accountId, id);
        continue;
      }
      store(p, new Set());
      // 自己转发的自己的帖子也是时间线上的一条，只是这一类可能没开。
      if (own && (reasonOf.get(accountId, id) !== "repost" || wants(p, settings))) saveItem.run(accountId, id, "post", id, iso(p.postedAt), at);
      drop.run(accountId, id);
    }
    for (const id of r.unavailable) if (asked.has(id)) mark.run("unavailable", accountId, id);
    for (const f of r.failed) if (asked.has(f.id)) failGap(db, accountId, f.id, f.message, at);
    if (r.deferred.length > 0) {
      const later = db.prepare("UPDATE post_gaps SET next_at = ? WHERE account_id = ? AND post_id = ?");
      for (const id of r.deferred) later.run(iso(r.retryAt ?? at), accountId, id);
    }
    saveProfiles(db, r.profiles.filter((p) => authors.has(p.id)), at);
  })();
}

function failGap(db: DB, accountId: string, postId: string, message: string, at: string): void {
  const attempts = (db.prepare("SELECT attempts FROM post_gaps WHERE account_id = ? AND post_id = ?").pluck().get(accountId, postId) as number | undefined) ?? 0;
  const hours = GAP_RETRY_HOURS[attempts];
  db.prepare("UPDATE post_gaps SET attempts = attempts + 1, status = ?, next_at = ?, last_error = ? WHERE account_id = ? AND post_id = ?").run(
    hours === undefined ? "gave_up" : "pending",
    hours === undefined ? null : new Date(Date.parse(at) + hours * 3600_000).toISOString(),
    message,
    accountId,
    postId,
  );
}

export const countGaps = (db: DB, accountId: string, since = ""): number =>
  db
    .prepare("SELECT COUNT(*) FROM post_gaps WHERE account_id = ? AND first_seen_at >= ? AND status IN ('pending', 'gave_up')")
    .pluck()
    .get(accountId, since) as number;

export const pendingGaps = (db: DB, accountId: string): number =>
  db.prepare("SELECT COUNT(*) FROM post_gaps WHERE account_id = ? AND status = 'pending'").pluck().get(accountId) as number;

export const hasPosts = (db: DB, accountId: string): boolean =>
  db.prepare("SELECT 1 FROM post_timeline WHERE account_id = ? LIMIT 1").get(accountId) !== undefined;
