import { describe, expect, it } from "vitest";
import { postText } from "./postText";

const base = { text: "", links: [], replyTo: null, quotedId: null, media: [] };
const photo = { id: 1, local: false, kind: "photo" as const, url: "https://pbs.twimg.com/media/a.jpg", altText: null, width: 1, height: 1 };
const replyTo = { postId: "1", userId: "2", username: null };
const link = (shortUrl: string, url: string) => ({ shortUrl, url, display: url });

describe("postText", () => {
  it("moves the mentions a reply starts with out of the text, only for replies", () => {
    expect(postText({ ...base, replyTo, text: "@one @two hi @three" })).toEqual({ replyingTo: ["@one", "@two"], body: "hi @three" });
    expect(postText({ ...base, replyTo, text: "@one" })).toEqual({ replyingTo: ["@one"], body: "" });
    expect(postText({ ...base, text: "@one hi" })).toEqual({ replyingTo: [], body: "@one hi" });
  });

  it("drops the link to its own media, but not a link X did not explain on a post without media", () => {
    expect(postText({ ...base, media: [photo], text: "look https://t.co/aaa" }).body).toBe("look");
    expect(postText({ ...base, media: [photo], text: "https://t.co/aaa" }).body).toBe("");
    expect(postText({ ...base, text: "look https://t.co/aaa" }).body).toBe("look https://t.co/aaa");
  });

  it("drops the link to the quoted post, keeping other links", () => {
    const links = [link("https://t.co/news", "https://example.com/n"), link("https://t.co/quote", "https://twitter.com/x/status/123?s=20")];
    expect(postText({ ...base, links, quotedId: "123", text: "read https://t.co/news https://t.co/quote" }).body).toBe("read https://t.co/news");
    expect(postText({ ...base, links, quotedId: "12", text: "read https://t.co/news https://t.co/quote" }).body).toBe("read https://t.co/news https://t.co/quote");
    // 引用的短链后面还跟着自己图片的短链。
    expect(postText({ ...base, links, quotedId: "123", media: [photo], text: "hm https://t.co/quote https://t.co/pic" }).body).toBe("hm");
  });
});
