import type { BioLink, FeedPage } from "../../shared/api";
import type { DB } from "../db";
import { everUsedHandle } from "../handles";
import { type FeedRow, type Position, toPage } from "./read";

// 搜存下的帖子。设计见 docs/posts.md「搜索」。
// 在内存里逐条比对，不用 LIKE：它只认 ASCII 的大小写，也会搜中正文里的 t.co 短链。

const SHORT_URL = /https:\/\/t\.co\/[A-Za-z0-9]+/g;
/** 大小写、全角半角当作一样。 */
const fold = (s: string) => s.normalize("NFKC").toLowerCase();

interface Query {
  /** 都要有的词。 */
  words: string[];
  /** 都要满足的作者（`from:handle`）；一般只有一个。 */
  from: string[];
  /** 贴了一条帖子的地址，或者完整的 ID。 */
  postId?: string;
}

/** 空格分开的词都要有，引号里的当作一个词，`from:handle` 限定作者。 */
export function parsePostQuery(input: string): Query {
  const text = input.normalize("NFKC").trim();
  const postId = /^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/\w+(?:\/web)?\/status\/(\d{1,20})(?!\d)/i.exec(text)?.[1] ?? /^\d{15,20}$/.exec(text)?.[0];
  if (postId) return { words: [], from: [], postId };
  const query: Query = { words: [], from: [] };
  for (const [, quoted, plain] of text.matchAll(/["“]([^"“”]*)["”]|(\S+)/g)) {
    const from = plain && /^from:@?(\w{1,15})$/i.exec(plain)?.[1];
    const word = fold((quoted ?? plain)!.trim());
    if (from) query.from.push(from);
    else if (word) query.words.push(word);
  }
  return query;
}

/** 短链对应的地址，页面上看到的是它们。指向被引用帖子的不算，那个不显示。 */
const linkTexts = (links: string | null, quotedId: string | null) =>
  links ? (JSON.parse(links) as BioLink[]).filter((l) => quotedId === null || !l.url.includes(`/status/${quotedId}`)).flatMap((l) => [l.url, l.display]) : [];

/** 从新到旧。转发不算：原帖只列一次。 */
export function searchPosts(db: DB, input: string, before: Position | undefined, limit: number): FeedPage & { total: number } {
  const { words, from, postId } = parsePostQuery(input);
  if (words.length === 0 && from.length === 0 && !postId) return { total: 0, items: [], next: null };
  const params = { postId: postId ?? null, authors: null as string | null };
  if (from.length > 0) {
    // 曾用的 handle 也算；两个 from 指的不是同一个人时，没有结果。
    const people = from.map((handle) => new Set(everUsedHandle(db, handle)));
    params.authors = JSON.stringify([...people[0]!].filter((id) => people.every((p) => p.has(id))));
  }
  const rows = db
    .prepare(
      `SELECT p.post_id AS id, p.posted_at AS at, p.author_id AS accountId, p.text, p.links, p.quoted_id,
              (SELECT group_concat(m.alt_text, char(10)) FROM post_media m WHERE m.post_id = p.post_id) AS alt
       FROM posts p WHERE (@postId IS NULL OR p.post_id = @postId) AND (@authors IS NULL OR p.author_id IN (SELECT value FROM json_each(@authors)))`,
    )
    .iterate(params) as IterableIterator<Position & { accountId: string; text: string; links: string | null; quoted_id: string | null; alt: string | null }>;
  const found: FeedRow[] = [];
  for (const r of rows) {
    if (words.length > 0) {
      const text = fold([r.text.replace(SHORT_URL, " "), ...linkTexts(r.links, r.quoted_id), r.alt ?? ""].join("\n"));
      if (!words.every((w) => text.includes(w))) continue;
    }
    found.push({ id: r.id, at: r.at, kind: "post", accountId: r.accountId, postId: r.id });
  }
  return { total: found.length, ...toPage(db, found, limit, before) };
}
