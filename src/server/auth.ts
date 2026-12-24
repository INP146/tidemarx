import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { type ApiError, type AuthStatus, loginBodySchema, UNAUTHORIZED } from "../shared/api";
import type { DB } from "./db";

// 网页登录（设计见 docs/architecture.md「登录」）。只有一个用户、一个密码：
// - 密码用 scrypt（Node 自带）存哈希，只能在服务器上用 `tidemarx password` 设置，网页上不能设，
//   免得部署到公网后被别人抢先设上。
// - 会话照常见的做法（OWASP Session Management、Lucia 的会话指南）：随机令牌放在 HttpOnly cookie 里，
//   库里只存令牌的 SHA-256；30 天没用就过期，用着就往后延；改密码时全部作废。
// - 登录失败几次后要等一会儿才能再试，按全局计数（只有一个用户，也不信任代理转发的来源 IP）。

/** scrypt 参数。默认值是 OWASP Password Storage Cheat Sheet 给的下限（N=2^17, r=8, p=1）。 */
export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}
const DEFAULT_SCRYPT: ScryptParams = { N: 2 ** 17, r: 8, p: 1 };
const KEY_LEN = 32;

const SESSION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/** 剩余有效期少于这个值时往后延（不必每个请求都写库）。 */
const RENEW_WHEN_LEFT_MS = (SESSION_DAYS / 2) * DAY_MS;

/** 连续失败这么多次以后开始要求等待，之后每多错一次等待时间翻倍，最多 15 分钟。 */
const FREE_FAILURES = 5;
const MAX_LOCK_MS = 15 * 60 * 1000;

export const MIN_PASSWORD_LENGTH = 8;

function scryptAsync(password: string, salt: Buffer, p: ScryptParams): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    // maxmem 默认 32MB，N=2^17 要 128MB。
    scrypt(password.normalize("NFKC"), salt, KEY_LEN, { ...p, maxmem: 256 * p.N * p.r }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

/** 生成密码哈希：`scrypt$N$r$p$<salt>$<hash>`，参数写进哈希里，以后调高参数时旧哈希照样能验证。 */
export async function hashPassword(password: string, params = DEFAULT_SCRYPT): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, params);
  return ["scrypt", params.N, params.r, params.p, salt.toString("base64url"), key.toString("base64url")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, N, r, p, salt, key] = stored.split("$");
  if (algo !== "scrypt" || !salt || !key) throw new Error("库里的密码哈希格式不认识");
  const expected = Buffer.from(key, "base64url");
  const actual = await scryptAsync(password, Buffer.from(salt, "base64url"), { N: Number(N), r: Number(r), p: Number(p) });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export interface AuthOptions {
  /**
   * - "never"（开发、测试）：cookie 不带 Secure。
   * - "unless-loopback"（生产）：带 Secure 并用 __Host- 前缀；只有在本机直接用 http 打开（地址是 localhost、127.x
   *   或 [::1]，并且没有经过 HTTPS 代理）时不带。这样装完自动打开的本机页面在哪个浏览器里都能登录
   *   （浏览器是否在 http://localhost 上接受 Secure cookie 各不相同），经 Tunnel、反向代理来的请求照旧带 Secure。
   */
  secureCookie: "never" | "unless-loopback";
  now?: () => Date;
}

const PLAIN_COOKIE = "tidemarx_session";
const SECURE_COOKIE = "__Host-tidemarx_session";

/**
 * 请求是不是在本机直接用 http 打开的。Host 头由浏览器按地址栏填，Cloudflare Tunnel 和常见的反向代理会保留公网域名，
 * 并带上 X-Forwarded-Proto: https；伪造 Host 只能影响伪造者自己拿到的 cookie。
 */
export function isLoopbackHttp(c: Context): boolean {
  const url = new URL(c.req.url);
  if (url.protocol !== "http:") return false;
  const forwarded = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwarded && forwarded !== "http") return false;
  const host = url.hostname;
  return host === "localhost" || host.endsWith(".localhost") || /^127\.\d+\.\d+\.\d+$/.test(host) || host === "[::1]";
}

export type Auth = ReturnType<typeof createAuth>;

