import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProfilesResponse } from "../shared/api";
import { createApi } from "./app";
import { createAuth } from "./auth";
import { createCollector } from "./collector";
import { createProfiles } from "./profiles";
import { type DB, openDatabase } from "./db";
import { FakeWorker, selfLogin } from "./worker/testing/fakeWorker";

let db: DB;
let worker: FakeWorker;
/** 已登录的请求：每个请求都带上会话 cookie（登录本身见 auth.test.ts）。 */
let api: { request: (path: string, init?: RequestInit) => Promise<Response> };
beforeEach(() => {
  db = openDatabase(":memory:");
  worker = new FakeWorker();
  const auth = createAuth(db, { secureCookie: "never" });
  const raw = createApi(db, createCollector(db, worker), createProfiles(db, worker), auth);
  const cookie = `${auth.cookieName}=${auth.createSession()}`;
  api = {
    request: async (path, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set("cookie", cookie);
      return raw.request(path, { ...init, headers });
    },
  };
});
afterEach(() => db.close());

const post = (body: unknown) =>
  api.request("/snapshots", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const snapshot = {
  account: { id: "100", username: "me", displayName: "Me" },
  takenAt: "2026-01-01T00:00:00.000Z",
  followers: ["2", "1"],
  following: [],
};

it("reports healthy once the schema is in place", async () => {
  const res = await api.request("/health");
  expect(await res.json()).toEqual({ ok: true, snapshots: 0 });
});

it("imports a snapshot", async () => {
  const res = await post({ source: "archive", snapshot });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ outcome: "imported", changes: { baseline: true, follower: { total: 2, followed: [] } } });
});

it("returns 409 for a snapshot taken at the same time as one already imported", async () => {
  await post({ source: "archive", snapshot });
  const res = await post({ source: "archive", snapshot });
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({ error: "duplicate" });
});

it("only checks an archive older than the latest snapshot", async () => {
  const at = (takenAt: string, followers: string[]) => ({ source: "archive", snapshot: { ...snapshot, takenAt, followers } });
  await post(at("2026-01-01T00:00:00Z", ["2", "1"]));
  await post(at("2026-03-01T00:00:00Z", ["3", "2", "1"]));
  const res = await post(at("2026-02-01T00:00:00Z", ["2", "1"]));
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ outcome: "checked", check: { consistent: true, nextTakenAt: "2026-03-01T00:00:00.000Z" } });
  const older = await post(at("2025-12-01T00:00:00Z", ["1"]));
  expect(older.status).toBe(409);
  expect(await older.json()).toMatchObject({ error: "before-first" });
});

it("validates the body", async () => {
  for (const body of [
    {},
    { source: "archive", snapshot: { ...snapshot, followers: [2, 1] } },
    { source: "archive", snapshot: { ...snapshot, followers: ["1", "1"] } },
    { source: "graphql", snapshot },
  ]) {
    expect((await post(body)).status).toBe(400);
  }
  const res = await api.request("/snapshots", { method: "POST", headers: { "sec-fetch-site": "same-origin" }, body: "not json" });
  expect(res.status).toBe(400);
});

