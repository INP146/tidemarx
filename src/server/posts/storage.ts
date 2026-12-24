import type { SiteStorage } from "../../shared/api";
import type { DB } from "../db";

// 下载好的图片和视频占了多少，被哪些账号、哪些文件占的（统计页「储存空间」）。大小取下载时记下的 bytes，不去逐个看文件。

/** 估算增长用最近多少天。 */
export const GROWTH_DAYS = 28;
const LARGEST = 10;

type PostsStorage = Pick<SiteStorage, "accounts" | "largest" | "recentBytes"> & Record<"photo" | "video" | "gif", { files: number; bytes: number }>;

export function postsStorage(db: DB, now: string): PostsStorage {
  const kinds = db.prepare("SELECT kind, COUNT(*) AS files, SUM(bytes) AS bytes FROM post_media WHERE status = 'done' GROUP BY kind").all() as {
    kind: "photo" | "video" | "gif";
    files: number;
    bytes: number;
  }[];
  const kind = (name: string) => {
    const k = kinds.find((r) => r.kind === name);
    return { files: k?.files ?? 0, bytes: k?.bytes ?? 0 };
  };

  // 每条有文件的帖子一行。一个账号带来的帖子：时间线上的（含转发的原帖），和它们引用的（引用里还有引用也算），同 media.ts 的 scope。
  // UNION 去重：转发自己的、转发了又引用的，同一个账号只算一次。30 万条约 0.4 秒（同步读，这期间别的请求要等），所以只从引用了别人的帖子开始递归。
  const accounts = db
    .prepare(
      `WITH RECURSIVE quoted(account_id, post_id) AS (
         SELECT t.account_id, p.quoted_id FROM posts p CROSS JOIN post_timeline t USING (post_id) WHERE p.quoted_id IS NOT NULL
         UNION SELECT q.account_id, p.quoted_id FROM quoted q JOIN posts p USING (post_id) WHERE p.quoted_id IS NOT NULL
       ), sized AS MATERIALIZED (
         SELECT post_id, COUNT(*) AS files, SUM(bytes) AS bytes FROM post_media WHERE status = 'done' GROUP BY post_id
       ), brought AS (
         SELECT t.account_id, s.post_id, s.files, s.bytes FROM sized s CROSS JOIN post_timeline t USING (post_id)
         UNION SELECT q.account_id, s.post_id, s.files, s.bytes FROM quoted q JOIN sized s USING (post_id)
       )
       SELECT account_id AS id, SUM(files) AS files, SUM(bytes) AS bytes FROM brought GROUP BY account_id ORDER BY bytes DESC, account_id`,
    )
    .all() as SiteStorage["accounts"];

  const largest = db
    .prepare(
      `SELECT m.media_id AS id, m.post_id AS postId, p.author_id AS authorId, m.kind, m.bytes, p.posted_at AS postedAt
       FROM post_media m JOIN posts p USING (post_id) WHERE m.status = 'done' ORDER BY m.bytes DESC, m.media_id LIMIT ?`,
    )
    .all(LARGEST) as SiteStorage["largest"];

  // 按发布（转发）的时间算，不按存下的时间：第一次同步、全量扫描、导入会一下子存下很多旧帖子，那不是平常的速度。
  const since = new Date(Date.parse(now) - GROWTH_DAYS * 86_400_000).toISOString();
  const recentBytes = db
    .prepare(
      `WITH RECURSIVE recent(post_id) AS (
         SELECT post_id FROM post_timeline WHERE at >= ?
         UNION SELECT p.quoted_id FROM recent JOIN posts p USING (post_id) WHERE p.quoted_id IS NOT NULL
       )
       SELECT COALESCE(SUM(m.bytes), 0) FROM recent JOIN post_media m USING (post_id) WHERE m.status = 'done'`,
    )
    .pluck()
    .get(since) as number;

  return { photo: kind("photo"), video: kind("video"), gif: kind("gif"), accounts, largest, recentBytes };
}
