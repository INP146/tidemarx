import { describe, expect, it } from "vitest";
import { addLoginBodySchema, autoCollectBodySchema, CookieParseError, normalizeHandle, normalizeProxy, parseXCookies, proxySchema } from "./collector";

const AUTH = "0123456789abcdef0123456789abcdef01234567";
const CT0 = "fedcba9876543210fedcba9876543210";
const expected = { authToken: AUTH, ct0: CT0 };

describe("parseXCookies", () => {
  it("reads a Cookie header, with or without the prefix", () => {
    expect(parseXCookies(`guest_id=v1%3A1; auth_token=${AUTH}; ct0=${CT0}; lang=en`)).toEqual(expected);
    expect(parseXCookies(`Cookie: ct0=${CT0}; auth_token="${AUTH}"`)).toEqual(expected);
  });

  it("reads a Cookie-Editor JSON export", () => {
    const json = JSON.stringify([
      { domain: ".x.com", name: "auth_token", value: AUTH, httpOnly: true },
      { domain: ".x.com", name: "ct0", value: CT0 },
      { domain: ".x.com", name: "twid", value: "u%3D1" },
    ]);
    expect(parseXCookies(json)).toEqual(expected);
  });

  it("reads a plain JSON object", () => {
    expect(parseXCookies(JSON.stringify({ auth_token: AUTH, ct0: CT0 }))).toEqual(expected);
  });

  it("reads a Netscape cookies.txt", () => {
    const txt = [
      "# Netscape HTTP Cookie File",
      `#HttpOnly_.x.com\tTRUE\t/\tTRUE\t1800000000\tauth_token\t${AUTH}`,
      `.x.com\tTRUE\t/\tTRUE\t1800000000\tct0\t${CT0}`,
    ].join("\n");
    expect(parseXCookies(txt)).toEqual(expected);
  });

  it("says which cookie is missing", () => {
    expect(() => parseXCookies(`auth_token=${AUTH}`)).toThrow("没有找到 ct0");
    expect(() => parseXCookies("lang=en")).toThrow("没有找到 auth_token 和 ct0");
    expect(() => parseXCookies("  ")).toThrow(CookieParseError);
  });

  it("rejects malformed values and broken JSON", () => {
    expect(() => parseXCookies(`auth_token=abc; ct0=${CT0}`)).toThrow("auth_token 应是 40 位十六进制");
    expect(() => parseXCookies(`[{"name": "auth_token",`)).toThrow("格式不对");
  });
});

describe("request bodies", () => {
  it("accepts a self login only with a valid account ID", () => {
    const cookies = expected;
    expect(addLoginBodySchema.safeParse({ kind: "self", accountId: "1234567890123456789", cookies }).success).toBe(true);
    expect(addLoginBodySchema.safeParse({ kind: "self", accountId: "@me", cookies }).success).toBe(false);
  });

  it("requires a well-formed handle for a lookup login", () => {
    const cookies = expected;
    expect(addLoginBodySchema.safeParse({ kind: "alt", username: "spare_01", cookies }).success).toBe(true);
    expect(addLoginBodySchema.safeParse({ kind: "alt", cookies }).success).toBe(false);
    expect(addLoginBodySchema.safeParse({ kind: "alt", username: "@spare", cookies }).success).toBe(false);
    expect(addLoginBodySchema.safeParse({ kind: "alt", username: "a".repeat(16), cookies }).success).toBe(false);
  });

  it("normalizes what people paste as a handle", () => {
    expect(normalizeHandle("  @Spare_01 ")).toBe("Spare_01");
    expect(normalizeHandle("https://x.com/spare?s=20")).toBe("spare");
    expect(normalizeHandle("twitter.com/spare/")).toBe("spare");
  });

  it("accepts http, https and socks5 proxies with a port", () => {
    for (const ok of ["socks5://127.0.0.1:1080", "socks5h://me:p%40ss@proxy.example.com:1080", "http://user@10.0.0.1:8080", "https://[::1]:3128"]) {
      expect(proxySchema.safeParse(ok).success, ok).toBe(true);
    }
    for (const bad of ["127.0.0.1:1080", "socks5://127.0.0.1", "socks4://127.0.0.1:1080", "http://me:p@ss@h:1", "http://h:1/path"]) {
      expect(proxySchema.safeParse(bad).success, bad).toBe(false);
    }
    expect(addLoginBodySchema.safeParse({ kind: "alt", username: "spare", cookies: expected }).success).toBe(true); // 代理可以不填
  });

  it("normalizes what people paste as a proxy", () => {
    expect(normalizeProxy("  SOCKS5://127.0.0.1:1080/ ")).toBe("socks5://127.0.0.1:1080");
  });

  it("accepts only the offered pools, intervals and jitters, and requires the alignment choice", () => {
    expect(autoCollectBodySchema.safeParse({ enabled: true, via: "self", intervalHours: 6, jitterPercent: 15, alignToDay: false }).success).toBe(true);
    expect(autoCollectBodySchema.safeParse({ enabled: true, via: "lookup", intervalHours: 6, jitterPercent: 15, alignToDay: false }).success).toBe(false);
    expect(autoCollectBodySchema.safeParse({ enabled: true, intervalHours: 6, jitterPercent: 15, alignToDay: false }).success).toBe(false);
    expect(autoCollectBodySchema.safeParse({ enabled: true, via: "alt", intervalHours: 6, jitterPercent: 15, alignToDay: false }).success).toBe(true);
    expect(autoCollectBodySchema.safeParse({ enabled: true, via: "alt", intervalHours: 6, jitterPercent: 0, alignToDay: false }).success).toBe(true);
    expect(autoCollectBodySchema.safeParse({ enabled: true, via: "alt", intervalHours: 5, jitterPercent: 15, alignToDay: false }).success).toBe(false);
    expect(autoCollectBodySchema.safeParse({ enabled: true, via: "alt", intervalHours: 6, jitterPercent: 20, alignToDay: false }).success).toBe(false);
    expect(autoCollectBodySchema.safeParse({ enabled: true, via: "alt", intervalHours: 6 }).success).toBe(false);
    expect(autoCollectBodySchema.safeParse({ enabled: true, via: "alt", intervalHours: 6, jitterPercent: 15, alignToDay: true }).success).toBe(true);
    expect(autoCollectBodySchema.safeParse({ enabled: true, via: "alt", intervalHours: 6, jitterPercent: 15 }).success).toBe(false);
  });
});
