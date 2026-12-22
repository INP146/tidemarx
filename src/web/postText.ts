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
