import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveAccount } from "../accounts";
import { type DB, openDatabase } from "../db";
import { observePerson } from "../profiles";
import type { TimelinePage, WorkerPost } from "../worker/worker";
import { parseCursor } from "./read";
import { parsePostQuery, searchPosts } from "./search";
import { savePage } from "./store";

const A = "1800000000000000001";
const B = "1800000000000000002";
const id = (n: number) => String(1900000000000000000n + BigInt(n));
const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
  saveAccount(db, A, at(0));
});
afterEach(() => db.close());

const post = (n: number, text: string, extra: Partial<WorkerPost> = {}): WorkerPost => ({
  id: id(n), authorId: A, replyToId: null, replyToUserId: null, quotedId: null, text, links: [], postedAt: at(n), media: [], direct: true, payload: "{}", ...extra,
});
function save(own: WorkerPost[], reposts: [number, WorkerPost][] = [], others: WorkerPost[] = []) {
  const page: TimelinePage = {
    items: [
      ...own.map((p) => ({ id: p.id, kind: "post" as const, postId: p.id, at: p.postedAt, pinned: false })),
      ...reposts.map(([n, p]) => ({ id: id(n), kind: "repost" as const, postId: p.id, at: at(n), pinned: false })),
    ],
    posts: [...own, ...reposts.map(([, p]) => p), ...others], profiles: [], missing: [],
  };
  savePage(db, A, page, { originals: true, replies: true, reposts: true, media: true }, at(999));
}
const find = (q: string) => searchPosts(db, q, undefined, 50).items.map((i) => Number(BigInt(i.id) - 1900000000000000000n));

describe("parsePostQuery", () => {
  it("splits on spaces, keeps quoted words together, and takes authors out", () => {
    expect(parsePostQuery(' High  TIDE "at dawn" from:@Some_One “第二 句” ')).toEqual({ words: ["high", "tide", "at dawn", "第二 句"], from: ["Some_One"] });
    expect(parsePostQuery('it"s from: "" x')).toEqual({ words: ['it"s', "from:", "x"], from: [] });
    expect(parsePostQuery("   ")).toEqual({ words: [], from: [] });
  });

  it("recognizes the address or the full ID of a post, but not any number", () => {
    for (const q of [`https://x.com/someone/status/${id(1)}?s=20`, `twitter.com/i/web/status/${id(1)}`, id(1)]) expect(parsePostQuery(q).postId).toBe(id(1));
    expect(parsePostQuery("2026")).toEqual({ words: ["2026"], from: [] });
  });
});

it("finds posts that have every word, ignoring case and full-width forms, newest first", () => {
  save([post(1, "High tide at DAWN"), post(2, "潮水ＡＢＣ涨了 dawn"), post(3, "low tide"), post(4, "ÉTÉ 100% _done_")]);
  expect(find("dawn")).toEqual([2, 1]);
  expect(find("tide dawn")).toEqual([1]);
  expect(find("潮水abc")).toEqual([2]);
  expect(find("涨了")).toEqual([2]);
  expect(find("été")).toEqual([4]);
  // 不是通配符。
  expect(find("0%")).toEqual([4]);
  expect(find("t_de")).toEqual([]);
  expect(find("")).toEqual([]);
});

it("searches the addresses behind short links and picture descriptions, not the short links themselves", () => {
  const photo = { xMediaId: null, kind: "photo" as const, url: "https://pbs.twimg.com/media/a.jpg", altText: "A Lighthouse", width: 1, height: 1 };
  const quote = { shortUrl: "https://t.co/qqq", url: `https://x.com/other/status/${id(9)}`, display: "x.com/other/status/1…" };
  save([
    post(1, "read https://t.co/abc", { links: [{ shortUrl: "https://t.co/abc", url: "https://example.com/harbor/long", display: "example.com/harbor…" }] }),
    post(2, "look https://t.co/zzz", { media: [photo] }),
    post(3, "this https://t.co/qqq", { quotedId: id(9), links: [quote] }),
  ]);
  expect(find("harbor/long")).toEqual([1]);
  expect(find("lighthouse")).toEqual([2]);
  for (const q of ["t.co", "zzz", "shorturl", "display", "other/status"]) expect(find(q)).toEqual([]);
});

it("narrows to an author by any handle they were seen with, and lists a reposted post once under its writer", () => {
  const theirs = post(5, "tide from someone else", { authorId: B });
  save([post(1, "my tide")], [[6, theirs], [7, theirs]]);
  observePerson(db, { id: B, username: "old_name", displayName: "" }, at(1));
  observePerson(db, { id: B, username: "new_name", displayName: "" }, at(2));
  expect(find("tide")).toEqual([5, 1]);
  expect(find("tide from:NEW_NAME")).toEqual([5]);
  expect(find("from:old_name")).toEqual([5]);
  expect(find("tide from:nobody")).toEqual([]);
  expect(find(`https://x.com/whoever/status/${id(5)}`)).toEqual([5]);
  expect(find(id(77))).toEqual([]);
});

it("pages without repeating or skipping when a new match arrives, and says how many there are", () => {
  save([1, 2, 3, 4, 5].map((n) => post(n, "tide")));
  const first = searchPosts(db, "tide", undefined, 2);
  expect(first).toMatchObject({ total: 5, items: [{ id: id(5) }, { id: id(4) }] });
  save([post(6, "tide")]);
  const second = searchPosts(db, "tide", parseCursor(first.next!), 2);
  expect(second.items.map((i) => i.id)).toEqual([id(3), id(2)]);
  expect(searchPosts(db, "tide", parseCursor(second.next!), 2)).toMatchObject({ items: [{ id: id(1) }], next: null });
});
