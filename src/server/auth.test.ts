import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApi } from "./app";
import { type Auth, createAuth, hashPassword, verifyPassword } from "./auth";
import { createCollector } from "./collector";
import { type DB, openDatabase } from "./db";
import { createProfiles } from "./profiles";
import { FakeWorker } from "./worker/testing/fakeWorker";

// 测试里用小参数，免得每次哈希都要几百毫秒；参数写在哈希里，验证时照样按哈希里的算。
const FAST = { N: 2 ** 10, r: 8, p: 1 };
const DAY = 24 * 60 * 60 * 1000;

let db: DB;
let auth: Auth;
let api: ReturnType<typeof createApi>;
let clock: number;
beforeEach(() => {
  db = openDatabase(":memory:");
  clock = Date.parse("2026-01-01T00:00:00Z");
  const worker = new FakeWorker();
  auth = createAuth(db, { secureCookie: "never", now: () => new Date(clock) });
  api = createApi(db, createCollector(db, worker), createProfiles(db, worker), auth);
});
afterEach(() => db.close());

const sameOrigin = { "sec-fetch-site": "same-origin", "content-type": "application/json" };
const login = (password: string) => api.request("/auth/login", { method: "POST", headers: sameOrigin, body: JSON.stringify({ password }) });
/** 从 Set-Cookie 里取出会话令牌，拼成请求用的 Cookie 头。 */
const sessionCookie = (res: Response) => {
  const m = new RegExp(`${auth.cookieName}=([^;]*)`).exec(res.headers.get("set-cookie") ?? "");
  return m ? `${auth.cookieName}=${m[1]}` : undefined;
};
const getWith = (path: string, cookie?: string) => api.request(path, cookie ? { headers: { cookie } } : {});

describe("password hashing", () => {
  it("verifies the right password and rejects others", async () => {
    const hash = await hashPassword("correct horse", FAST);
    expect(hash).toMatch(/^scrypt\$1024\$8\$1\$/);
    expect(await verifyPassword("correct horse", hash)).toBe(true);
    expect(await verifyPassword("correct horsf", hash)).toBe(false);
  });

  it("salts every hash", async () => {
    expect(await hashPassword("same", FAST)).not.toBe(await hashPassword("same", FAST));
  });
});

describe("login", () => {
  beforeEach(async () => auth.setPasswordHash(await hashPassword("hunter2hunter2", FAST)));

  it("rejects every API route without a session", async () => {
    for (const path of ["/health", "/accounts", "/collector", "/collector/runs"]) {
      const res = await getWith(path);
      expect(res.status, path).toBe(401);
      expect(await res.json()).toMatchObject({ error: "unauthorized" });
    }
    expect((await getWith("/accounts", `${auth.cookieName}=made-up`)).status).toBe(401);
  });

  it("logs in with the password and then reaches the API", async () => {
    expect(await (await getWith("/auth/session")).json()).toEqual({ authenticated: false, passwordSet: true });
    const res = await login("hunter2hunter2");
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Lax/);
    const cookie = sessionCookie(res)!;
    expect((await getWith("/accounts", cookie)).status).toBe(200);
    expect(await (await getWith("/auth/session", cookie)).json()).toEqual({ authenticated: true, passwordSet: true });
  });

  it("stores only a hash of the session token", async () => {
    const cookie = sessionCookie(await login("hunter2hunter2"))!;
    const token = cookie.split("=")[1]!;
    const stored = db.prepare("SELECT token_hash FROM auth_sessions").pluck().all() as string[];
    expect(stored).toHaveLength(1);
    expect(stored[0]).not.toContain(token);
  });

  it("rejects a wrong password", async () => {
    const res = await login("nope");
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: "wrong-password" });
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("makes the caller wait after repeated failures, even with the right password", async () => {
    for (let i = 0; i < 5; i++) expect((await login("nope")).status).toBe(401);
    const locked = await login("hunter2hunter2");
    expect(locked.status).toBe(429);
    expect(locked.headers.get("retry-after")).toBe("1");
    clock += 1000;
    expect((await login("hunter2hunter2")).status).toBe(200);
  });

  it("doubles the wait with every further failure", async () => {
    for (let i = 0; i < 5; i++) await login("nope");
    clock += 1000;
    await login("nope"); // 第 6 次：等 2 秒
    const res = await login("hunter2hunter2");
    expect(res.headers.get("retry-after")).toBe("2");
  });

  it("refuses to log in before a password is set", async () => {
    db.prepare("DELETE FROM auth_password").run();
    expect(await (await getWith("/auth/session")).json()).toEqual({ authenticated: false, passwordSet: false });
    const res = await login("anything");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "no-password" });
  });

  it("blocks cross-site login attempts", async () => {
    const res = await api.request("/auth/login", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site", "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example" },
      body: "password=hunter2hunter2",
    });
    expect(res.status).toBe(403);
  });

  it("logs out", async () => {
    const cookie = sessionCookie(await login("hunter2hunter2"))!;
    const res = await api.request("/auth/logout", { method: "POST", headers: { ...sameOrigin, cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/Max-Age=0/);
    expect((await getWith("/accounts", cookie)).status).toBe(401);
  });

  it("ends every session when the password changes", async () => {
    const cookie = sessionCookie(await login("hunter2hunter2"))!;
    auth.setPasswordHash(await hashPassword("another password", FAST));
    expect((await getWith("/accounts", cookie)).status).toBe(401);
  });
});

