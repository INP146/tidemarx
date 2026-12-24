import { describe, expect, it } from "vitest";
import { foldText, postText } from "./postText";

const base = { text: "", links: [], replyTo: null, quotedId: null, media: [] };
const photo = { id: 1, status: "pending" as const, kind: "photo" as const, url: "https://pbs.twimg.com/media/a.jpg", altText: null, width: 1, height: 1 };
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

describe("foldText", () => {
  it("folds after 280 weighted characters: CJK and emoji count as 2, the rest as 1", () => {
    expect(foldText("潮".repeat(140))).toBeNull();
    expect(foldText("潮".repeat(141))).toBe("潮".repeat(140));
    expect(foldText("a ".repeat(140))).toBeNull();
    expect(foldText(`${"a ".repeat(140)}b`)).toBe("a ".repeat(140).trimEnd());
    expect(foldText(`${"潮".repeat(100)}${"\n".repeat(80)}`)).toBeNull();
    for (const emoji of ["🌊", "👍🏽", "👩‍👩‍👧‍👦", "🇯🇵", "❤️", "1️⃣"]) {
      expect(foldText(emoji.repeat(140))).toBeNull();
      expect(foldText(emoji.repeat(141))).toBe(emoji.repeat(140));
    }
  });

  it("does not cut a word, mention or link in half, unless it is one very long run", () => {
    const head = "潮".repeat(135);
    for (const whole of ["breakwater", "@north_pier", "#breakwater", "https://t.co/abcdefghij"]) expect(foldText(`${head} ${whole} 后面`)).toBe(head);
    expect(foldText(`${"潮".repeat(138)} abc more`)).toBe(`${"潮".repeat(138)} abc`);
    expect(foldText("a".repeat(400))).toBe("a".repeat(280));
  });
});