export function createAuth(db: DB, opts: AuthOptions) {
  const now = opts.now ?? (() => new Date());
  /** 这个请求用哪种 cookie。两种名字不同：__Host- 前缀要求 Secure。 */
  const secureFor = (c: Context) => opts.secureCookie === "unless-loopback" && !isLoopbackHttp(c);
  const cookieNameFor = (c: Context) => (secureFor(c) ? SECURE_COOKIE : PLAIN_COOKIE);

  const storedHash = () => db.prepare("SELECT hash FROM auth_password WHERE id = 1").pluck().get() as string | undefined;

  /** 设置（或重设）密码，同时作废所有会话。 */
  function setPasswordHash(hash: string) {
    db.transaction(() => {
      db.prepare(
        "INSERT INTO auth_password (id, hash, updated_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET hash = excluded.hash, updated_at = excluded.updated_at",
      ).run(hash, now().toISOString());
      db.prepare("DELETE FROM auth_sessions").run();
    })();
  }

  /** 新建一个会话，返回给浏览器的令牌。 */
  function createSession(): string {
    const token = randomBytes(32).toString("base64url");
    const t = now();
    db.prepare("DELETE FROM auth_sessions WHERE expires_at <= ?").run(t.toISOString()); // 顺手清掉过期的
    db.prepare("INSERT INTO auth_sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)").run(
      sha256(token),
      t.toISOString(),
      new Date(t.getTime() + SESSION_DAYS * DAY_MS).toISOString(),
    );
    return token;
  }

  /** 校验令牌。有效时返回是否刚刚延长了有效期（要重新下发 cookie）；无效返回 null。 */
  function validateSession(token: string): { renewed: boolean } | null {
    const hash = sha256(token);
    const row = db.prepare("SELECT expires_at FROM auth_sessions WHERE token_hash = ?").get(hash) as { expires_at: string } | undefined;
    if (!row) return null;
    const t = now().getTime();
    const expires = Date.parse(row.expires_at);
    if (expires <= t) {
      db.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").run(hash);
      return null;
    }
    if (expires - t >= RENEW_WHEN_LEFT_MS) return { renewed: false };
    db.prepare("UPDATE auth_sessions SET expires_at = ? WHERE token_hash = ?").run(new Date(t + SESSION_DAYS * DAY_MS).toISOString(), hash);
    return { renewed: true };
  }

  const writeCookie = (c: Context, token: string) =>
    setCookie(c, cookieNameFor(c), token, {
      httpOnly: true,
      secure: secureFor(c),
      sameSite: "Lax",
      path: "/",
      maxAge: SESSION_DAYS * DAY_MS / 1000,
    });

  const currentToken = (c: Context) => getCookie(c, cookieNameFor(c));

  const fail = (c: Context, status: 401 | 409 | 429, error: string, message: string) => c.json({ error, message } satisfies ApiError, status);

  /** 除登录接口以外的 /api 都要先过这一层。 */
  const requireSession: MiddlewareHandler = async (c, next) => {
    const token = currentToken(c);
    const session = token ? validateSession(token) : null;
    if (!session) return fail(c, 401, UNAUTHORIZED, "没有登录，或者登录已过期。");
    if (session.renewed) writeCookie(c, token!);
    await next();
  };

  // 登录失败的计数只在内存里：重启后清零，换来不用写库。
  let failures = 0;
  let lockedUntil = 0;
  // 同一时间只验证一个密码：scrypt 每次要 128MB 内存，并发请求也会绕过失败计数。
  let queue: Promise<unknown> = Promise.resolve();

  async function attemptLogin(password: string): Promise<"ok" | "wrong" | "no-password" | { retryAfterMs: number }> {
    const t = now().getTime();
    if (t < lockedUntil) return { retryAfterMs: lockedUntil - t };
    const hash = storedHash();
    if (!hash) return "no-password";
    if (await verifyPassword(password, hash)) {
      failures = 0;
      return "ok";
    }
    failures++;
    if (failures >= FREE_FAILURES) lockedUntil = now().getTime() + Math.min(1000 * 2 ** (failures - FREE_FAILURES), MAX_LOCK_MS);
    return "wrong";
  }

  const routes = new Hono();

  routes.get("/session", (c) => {
    const token = currentToken(c);
    return c.json({ authenticated: !!token && validateSession(token) !== null, passwordSet: storedHash() !== undefined } satisfies AuthStatus);
  });

  routes.post("/login", async (c) => {
    const body = loginBodySchema.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "bad-request", message: "请输入密码。" } satisfies ApiError, 400);
    const run = queue.then(() => attemptLogin(body.data.password));
    queue = run.catch(() => {});
    const result = await run;
    if (result === "no-password") {
      return fail(c, 409, "no-password", "服务器上还没有设置密码：在运行服务的机器上执行 tidemarx password。");
    }
    if (result === "wrong") return fail(c, 401, "wrong-password", "密码不对。");
    if (typeof result === "object") {
      const seconds = Math.ceil(result.retryAfterMs / 1000);
      c.header("Retry-After", String(seconds));
      return fail(c, 429, "too-many-attempts", `错误次数太多，请 ${seconds} 秒后再试。`);
    }
    writeCookie(c, createSession());
    return c.json({ ok: true });
  });

  routes.post("/logout", (c) => {
    const token = currentToken(c);
    if (token) db.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").run(sha256(token));
    deleteCookie(c, cookieNameFor(c), { path: "/", secure: secureFor(c) });
    return c.json({ ok: true });
  });

  return {
    routes,
    requireSession,
    createSession,
    setPasswordHash,
    passwordSet: () => storedHash() !== undefined,
    /** 不带 Secure 的 cookie 名（开发、测试，以及生产环境里本机直接用 http 打开时）。 */
    cookieName: PLAIN_COOKIE,
  };
}