describe("read endpoints", () => {
  const get = async (path: string) => {
    const res = await api.request(path);
    return { status: res.status, body: (await res.json()) as any };
  };

  beforeEach(async () => {
    await post({ source: "archive", snapshot: { ...snapshot, following: ["7"] } });
    await post({
      source: "archive",
      snapshot: { ...snapshot, takenAt: "2026-02-01T00:00:00.000Z", followers: ["3", "1"], following: ["7"] },
    });
  });

  it("lists accounts with counts from the latest snapshot", async () => {
    expect((await get("/accounts")).body).toEqual([
      { id: "100", username: "me", displayName: "Me", addedAt: expect.any(String), stoppedAt: null, snapshots: 2, lastTakenAt: "2026-02-01T00:00:00.000Z", followers: 2, following: 1, posts: { stored: 0, enabled: false } },
    ]);
  });

  it("lists snapshots newest first with their changes", async () => {
    const { body } = await get("/accounts/100/snapshots");
    expect(body).toHaveLength(2);
    expect(body[0]).toMatchObject({
      takenAt: "2026-02-01T00:00:00.000Z",
      previousTakenAt: "2026-01-01T00:00:00.000Z",
      baseline: false,
      follower: { total: 2, followed: ["3"], unfollowed: ["2"], refollowed: [], mutual: [] },
      following: { total: 1, followed: [], unfollowed: [], refollowed: [], mutual: [] },
    });
    expect(body[1]).toMatchObject({ baseline: true, previousTakenAt: null, follower: { total: 2, followed: [] } });
  });

  it("pages through the current list with each follow window", async () => {
    expect((await get("/accounts/100/relations/follower")).body).toEqual({
      total: 2,
      offset: 0,
      items: [
        { userId: "3", notBefore: "2026-01-01T00:00:00.000Z", notAfter: "2026-02-01T00:00:00.000Z" },
        { userId: "1", notBefore: null, notAfter: "2026-01-01T00:00:00.000Z" },
      ],
    });
    const page = (await get("/accounts/100/relations/follower?offset=1&limit=1")).body;
    expect(page).toMatchObject({ total: 2, offset: 1, items: [{ userId: "1" }] });
    const oldest = (await get("/accounts/100/relations/follower?sort=oldest&limit=1")).body;
    expect(oldest).toMatchObject({ total: 2, offset: 0, items: [{ userId: "1" }] });
    expect((await get("/accounts/100/relations/mutual")).body).toEqual({ total: 0, offset: 0, items: [] });
    // 出现过的人包括已经取关的 2。
    expect((await get("/accounts/100/relations/seen")).body).toMatchObject({
      total: 4,
      items: [{ userId: "3" }, { userId: "7" }, { userId: "2" }, { userId: "1" }],
    });
    // 过去关注过我、现在不再关注的：只有 2。
    expect((await get("/accounts/100/relations/seen?past=follower,mutual&now=following,none")).body).toMatchObject({
      total: 1,
      items: [{ userId: "2" }],
    });
    expect((await get("/accounts/100/relations/seen?now=follower&sort=oldest")).body).toMatchObject({
      total: 2,
      items: [{ userId: "1" }, { userId: "3" }],
    });
  });

  it("rejects bad parameters and unknown accounts", async () => {
    for (const [path, status] of [
      ["/accounts/abc/snapshots", 400],
      ["/accounts/999/snapshots", 404],
      ["/accounts/100/relations/friends", 400],
      ["/accounts/100/relations/follower?limit=0", 400],
      ["/accounts/100/relations/follower?offset=-1", 400],
      ["/accounts/100/relations/follower?sort=name", 400],
      ["/accounts/100/relations/seen?now=friend", 400],
      ["/accounts/100/relations/seen?past=", 400],
      ["/accounts/100/relations/follower?now=none", 400],
    ] as const) {
      expect((await get(path)).status, path).toBe(status);
    }
  });
});