describe("session lifetime", () => {
  let cookie: string;
  beforeEach(async () => {
    auth.setPasswordHash(await hashPassword("hunter2hunter2", FAST));
    cookie = sessionCookie(await login("hunter2hunter2"))!;
  });

  it("expires after 30 days without use", async () => {
    clock += 30 * DAY;
    expect((await getWith("/accounts", cookie)).status).toBe(401);
    expect(db.prepare("SELECT COUNT(*) FROM auth_sessions").pluck().get()).toBe(0);
  });

  it("does not renew while plenty of time is left", async () => {
    clock += 10 * DAY;
    const res = await getWith("/accounts", cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("extends the session when it is used in its second half", async () => {
    clock += 20 * DAY;
    const res = await getWith("/accounts", cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/Max-Age=2592000/);
    clock += 25 * DAY; // 距登录 45 天，距上次使用 25 天
    expect((await getWith("/accounts", cookie)).status).toBe(200);
  });
});

describe("cookie in production", () => {
  async function loginVia(url: string, headers: Record<string, string> = {}) {
    const secure = createAuth(db, { secureCookie: "unless-loopback" });
    secure.setPasswordHash(await hashPassword("hunter2hunter2", FAST));
    const worker = new FakeWorker();
    const prodApi = createApi(db, createCollector(db, worker), createProfiles(db, worker), secure);
    const res = await prodApi.request(url, { method: "POST", headers: { ...sameOrigin, ...headers }, body: JSON.stringify({ password: "hunter2hunter2" }) });
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie")!;
    const m = /^([^=]+)=([^;]*)/.exec(setCookie)!;
    // 同一个地址带着这个 cookie 能用
    expect((await prodApi.request(url.replace("/auth/login", "/accounts"), { headers: { ...headers, cookie: `${m[1]}=${m[2]}` } })).status).toBe(200);
    return setCookie;
  }

  it("is Secure and host-only behind HTTPS", async () => {
    for (const [url, headers] of [
      ["https://tidemarx.example.com/auth/login", {}],
      // Tunnel、反向代理从本机连进来，但带着公网域名和 X-Forwarded-Proto
      ["http://tidemarx.example.com/auth/login", { "x-forwarded-proto": "https" }],
      ["http://localhost/auth/login", { "x-forwarded-proto": "https" }],
    ] as const) {
      const setCookie = await loginVia(url, headers);
      expect(setCookie).toMatch(/^__Host-tidemarx_session=/);
      expect(setCookie).toMatch(/Secure/);
      expect(setCookie).toMatch(/Path=\//);
      expect(setCookie).not.toMatch(/Domain=/);
    }
  });

  it("is a plain cookie when opened directly on this machine over http", async () => {
    for (const url of ["http://127.0.0.1:8787/auth/login", "http://localhost:8787/auth/login", "http://[::1]:8787/auth/login"]) {
      const setCookie = await loginVia(url);
      expect(setCookie).toMatch(/^tidemarx_session=/);
      expect(setCookie).not.toMatch(/Secure/);
    }
  });

  it("stays Secure for other hosts over plain http", async () => {
    const secure = createAuth(db, { secureCookie: "unless-loopback" });
    secure.setPasswordHash(await hashPassword("hunter2hunter2", FAST));
    const worker = new FakeWorker();
    const prodApi = createApi(db, createCollector(db, worker), createProfiles(db, worker), secure);
    const res = await prodApi.request("http://192.168.1.20:8787/auth/login", { method: "POST", headers: sameOrigin, body: JSON.stringify({ password: "hunter2hunter2" }) });
    expect(res.headers.get("set-cookie")).toMatch(/^__Host-tidemarx_session=.*Secure/);
  });
});
