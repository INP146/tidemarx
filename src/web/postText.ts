import type { Post } from "../shared/api";

const TRAILING_LINK = /\s*(https:\/\/t\.co\/[A-Za-z0-9]+)\s*$/;
const LEADING_MENTIONS = /^(?:@\w{1,15}(?:\s+|$))+/;

/**
 * 正文里该显示的部分，同 X：回复开头自动带上的 @对方拿出来，放进上面的“回复 @谁”一行；
 * 末尾指向自己的图片、视频或被引用帖子的短链去掉，它们显示在正文下面。
 * X 说得出哪些是自动带上的，但 twscrape 没给，所以开头连着的 @ 都拿出来：都写在“回复”那一行，不会丢。
 */
export function postText(post: Pick<Post, "text" | "links" | "replyTo" | "quotedId" | "media">): { replyingTo: string[]; body: string } {
  let body = post.text;
  const lead = post.replyTo ? (LEADING_MENTIONS.exec(body)?.[0] ?? "") : "";
  body = body.slice(lead.length);
  for (let m = TRAILING_LINK.exec(body); m; m = TRAILING_LINK.exec(body)) {
    const link = post.links.find((l) => l.shortUrl === m![1]);
    // X 给了原地址的是普通链接；媒体的短链不在里面。
    const hidden = link ? post.quotedId !== null && new RegExp(`/status/${post.quotedId}(?!\\d)`).test(link.url) : post.media.length > 0;
    if (!hidden) break;
    body = body.slice(0, m.index);
  }
  return { replyingTo: [...new Set(lead.match(/@\w+/g) ?? [])], body };
}

/** 正文超过这么多就折叠，同 X：280 个加权字符，约 140 个汉字。 */
const FOLD_WEIGHT = 280;
/** X 按 1 计的字符（twitter-text 的配置：拉丁等字母、常用标点），其余（中日韩等）按 2 计。 */
const LIGHT = /[\u0000-\u10ff\u2000-\u200d\u2010-\u201f\u2032-\u2037]/;
/** 一个 emoji 不管由几个码位组成（肤色、组合、旗帜）都按 2 计。 */
const EMOJI = /\p{Emoji_Presentation}|\ufe0f|\u20e3/u;
/** 不从中间切开的：网址、@提及、#话题、字母拼写的单词和数字。正好切在它们中间时退到开头。 */
const UNBROKEN = /https?:\/\/[\x21-\x7e]+|[@#]?[\w\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}'’-]+/gu;
/** 没有空格的超长一串照样切开，免得退掉太多。 */
const MAX_UNBROKEN = 40;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const weigh = (g: string) => (EMOJI.test(g) ? 2 : [...g].reduce((sum, c) => sum + (LIGHT.test(c) ? 1 : 2), 0));

/** 折叠后显示的开头；不用折叠时为 null。短链是 23 个字符，正好是 X 给网址算的权重，不用另外处理。 */
export function foldText(body: string): string | null {
  let weight = 0;
  for (const { segment, index } of graphemes.segment(body)) {
    weight += weigh(segment);
    if (weight <= FOLD_WEIGHT) continue;
    let end = index;
    for (const m of body.matchAll(UNBROKEN)) {
      if (m.index >= index) break;
      if (m.index > 0 && index < m.index + m[0].length && index - m.index <= MAX_UNBROKEN) end = m.index;
    }
    return body.slice(0, end).trimEnd();
  }
  return null;
}