describe("collector routes", () => {
  // 浏览器从本站页面发出的请求会带这个头；没有它的非 JSON 写请求被 CSRF 中间件挡住。
  const sameOrigin = { "sec-fetch-site": "same-origin" };
  const send = (method: string, path: string, body?: unknown) =>
    api.request(path, {
      method,
      headers: { ...sameOrigin, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const cookies = { authToken: "0".repeat(40), ct0: "f".repeat(32) };

  it("serves the overview even when the worker is down", async () => {
    await post({ source: "archive", snapshot });
    worker.down = true;
    const res = await api.request("/collector");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ worker: { status: "unreachable" }, logins: [], autoCollect: [{ accountId: "100", phase: { kind: "off" } }] });
  });

  it("blocks cross-site writes that are not JSON", async () => {
    worker.logins = [{ ...selfLogin("900", "spare"), pool: "alt" }];
    const cross = await api.request("/collector/logins/900", { method: "DELETE", headers: { "sec-fetch-site": "cross-site", origin: "https://evil.example" } });
    expect(cross.status).toBe(403);
    expect(worker.logins).toHaveLength(1);
    expect((await send("DELETE", "/collector/logins/900")).status).toBe(200);
    expect(worker.logins).toHaveLength(0);
  });

  it("serves profiles and validates the ID list", async () => {
    worker.known.set("11", { id: "11", username: "eleven", displayName: "Eleven", avatarUrl: null, protected: false, description: "", descriptionLinks: [], verified: null, bannerUrl: null, location: "", joinedAt: null, followersCount: 0, followingCount: 0, postsCount: 0 });
    const first = await (await send("POST", "/profiles", { ids: ["11"] })).json();
    expect(first).toEqual({ profiles: {}, pending: ["11"] });
    await new Promise((r) => setTimeout(r, 10));
    const second = (await (await send("POST", "/profiles", { ids: ["11"] })).json()) as ProfilesResponse;
    expect(second.profiles["11"]).toMatchObject({ username: "eleven", status: "ok" });
    expect((await send("POST", "/profiles", { ids: [] })).status).toBe(400);
    expect((await send("POST", "/profiles", { ids: ["abc"] })).status).toBe(400);
  });

  it("serves anyone the database knows about, without asking X about the rest", async () => {
    await post({ source: "archive", snapshot });
    const someone = snapshot.followers[0]!;
    expect(await (await api.request(`/users/${someone}`)).json()).toEqual({ userId: someone, account: null, hasEvents: true, posts: { posts: 0, replies: 0, media: 0 }, handles: [], handleTakenOver: false });
    expect(await (await api.request("/users/100")).json()).toMatchObject({ account: { id: "100", snapshots: 1 }, hasEvents: true, handles: [{ username: snapshot.account.username }] });
    expect((await api.request("/users/999")).status).toBe(404);
    expect((await api.request("/users/abc")).status).toBe(400);
    expect(worker.lookupCalls).toEqual([]);

    const events = await (await api.request(`/users/${someone}/events?with=100&limit=1`)).json();
    expect(events).toMatchObject({ offset: 0, items: [{ kind: "follow", type: "follow", notBefore: null }] });
    expect(await (await api.request("/users/999/events")).json()).toMatchObject({ total: 0, offset: 0, items: [] });
    expect(await (await api.request("/users/100/events?type=followed,unfollowed&direction=in")).json()).toMatchObject({ total: 0, counts: { all: 1, type: { baseline: 1 } } });
    expect((await api.request("/users/100/events?type=nope")).status).toBe(400);
    expect((await api.request("/users/100/events?with=abc")).status).toBe(400);
    expect((await api.request("/users/100/events?limit=0")).status).toBe(400);
  });

  it("serves search, stats and notifications", async () => {
    await post({ source: "archive", snapshot });
    expect(await (await api.request(`/search/people?q=${snapshot.account.username}`)).json()).toMatchObject({ total: 1, items: [{ userId: "100", formerHandle: null }] });
    expect(await (await api.request(`/search/people?q=${snapshot.followers[0]}`)).json()).toMatchObject({ total: 1, items: [{ userId: snapshot.followers[0] }] });
    expect(await (await api.request("/search/people?q=999")).json()).toMatchObject({ total: 0 });
    expect((await api.request("/search/people")).status).toBe(400);
    expect(await (await api.request("/stats")).json()).toMatchObject({ accounts: { tracked: 1, stopped: 0 }, follows: { snapshots: 1 } });
    expect(await (await api.request("/notifications")).json()).toEqual({ total: 0, offset: 0, items: [] });
    expect((await api.request("/notifications?limit=0")).status).toBe(400);
  });

  it("stops and resumes tracking an account", async () => {
    await post({ source: "archive", snapshot });
    expect((await send("PUT", "/collector/accounts/100/tracking", {})).status).toBe(400);
    expect((await send("PUT", "/collector/accounts/999/tracking", { tracking: false })).status).toBe(404);
    expect(await (await send("PUT", "/collector/accounts/100/tracking", { tracking: false })).json()).toMatchObject({ stoppedAt: expect.any(String), snapshots: 1 });
    expect(await (await api.request("/stats")).json()).toMatchObject({ accounts: { tracked: 0, stopped: 1 } });
    expect(await (await send("PUT", "/collector/accounts/100/tracking", { tracking: true })).json()).toMatchObject({ stoppedAt: null });
  });

  it("lists collection runs for the task center", async () => {
    expect(await (await api.request("/collector/runs")).json()).toEqual({ total: 0, offset: 0, items: [] });
    expect((await api.request("/collector/runs?kind=likes")).status).toBe(400);
    expect((await api.request("/collector/runs?state=running")).status).toBe(200);
    expect((await api.request("/collector/runs?state=late")).status).toBe(400);
    expect((await api.request("/collector/runs?limit=0")).status).toBe(400);
    expect((await api.request("/collector/runs?limit=abc")).status).toBe(400);
  });

  it("tells how far the scheduled work has got", async () => {
    expect(await (await api.request("/collector/activity")).json()).toEqual({
      postGroups: [
        {
          id: 1, name: "默认分组", intervalHours: 6, accounts: 0, neverSynced: 0, overdueHours: null,
          round: { startedAt: null, endsAt: null }, members: [], next: null, waitingForPrevious: false,
        },
      ],
      follows: { accounts: 0, upcoming: [] },
      gaps: { pending: 0, due: 0, everyMinutes: 5, batch: 10 },
    });
  });

  it("validates bodies and IDs", async () => {
    expect((await send("POST", "/collector/logins", { kind: "alt", username: "spare", cookies: { authToken: "x", ct0: "y" } })).status).toBe(400);
    expect((await send("PUT", "/collector/accounts/abc/auto", { enabled: true, via: "alt", intervalHours: 6, jitterPercent: 15, alignToDay: false })).status).toBe(400);
    expect((await send("PUT", "/collector/accounts/100/auto", { enabled: true, via: "lookup", intervalHours: 6, jitterPercent: 15, alignToDay: false })).status).toBe(400);
    expect((await send("PUT", "/collector/accounts/100/auto", { enabled: true, intervalHours: 6, jitterPercent: 15, alignToDay: false })).status).toBe(400);
    expect((await send("PUT", "/collector/accounts/100/auto", { enabled: true, via: "alt", intervalHours: 5, jitterPercent: 15, alignToDay: false })).status).toBe(400);
    expect((await send("PUT", "/collector/accounts/100/auto", { enabled: true, via: "alt", intervalHours: 6, jitterPercent: 20, alignToDay: false })).status).toBe(400);
    expect((await send("PUT", "/collector/accounts/100/auto", { enabled: true, via: "alt", intervalHours: 6 })).status).toBe(400);
  });

  it("switches posts on with the kinds to store, and syncs on demand", async () => {
    const what = { via: "alt", originals: true, replies: false, reposts: true, media: true };
    await post({ source: "archive", snapshot });
    expect((await send("PUT", "/collector/accounts/100/posts", { ...what, groupId: 1, replies: undefined })).status).toBe(400);
    expect((await send("PUT", "/collector/accounts/abc/posts", { ...what, groupId: 1 })).status).toBe(400);
    expect((await send("PUT", "/collector/accounts/999/posts", { ...what, groupId: 1 })).status).toBe(404);
    expect((await send("PUT", "/collector/accounts/100/posts", { ...what, groupId: 1 })).status).toBe(409); // 没有小号
    expect((await send("POST", "/collector/accounts/100/posts/sync", { full: false })).status).toBe(409); // 没打开
    expect((await send("POST", "/collector/accounts/100/posts/sync", {})).status).toBe(400);
    worker.logins = [{ ...selfLogin("900", "spare"), pool: "alt" }];
    expect(await (await send("PUT", "/collector/accounts/100/posts", { ...what, groupId: 1 })).json()).toMatchObject({ groupId: 1, replies: false, running: { full: false } });
    await vi.waitFor(async () => expect(await (await api.request("/collector")).json()).toMatchObject({ posts: [{ accountId: "100", running: null, lastRun: { status: "ok" } }] }));
    expect(await (await send("POST", "/collector/accounts/100/posts/sync", { full: true })).json()).toMatchObject({ running: { full: true } });
    await vi.waitFor(async () => expect(await (await api.request("/collector")).json()).toMatchObject({ posts: [{ running: null }] }));
  });

  it("manages post groups and assigns accounts to them", async () => {
    await post({ source: "archive", snapshot });
    expect((await send("POST", "/collector/post-groups", { name: " ", intervalHours: 1 })).status).toBe(400);
    expect((await send("POST", "/collector/post-groups", { name: "often", intervalHours: 2 })).status).toBe(400);
    const { id } = (await (await send("POST", "/collector/post-groups", { name: " often ", intervalHours: 1 })).json()) as { id: number };
    expect(await (await send("PUT", `/collector/post-groups/${id}`, { name: "often", intervalHours: 3 })).json()).toMatchObject({ id, name: "often", intervalHours: 3, accounts: 0 });
    expect((await send("PUT", "/collector/post-groups/x", { name: "a", intervalHours: 3 })).status).toBe(400);
    expect((await send("POST", "/collector/post-groups/assign", { accountIds: [], groupId: id })).status).toBe(400);
    expect(await (await send("POST", "/collector/post-groups/assign", { accountIds: ["100"], groupId: id })).json()).toMatchObject({ failed: [{ accountId: "100" }] }); // 没有小号
    expect((await send("DELETE", "/collector/post-groups/1")).status).toBe(409);
    expect((await send("DELETE", `/collector/post-groups/${id}`)).status).toBe(200);
    expect((await send("DELETE", `/collector/post-groups/${id}`)).status).toBe(404);
  });

  it("maps collector errors to status codes and messages", async () => {
    await post({ source: "archive", snapshot });
    const noAlt = await send("PUT", "/collector/accounts/100/auto", { enabled: true, via: "alt", intervalHours: 6, jitterPercent: 15, alignToDay: false });
    expect(noAlt.status).toBe(409);
    expect(await noAlt.json()).toMatchObject({ error: "no-alt", message: expect.stringContaining("小号") });
    expect((await send("POST", "/collector/accounts/999/trial")).status).toBe(404);
    worker.down = true;
    expect((await send("POST", "/collector/logins", { kind: "alt", username: "spare", cookies })).status).toBe(503);
  });

  it("validates proxies", async () => {
    expect((await send("POST", "/collector/logins", { kind: "alt", username: "spare", cookies, proxy: "127.0.0.1:1080" })).status).toBe(400);
    expect((await send("PUT", "/collector/logins/900/proxy", { proxy: "ftp://h:21" })).status).toBe(400);
    expect((await send("PUT", "/collector/logins/900/proxy", {})).status).toBe(400);
  });

  it("looks a handle up, tracks it on confirm, and deletes it while it has no snapshot", async () => {
    worker.logins = [{ ...selfLogin("900", "spare"), pool: "alt" }];
    worker.known.set("1800000000000000001", { id: "1800000000000000001", username: "someone", displayName: "Someone", avatarUrl: null, protected: true, description: "", descriptionLinks: [], verified: null, bannerUrl: null, location: "", joinedAt: null, followersCount: 0, followingCount: 0, postsCount: 0 });
    expect((await send("POST", "/collector/accounts/preview", { username: "@someone" })).status).toBe(400);
    expect((await send("POST", "/collector/accounts/preview", { username: "nobody" })).status).toBe(404);
    const preview = await send("POST", "/collector/accounts/preview", { username: "someone" });
    expect(await preview.json()).toMatchObject({ source: "x", profile: { userId: "1800000000000000001", protected: true }, followersCount: 311, tracked: false });
    expect(await (await send("POST", "/collector/accounts/preview", { username: "someone" })).json()).toMatchObject({ source: "local" });
    expect((await send("POST", "/collector/accounts/preview", { username: "someone", fromX: "yes" })).status).toBe(400);
    expect((await send("POST", "/collector/accounts", { userId: "abc" })).status).toBe(400);
    const res = await send("POST", "/collector/accounts", { userId: "1800000000000000001" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: "1800000000000000001", snapshots: 0 });
    expect((await send("POST", "/collector/accounts", { userId: "1800000000000000001" })).status).toBe(409);
    expect(((await (await api.request("/accounts")).json()) as { id: string }[]).map((a) => a.id)).toContain("1800000000000000001");
    expect((await send("DELETE", "/collector/accounts/1800000000000000001")).status).toBe(200);
    expect((await send("DELETE", "/collector/accounts/1800000000000000001")).status).toBe(404);
  });

  it("adds a login and reports it back", async () => {
    const res = await send("POST", "/collector/logins", { kind: "alt", username: "spare", cookies });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ userId: "900", role: { kind: "alt" }, status: "active" });
  });
});

describe("settings", () => {
  const putZone = (timeZone: unknown) =>
    api.request("/settings/time-zone", {
      method: "PUT",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ timeZone }),
    });

  it("follows the server's time zone until one is chosen", async () => {
    const server = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(await (await api.request("/settings")).json()).toEqual({ timeZone: server, chosenTimeZone: null, serverTimeZone: server });
    const res = await putZone("Asia/Tokyo");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ timeZone: "Asia/Tokyo", chosenTimeZone: "Asia/Tokyo" });
    expect(await (await api.request("/settings")).json()).toMatchObject({ timeZone: "Asia/Tokyo" });
    expect(await (await putZone(null)).json()).toMatchObject({ timeZone: server, chosenTimeZone: null });
  });

  it("rejects names that are not time zones", async () => {
    for (const zone of ["Mars/Olympus", "", 8]) expect((await putZone(zone)).status).toBe(400);
  });
});
