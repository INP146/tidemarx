import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Snapshot } from "../shared/snapshot";
import { accountExists, isTracked } from "./accounts";
import { CollectorError } from "./collecting";
import { type Collector, createCollector } from "./collector";
import { type DB, openDatabase } from "./db";
import { looksComplete } from "./follows/collect";
import { importOrCheck, importSnapshot, listSnapshots } from "./follows/store";
import { getProfile, saveProfiles } from "./profiles";
import { alignedRunAt, nextRunAt } from "./schedule";
import { setTimeZone } from "./settings";
import { altLogin, FakeWorker, selfLogin } from "./worker/testing/fakeWorker";
import { type CollectResult, WorkerRejected } from "./worker/worker";

const ME = "100";
let db: DB;
let worker: FakeWorker;
let clock: Date;
let collector: Collector;

beforeEach(() => {
  db = openDatabase(":memory:");
  worker = new FakeWorker();
  clock = new Date("2026-02-01T00:00:00.000Z");
  collector = createCollector(db, worker, { now: () => clock, random: () => 0.5 });
  // random 取中间值，下次采集时间正好是间隔，不浮动（浮动见 nextRunAt 的测试）。
  // 归档基线：follower [3, 2, 1]，following [5]。
  importSnapshot(db, archive("2026-01-01T00:00:00.000Z", ["3", "2", "1"], ["5"]), "archive");
});
afterEach(() => db.close());

function archive(takenAt: string, followers: string[], following: string[]): Snapshot {
  return { account: { id: ME, username: "me", displayName: "Me" }, takenAt, followers, following };
}

/** worker 拉到的列表；资料里的人数默认和列表一致。 */
function fetched(takenAt: string, followers: string[], following: string[], counts?: { followers?: number; friends?: number }): CollectResult {
  return {
    takenAt,
    account: { id: ME, username: "me", displayName: "Me", followersCount: counts?.followers ?? followers.length, friendsCount: counts?.friends ?? following.length },
    followers,
    following,
    profiles: [{ id: ME, username: "me", displayName: "Me", avatarUrl: null, protected: false, description: "", descriptionLinks: [], verified: null, bannerUrl: null, location: "", joinedAt: null, followersCount: 0, followingCount: 0, postsCount: 0 }],
  };
}

describe("nextRunAt", () => {
  const from = "2026-02-01T00:00:00.000Z";
  it("lands within the given percentage of the interval either way", () => {
    expect(nextRunAt(from, 6, 15, () => 0)).toBe("2026-02-01T05:06:00.000Z");
    expect(nextRunAt(from, 6, 15, () => 0.5)).toBe("2026-02-01T06:00:00.000Z");
    expect(Date.parse(nextRunAt(from, 6, 15, () => 0.999999))).toBeLessThan(Date.parse("2026-02-01T06:54:00.000Z"));
    expect(nextRunAt(from, 6, 25, () => 0)).toBe("2026-02-01T04:30:00.000Z");
  });
  it("does not vary when the percentage is 0", () => {
    expect(nextRunAt(from, 6, 0, () => 0)).toBe("2026-02-01T06:00:00.000Z");
    expect(nextRunAt(from, 6, 0, () => 0.999999)).toBe("2026-02-01T06:00:00.000Z");
  });
  it("varies between runs with the default random", () => {
    const times = new Set(Array.from({ length: 20 }, () => nextRunAt(from, 6, 15, Math.random)));
    expect(times.size).toBeGreaterThan(1);
    for (const t of times) {
      expect(Date.parse(t)).toBeGreaterThanOrEqual(Date.parse("2026-02-01T05:06:00.000Z"));
      expect(Date.parse(t)).toBeLessThan(Date.parse("2026-02-01T06:54:00.000Z"));
    }
  });
});

const enable = (intervalHours: 3 | 6 | 12 | 24 = 6) => collector.setAuto(ME, { enabled: true, via: "self", intervalHours, jitterPercent: 15, alignToDay: false });
const autoOf = async () => (await collector.overview()).autoCollect.find((a) => a.accountId === ME)!;

async function expectRejected(p: Promise<unknown> | (() => unknown), code: string) {
  const run = typeof p === "function" ? Promise.resolve().then(p) : p;
  await expect(run).rejects.toSatisfy((e) => e instanceof CollectorError && e.code === code);
}

describe("looksComplete", () => {
  it("without an earlier collection, allows only a small gap to the profile count", () => {
    expect(looksComplete(100, 103, null)).toBe(true);
    expect(looksComplete(100, 104, null)).toBe(false);
    expect(looksComplete(10_000, 10_050, null)).toBe(true);
    expect(looksComplete(10_000, 10_060, null)).toBe(false);
  });

  it("with an earlier collection, judges how much the gap changed, not its size", () => {
    // 一直差 7 个（被封、停用的号）是正常的。
    expect(looksComplete(304, 311, 7)).toBe(true);
    expect(looksComplete(305, 313, 7)).toBe(true);
    expect(looksComplete(300, 311, 7)).toBe(false); // 突然多缺了 4 个
    expect(looksComplete(10, 311, 7)).toBe(false); // 截断
    expect(looksComplete(10_000, 10_090, 40)).toBe(true);
    expect(looksComplete(10_000, 10_100, 40)).toBe(false);
  });
});

describe("overview", () => {
  it("lists every tracked account as off by default", async () => {
    const o = await collector.overview();
    expect(o.worker).toEqual({ status: "ok", twscrapeVersion: "0.21.1" });
    expect(o.autoCollect).toEqual([{ accountId: ME, running: false, via: "alt", intervalHours: 6, jitterPercent: 15, alignToDay: false, phase: { kind: "off" }, lastRun: null }]);
  });

  it("still answers when the worker is down", async () => {
    worker.down = true;
    const o = await collector.overview();
    expect(o.worker.status).toBe("unreachable");
    expect(o.logins).toEqual([]);
    expect(o.autoCollect).toHaveLength(1);
  });

  it("maps the self pool to a self role", async () => {
    worker.logins = [selfLogin(ME, "me"), { ...selfLogin("900", "spare"), pool: "alt" }];
    const roles = (await collector.overview()).logins.map((l) => l.role);
    expect(roles).toEqual([{ kind: "self", accountId: ME }, { kind: "alt" }]);
  });
});

describe("logins", () => {
  const cookies = { authToken: "0".repeat(40), ct0: "f".repeat(32) };

  it("adds a self login only for a tracked account, as that account", async () => {
    await expectRejected(collector.addLogin({ kind: "self", accountId: "999", cookies }), "not-found");
    worker.users.push({ userId: ME, username: "me_renamed", displayName: "Me" });
    const login = await collector.addLogin({ kind: "self", accountId: ME, cookies });
    expect(login).toMatchObject({ userId: ME, username: "me_renamed", role: { kind: "self", accountId: ME } });
  });

  it("adds a lookup login by the handle the user typed", async () => {
    await expectRejected(collector.addLogin({ kind: "alt", username: "nobody", cookies }), "worker-rejected");
    expect(await collector.addLogin({ kind: "alt", username: "Spare", cookies })).toMatchObject({ userId: "900", role: { kind: "alt" } });
  });

  it("turns auto collection off when the account's own login is deleted", async () => {
    worker.logins = [selfLogin(ME, "me")];
    worker.collectFor.set(ME, fetched("2026-02-01T00:00:00.000Z", ["3", "2", "1"], ["5"]));
    await enable();
    await collector.settled();
    await collector.deleteLogin(ME);
    expect((await autoOf()).phase).toEqual({ kind: "off" });
    expect(db.prepare("SELECT COUNT(*) FROM follow_runs WHERE snapshot IS NOT NULL").pluck().get()).toBe(0);
  });

  it("passes a proxy on when adding a login and when changing it", async () => {
    worker.users.push({ userId: ME, username: "me", displayName: "Me" });
    const added = await collector.addLogin({ kind: "self", accountId: ME, cookies, proxy: "socks5://me:pw@127.0.0.1:1080" });
    expect(added.proxy).toBe("socks5://me:***@127.0.0.1:1080");
    expect((await collector.setProxy(ME, null)).proxy).toBeNull();
    await expectRejected(collector.setProxy("999", null), "worker-rejected");
  });

  it("reports an unreachable worker as 503", async () => {
    worker.down = true;
    await expect(collector.addLogin({ kind: "alt", username: "spare", cookies })).rejects.toMatchObject({ status: 503 });
  });
});

describe("trial", () => {
  beforeEach(() => {
    worker.logins = [selfLogin(ME, "me")];
  });

  it("needs the account's own, valid login", async () => {
    worker.logins = [];
    await expectRejected(enable(), "no-login");
    worker.logins = [{ ...selfLogin(ME, "me"), status: "invalid" }];
    await expectRejected(enable(), "login-invalid");
  });

  it("previews the changes without writing, then writes exactly that snapshot on confirm", async () => {
    // 4 新关注，1 取关；following 不变。
    worker.collectFor.set(ME, fetched("2026-02-01T00:00:00.000Z", ["4", "3", "2"], ["5"]));
    const started = await enable();
    expect(started.phase).toMatchObject({ kind: "trial", trial: { status: "running" } });
    await collector.settled();

    const ready = await autoOf();
    expect(ready.phase).toEqual({
      kind: "trial",
      trial: {
        status: "ready",
        result: {
          takenAt: "2026-02-01T00:00:00.000Z",
          previousTakenAt: "2026-01-01T00:00:00.000Z",
          follower: { fetched: 3, reported: 3, previousGap: null, complete: true, followed: 1, unfollowed: 1, refollowed: 0 },
          following: { fetched: 1, reported: 1, previousGap: null, complete: true, followed: 0, unfollowed: 0, refollowed: 0 },
        },
      },
    });
    expect(listSnapshots(db, ME)).toHaveLength(1); // 试跑没写入

    clock = new Date("2026-02-01T00:10:00.000Z");
    const on = collector.confirmTrial(ME);
    expect(on.phase).toEqual({ kind: "on", nextRunAt: "2026-02-01T06:00:00.000Z" });
    expect(on.lastRun).toMatchObject({ status: "ok" });
    const snaps = listSnapshots(db, ME);
    expect(snaps[0]).toMatchObject({ source: "graphql", takenAt: "2026-02-01T00:00:00.000Z", follower: { followed: ["4"], unfollowed: ["1"] } });
    // 确认后不再留着整份列表。
    expect(db.prepare("SELECT COUNT(*) FROM follow_runs WHERE snapshot IS NOT NULL").pluck().get()).toBe(0);
  });

  it("flags a list far from the profile counts, but leaves confirming to the user", async () => {
    worker.collectFor.set(ME, fetched("2026-02-01T00:00:00.000Z", ["3", "2", "1"], ["5"], { followers: 10 }));
    await enable();
    await collector.settled();
    expect((await autoOf()).phase).toMatchObject({ trial: { result: { follower: { complete: false, previousGap: null } } } });
    collector.confirmTrial(ME);
    expect(listSnapshots(db, ME)).toHaveLength(2);
  });

  it("refuses a trial that a newer archive has overtaken", async () => {
    worker.collectFor.set(ME, fetched("2026-02-01T00:00:00.000Z", ["3", "2", "1"], ["5"]));
    await enable();
    await collector.settled();
    importSnapshot(db, archive("2026-02-02T00:00:00.000Z", ["3", "2", "1"], ["5"]), "archive");
    await expectRejected(() => collector.confirmTrial(ME), "stale-trial");
  });

  it("shows a failed trial and lets it run again", async () => {
    worker.collectFor.set(ME, () => {
      throw new Error("boom");
    });
    await enable();
    await collector.settled();
    expect((await autoOf()).phase).toMatchObject({ trial: { status: "failed", message: "采集失败：boom" } });

    worker.collectFor.set(ME, fetched("2026-02-01T00:00:00.000Z", ["3", "2", "1"], ["5"]));
    collector.retrial(ME);
    await collector.settled();
    expect((await autoOf()).phase).toMatchObject({ trial: { status: "ready" } });
  });

  it("does not keep the list of a trial that was switched off while running", async () => {
    let release!: () => void;
    worker.collectFor.set(ME, () => new Promise((r) => (release = () => r(fetched("2026-02-01T00:00:00.000Z", ["3", "2", "1"], ["5"])))));
    await enable();
    await collector.setAuto(ME, { enabled: false, via: "self", intervalHours: 6, jitterPercent: 15, alignToDay: false });
    release();
    await collector.settled();
    expect((await autoOf()).phase).toEqual({ kind: "off" });
    expect(db.prepare("SELECT COUNT(*) FROM follow_runs WHERE snapshot IS NOT NULL").pluck().get()).toBe(0);
  });

  it("marks runs cut short by a restart as interrupted", async () => {
    worker.collectFor.set(ME, () => new Promise(() => {}));
    await enable();
    const restarted = createCollector(db, worker, { now: () => clock, random: () => 0.5 });
    restarted.recoverInterrupted();
    expect((await restarted.overview()).autoCollect[0]!.phase).toMatchObject({ trial: { status: "failed", message: "服务重启，这次采集中断了" } });
  });
});

describe("scheduled collection", () => {
  beforeEach(async () => {
    worker.logins = [selfLogin(ME, "me")];
    worker.collectFor.set(ME, fetched("2026-02-01T00:00:00.000Z", ["3", "2", "1"], ["5"]));
    await enable();
    await collector.settled();
    collector.confirmTrial(ME); // 下次：2026-02-01T06:00
  });

  it("collects when due and writes the snapshot", async () => {
    clock = new Date("2026-02-01T05:59:00.000Z");
    collector.tick();
    expect(worker.collectCalls).toHaveLength(1); // 只有试跑那一次

    clock = new Date("2026-02-01T06:00:00.000Z");
    worker.collectFor.set(ME, fetched("2026-02-01T06:00:00.000Z", ["6", "3", "2", "1"], ["5"]));
    collector.tick();
    collector.tick(); // 正在采集时不会重复开始
    await collector.settled();
    expect(worker.collectCalls).toHaveLength(2);
    expect(listSnapshots(db, ME)[0]).toMatchObject({ source: "graphql", follower: { followed: ["6"] } });
    expect(await autoOf()).toMatchObject({ phase: { kind: "on", nextRunAt: "2026-02-01T12:00:00.000Z" }, lastRun: { status: "ok" } });
  });

  it("does not write a list that looks truncated", async () => {
    clock = new Date("2026-02-01T06:00:00.000Z");
    worker.collectFor.set(ME, fetched("2026-02-01T06:00:00.000Z", ["3"], ["5"], { followers: 300 }));
    collector.tick();
    await collector.settled();
    expect(listSnapshots(db, ME)).toHaveLength(2); // 归档 + 确认的试跑
    expect((await autoOf()).lastRun).toMatchObject({ status: "failed", message: expect.stringContaining("差得比上次多") });
  });

  it("records a worker failure without stopping the schedule", async () => {
    clock = new Date("2026-02-01T06:00:00.000Z");
    worker.down = true;
    collector.tick();
    await collector.settled();
    worker.down = false;
    expect(await autoOf()).toMatchObject({ phase: { kind: "on", nextRunAt: "2026-02-01T12:00:00.000Z" }, lastRun: { status: "failed" } });
  });

  it("reschedules from the last run when the interval changes", async () => {
    clock = new Date("2026-02-01T01:00:00.000Z");
    expect((await collector.setAuto(ME, { enabled: true, via: "self", intervalHours: 24, jitterPercent: 15, alignToDay: false })).phase).toEqual({ kind: "on", nextRunAt: "2026-02-02T00:00:00.000Z" });
  });

  it("aligns to whole hours in the configured time zone when asked, pushing jitter only later", async () => {
    setTimeZone(db, "Asia/Shanghai");
    // 上次采集（试跑）在 00:00Z，即上海 08:00；过半个间隔是 11:00，之后第一个 6 小时的整点是上海 12:00 = 04:00Z。
    const exact = createCollector(db, worker, { now: () => clock, random: () => 0 });
    clock = new Date("2026-02-01T01:00:00.000Z");
    expect(await exact.setAuto(ME, { enabled: true, via: "self", intervalHours: 6, jitterPercent: 0, alignToDay: true })).toMatchObject({
      alignToDay: true,
      phase: { kind: "on", nextRunAt: "2026-02-01T04:00:00.000Z" },
    });
    // 浮动只往后：random 取一半，25% 的一半是 45 分钟。
    const late = createCollector(db, worker, { now: () => clock, random: () => 0.5 });
    expect((await late.setAuto(ME, { enabled: true, via: "self", intervalHours: 6, jitterPercent: 25, alignToDay: true })).phase).toEqual({
      kind: "on",
      nextRunAt: "2026-02-01T04:45:00.000Z",
    });
  });

  it("schedules with the account's own jitter", async () => {
    // 同一个库，random 取最小值：下次时间 = 上次 + 间隔 ×（1 − 浮动）。上次采集在 00:00（试跑）。
    const early = createCollector(db, worker, { now: () => clock, random: () => 0 });
    clock = new Date("2026-02-01T01:00:00.000Z");
    expect(await early.setAuto(ME, { enabled: true, via: "self", intervalHours: 6, jitterPercent: 25, alignToDay: false })).toMatchObject({
      jitterPercent: 25,
      phase: { kind: "on", nextRunAt: "2026-02-01T04:30:00.000Z" },
    });
    expect((await early.setAuto(ME, { enabled: true, via: "self", intervalHours: 6, jitterPercent: 0, alignToDay: false })).phase).toEqual({ kind: "on", nextRunAt: "2026-02-01T06:00:00.000Z" });

    // 定时采集开始时也按这个账号的浮动算。
    await early.setAuto(ME, { enabled: true, via: "self", intervalHours: 6, jitterPercent: 10, alignToDay: false });
    clock = new Date("2026-02-01T06:00:00.000Z");
    worker.collectFor.set(ME, fetched("2026-02-01T06:00:00.000Z", ["3", "2", "1"], ["5"]));
    early.tick();
    await early.settled();
    expect((await early.overview()).autoCollect[0]).toMatchObject({ jitterPercent: 10, phase: { kind: "on", nextRunAt: "2026-02-01T11:24:00.000Z" } });
  });
});

describe("profiles from collection", () => {
  it("stores everyone's profile even when the list is not written", async () => {
    worker.logins = [selfLogin(ME, "me")];
    const r = fetched("2026-02-01T00:00:00.000Z", ["3"], ["5"], { followers: 300 });
    r.profiles.push({ id: "3", username: "three", displayName: "Three", avatarUrl: null, protected: true, description: "bio", descriptionLinks: [], verified: "business", bannerUrl: null, location: "", joinedAt: null, followersCount: 0, followingCount: 0, postsCount: 0 });
    worker.collectFor.set(ME, r);
    await enable();
    await collector.settled();
    const row = db.prepare("SELECT protected, description, verified, status, seen_at FROM profiles WHERE user_id = '3'").get();
    expect(row).toEqual({ protected: 1, description: "bio", verified: "business", status: "ok", seen_at: "2026-02-01T00:00:00.000Z" });
  });
});

describe("task center", () => {
  beforeEach(() => {
    worker.logins = [selfLogin(ME, "me")];
  });

  it("shows a running collection with the worker's latest progress, then its outcome", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    worker.collectFor.set(ME, async (onProgress) => {
      onProgress({ phase: "followers", followers: 2, following: 0, reported: { followers: 3, following: 1 }, updatedAt: "2026-02-01T00:00:05.000Z" });
      await gate;
      return fetched("2026-02-01T00:00:00.000Z", ["4", "3", "2"], ["5"]);
    });
    await enable();
    await Promise.resolve();
    const [running] = collector.runs(10);
    expect(running).toEqual({
      runId: expect.any(Number),
      accountId: ME,
      username: "me",
      purpose: "trial",
      via: "self",
      startedAt: "2026-02-01T00:00:00.000Z",
      latest: true,
      kind: "follows",
      state: { status: "running", queued: false, progress: { phase: "followers", followers: 2, following: 0, reported: { followers: 3, following: 1 }, updatedAt: "2026-02-01T00:00:05.000Z" } },
    });

    finish();
    await collector.settled();
    const [done] = collector.runs(10);
    expect(done!.state).toMatchObject({ status: "ok", message: null, written: false, awaitingConfirm: true, result: { follower: { followed: 1, unfollowed: 1 } } });

    collector.confirmTrial(ME);
    expect(collector.runs(10)[0]!.state).toMatchObject({ status: "ok", written: true, awaitingConfirm: false });
  });

  it("lists failures with their reason, newest first, up to the limit", async () => {
    worker.collectFor.set(ME, fetched("2026-02-01T00:00:00.000Z", ["3", "2", "1"], ["5"]));
    await enable();
    await collector.settled();
    collector.confirmTrial(ME);
    clock = new Date("2026-02-01T06:00:00.000Z");
    worker.down = true;
    collector.tick();
    await collector.settled();

    const runs = collector.runs(10);
    expect(runs.map((r) => r.purpose)).toEqual(["scheduled", "trial"]);
    expect(runs[0]!.state).toMatchObject({ status: "failed", message: expect.stringContaining("连不上"), result: null, written: false });
    expect(collector.runs(1)).toHaveLength(1);
  });

  it("filters by failure, pages, and says which run is the latest of its account", async () => {
    worker.collectFor.set(ME, fetched("2026-02-01T00:00:00.000Z", ["3", "2", "1"], ["5"]));
    await enable();
    await collector.settled();
    collector.confirmTrial(ME);
    clock = new Date("2026-02-01T01:00:00.000Z");
    worker.down = true;
    collector.collectNow(ME); // 不等到点
    await collector.settled();
    expect((await autoOf()).phase).toEqual({ kind: "on", nextRunAt: "2026-02-01T07:00:00.000Z" });
    expect(collector.runs(10).map((r) => r.latest)).toEqual([true, false]);
    expect(collector.countRuns()).toBe(2);
    expect(collector.runs(10, 0, { state: "failed" }).map((r) => r.purpose)).toEqual(["scheduled"]);
    expect(collector.countRuns({ state: "failed" })).toBe(1);
    expect(collector.countRuns({ state: "finished" })).toBe(2);
    expect(collector.countRuns({ state: "running" })).toBe(0);
    expect(collector.runs(10, 1).map((r) => r.purpose)).toEqual(["trial"]);
    expect(collector.countRuns({ kind: "posts" })).toBe(0);
  });

  it("only collects on demand once collecting is switched on and confirmed", async () => {
    expect(() => collector.collectNow(ME)).toThrow("先打开");
    await enable();
    expect(() => collector.collectNow(ME)).toThrow("先打开");
    await collector.settled();
  });

  it("marks a run cut short by a restart as failed, without stale progress", async () => {
    worker.collectFor.set(ME, () => new Promise<never>(() => {}));
    await enable();
    const restarted = createCollector(db, worker, { now: () => clock, random: () => 0.5 });
    restarted.recoverInterrupted();
    expect(restarted.runs(10)[0]!.state).toMatchObject({ status: "failed", message: "服务重启，这次采集中断了" });
  });
});

describe("collecting through the alt pool", () => {
  const OTHER = "200";
  const enableAlt = (accountId = ME) => collector.setAuto(accountId, { enabled: true, via: "alt", intervalHours: 6, jitterPercent: 15, alignToDay: false });
  const protectedError = () => new WorkerRejected(502, "@me 是锁推账号，小号看不到它的列表。", "protected");

  beforeEach(() => {
    worker.logins = [altLogin("900", "spare")];
  });

  it("is the default and needs at least one usable alt login", async () => {
    worker.logins = [];
    await expectRejected(enableAlt(), "no-alt");
    worker.logins = [{ ...altLogin("900", "spare"), status: "invalid" }];
    await expectRejected(enableAlt(), "alt-invalid");
    worker.logins = [{ ...altLogin("900", "spare"), status: "invalid" }, altLogin("901", "spare2")];
    worker.collectFor.set(ME, fetched("2026-02-01T00:00:00.000Z", ["3", "2", "1"], ["5"]));
    expect((await enableAlt()).via).toBe("alt");
    await collector.settled();
    expect(worker.collectCalls).toEqual([{ accountId: ME, via: "alt" }]);
    expect(collector.runs(1)[0]).toMatchObject({ via: "alt", state: { status: "ok" } });
  });

  it("skips a scheduled run when the account has gone protected, and keeps the schedule", async () => {
    worker.collectFor.set(ME, fetched("2026-02-01T00:00:00.000Z", ["3", "2", "1"], ["5"]));
    await enableAlt();
    await collector.settled();
    collector.confirmTrial(ME);

    clock = new Date("2026-02-01T06:00:00.000Z");
    worker.collectFor.set(ME, () => {
      throw protectedError();
    });
    collector.tick();
    await collector.settled();
    expect(listSnapshots(db, ME)).toHaveLength(2); // 归档 + 确认的试跑，没有新写入
    expect(await autoOf()).toMatchObject({
      phase: { kind: "on", nextRunAt: "2026-02-01T12:00:00.000Z" },
      lastRun: { status: "skipped", message: expect.stringContaining("自己的 cookie") },
    });
    expect(collector.runs(1)[0]!.state).toMatchObject({ status: "skipped", written: false });
  });

  it("explains a trial that hit a protected account", async () => {
    worker.collectFor.set(ME, () => {
      throw protectedError();
    });
    await enableAlt();
    await collector.settled();
    expect((await autoOf()).phase).toMatchObject({ kind: "trial", trial: { status: "failed", message: expect.stringContaining("锁推") } });
  });

  it("switches pools while on, checking the new one first; the next run uses it", async () => {
    worker.collectFor.set(ME, fetched("2026-02-01T00:00:00.000Z", ["3", "2", "1"], ["5"]));
    await enableAlt();
    await collector.settled();
    collector.confirmTrial(ME);

    await expectRejected(collector.setAuto(ME, { enabled: true, via: "self", intervalHours: 6, jitterPercent: 15, alignToDay: false }), "no-login");
    expect((await autoOf()).via).toBe("alt");
    worker.logins.push(selfLogin(ME, "me"));
    expect(await collector.setAuto(ME, { enabled: true, via: "self", intervalHours: 6, jitterPercent: 15, alignToDay: false })).toMatchObject({ via: "self", phase: { kind: "on" } });

    clock = new Date("2026-02-01T06:00:00.000Z");
    worker.collectFor.set(ME, fetched("2026-02-01T06:00:00.000Z", ["3", "2", "1"], ["5"]));
    collector.tick();
    await collector.settled();
    expect(worker.collectCalls.at(-1)).toEqual({ accountId: ME, via: "self" });
  });

  it("keeps collecting through the alt pool when the account's own login is deleted", async () => {
    worker.logins.push(selfLogin(ME, "me"));
    worker.collectFor.set(ME, fetched("2026-02-01T00:00:00.000Z", ["3", "2", "1"], ["5"]));
    await enableAlt();
    await collector.settled();
    collector.confirmTrial(ME);
    await collector.deleteLogin(ME);
    expect((await autoOf()).phase).toMatchObject({ kind: "on" });
  });

  it("runs alt collections one at a time, showing the waiting one as queued", async () => {
    importSnapshot(db, { ...archive("2026-01-01T00:00:00.000Z", ["7"], []), account: { id: OTHER, username: "other", displayName: "Other" } }, "archive");
    let release!: () => void;
    worker.collectFor.set(ME, () => new Promise((r) => (release = () => r(fetched("2026-02-01T00:00:00.000Z", ["3", "2", "1"], ["5"])))));
    worker.collectFor.set(OTHER, { ...fetched("2026-02-01T00:00:00.000Z", ["7"], []), account: { id: OTHER, username: "other", displayName: "Other", followersCount: 1, friendsCount: 0 } });
    await enableAlt(ME);
    await enableAlt(OTHER);
    await Promise.resolve();
    expect(worker.collectCalls).toEqual([{ accountId: ME, via: "alt" }]);
    const waiting = collector.runs(10).find((r) => r.accountId === OTHER)!;
    expect(waiting.state).toMatchObject({ status: "running", queued: true });

    release();
    await collector.settled();
    expect(worker.collectCalls.map((c) => c.accountId)).toEqual([ME, OTHER]);
    expect(collector.runs(10).every((r) => r.state.status === "ok")).toBe(true);
  });

  it("does not hold up the alt queue after a failure", async () => {
    importSnapshot(db, { ...archive("2026-01-01T00:00:00.000Z", ["7"], []), account: { id: OTHER, username: "other", displayName: "Other" } }, "archive");
    worker.collectFor.set(ME, () => {
      throw new Error("boom");
    });
    worker.collectFor.set(OTHER, { ...fetched("2026-02-01T00:00:00.000Z", ["7"], []), account: { id: OTHER, username: "other", displayName: "Other", followersCount: 1, friendsCount: 0 } });
    await enableAlt(ME);
    await enableAlt(OTHER);
    await collector.settled();
    expect(collector.runs(10).map((r) => [r.accountId, r.state.status])).toEqual([
      [OTHER, "ok"],
      [ME, "failed"],
    ]);
  });
});

describe("a steady gap to the profile counts", () => {
  // 资料里一直多 7 个关注者（被封、停用的号计数里还算着，列表里不返回）。
  beforeEach(async () => {
    worker.logins = [selfLogin(ME, "me")];
    worker.collectFor.set(ME, fetched("2026-02-01T00:00:00.000Z", ["3", "2", "1"], ["5"], { followers: 10 }));
    await enable();
    await collector.settled();
    collector.confirmTrial(ME); // 下次：2026-02-01T06:00
  });

  it("is accepted on later runs and compared with the last written one", async () => {
    clock = new Date("2026-02-01T06:00:00.000Z");
    worker.collectFor.set(ME, fetched("2026-02-01T06:00:00.000Z", ["4", "3", "2", "1"], ["5"], { followers: 12 }));
    collector.tick();
    await collector.settled();
    expect(listSnapshots(db, ME)).toHaveLength(3);
    expect(collector.runs(1)[0]!.state).toMatchObject({ status: "ok", written: true, result: { follower: { previousGap: 7, complete: true } } });
  });

  it("still catches a gap that suddenly grows", async () => {
    clock = new Date("2026-02-01T06:00:00.000Z");
    worker.collectFor.set(ME, fetched("2026-02-01T06:00:00.000Z", ["3"], ["5"], { followers: 20 }));
    collector.tick();
    await collector.settled();
    expect(listSnapshots(db, ME)).toHaveLength(2);
    expect(collector.runs(1)[0]!.state).toMatchObject({ status: "failed", result: { follower: { previousGap: 7, complete: false } } });
  });
});

describe("tracking a public account by handle", () => {
  const SOMEONE = "1800000000000000001";
  const someone = { id: SOMEONE, username: "Someone", displayName: "Someone", avatarUrl: null, protected: false, description: "bio", descriptionLinks: [], verified: null, bannerUrl: null, location: "", joinedAt: null, followersCount: 0, followingCount: 0, postsCount: 0 };
  const theirList = (takenAt: string, followers: string[], following: string[]): CollectResult => ({
    ...fetched(takenAt, followers, following),
    account: { id: SOMEONE, username: "Someone", displayName: "Someone", followersCount: followers.length, friendsCount: following.length },
  });

  beforeEach(() => {
    worker.logins = [altLogin("900", "spare")];
    worker.known.set(SOMEONE, someone);
  });

  it("asks X when nothing is known locally, and keeps what it found", async () => {
    const preview = await collector.previewAccount("someone");
    expect(preview).toMatchObject({
      source: "x",
      followersCount: 311,
      friendsCount: 102,
      tracked: false,
      profile: { userId: SOMEONE, username: "Someone", description: "bio", status: "ok", seenAt: "2026-02-01T00:00:00.000Z" },
    });
    expect(accountExists(db, SOMEONE)).toBe(false); // 只存了资料，还没追踪
    expect(getProfile(db, SOMEONE)?.username).toBe("Someone");
    await expectRejected(collector.previewAccount("nobody"), "no-such-user");
    worker.down = true;
    await expect(collector.previewAccount("nobody")).rejects.toMatchObject({ status: 503 });
  });

  it("answers from local profiles first, unless asked to check X", async () => {
    saveProfiles(db, [someone], "2026-01-15T00:00:00.000Z"); // 比如采集时见过这个人
    expect(await collector.previewAccount("SOMEONE")).toMatchObject({
      source: "local",
      followersCount: null,
      profile: { userId: SOMEONE, seenAt: "2026-01-15T00:00:00.000Z" },
    });
    expect(worker.byHandleCalls).toEqual([]);
    expect(await collector.previewAccount("someone", true)).toMatchObject({ source: "x", profile: { seenAt: "2026-02-01T00:00:00.000Z" } });
    expect(worker.byHandleCalls).toEqual(["someone"]);
  });

  it("takes the most recently seen holder of a handle, and skips people gone from X", async () => {
    const OLD = "1800000000000000002";
    saveProfiles(db, [{ ...someone, id: OLD }], "2025-06-01T00:00:00.000Z"); // 以前用过这个 handle 的人
    saveProfiles(db, [someone], "2026-01-15T00:00:00.000Z");
    expect((await collector.previewAccount("someone")).profile.userId).toBe(SOMEONE);
    db.prepare("UPDATE profiles SET status = 'unavailable' WHERE user_id IN (?, ?)").run(OLD, SOMEONE);
    expect((await collector.previewAccount("someone")).source).toBe("x");
  });

  it("tracks a looked-up account on confirm from its stored profile, without asking X again", async () => {
    await expectRejected(() => collector.addAccount(SOMEONE), "not-looked-up");
    await collector.previewAccount("someone");
    const added = collector.addAccount(SOMEONE);
    expect(added).toEqual({ id: SOMEONE, username: "Someone", displayName: "Someone", addedAt: "2026-02-01T00:00:00.000Z", stoppedAt: null, snapshots: 0, lastTakenAt: null, followers: 0, following: 0, posts: { stored: 0, enabled: false } });
    expect(worker.byHandleCalls).toEqual(["someone"]);
    expect((await collector.previewAccount("someone")).tracked).toBe(true);
    await expectRejected(() => collector.addAccount(SOMEONE), "exists");
  });

  it("does not hand out a handle whose last known holder has moved on", async () => {
    const OLD = "1800000000000000002";
    saveProfiles(db, [{ ...someone, id: OLD }], "2025-06-01T00:00:00.000Z");
    saveProfiles(db, [someone], "2026-01-15T00:00:00.000Z");
    saveProfiles(db, [{ ...someone, username: "renamed" }], "2026-01-20T00:00:00.000Z");
    // OLD 更早就不用它了，SOMEONE 也改名了：不知道现在是谁的，去查 X。
    expect((await collector.previewAccount("someone")).source).toBe("x");
  });

  it("uses the first collection as the baseline", async () => {
    await collector.previewAccount("someone");
    collector.addAccount(SOMEONE);
    worker.collectFor.set(SOMEONE, theirList("2026-02-01T00:00:00.000Z", ["3", "2", "1"], ["5"]));
    await collector.setAuto(SOMEONE, { enabled: true, via: "alt", intervalHours: 6, jitterPercent: 15, alignToDay: false });
    await collector.settled();
    const auto = (await collector.overview()).autoCollect.find((a) => a.accountId === SOMEONE)!;
    expect(auto.phase).toMatchObject({ trial: { status: "ready", result: { previousTakenAt: null, follower: { fetched: 3, followed: 0, unfollowed: 0 } } } });
    collector.confirmTrial(SOMEONE);
    expect(listSnapshots(db, SOMEONE)).toEqual([expect.objectContaining({ baseline: true, source: "graphql", takenAt: "2026-02-01T00:00:00.000Z" })]);
  });

  it("deletes an account that has no snapshot yet, with its collection records", async () => {
    await collector.previewAccount("someone");
    collector.addAccount(SOMEONE);
    worker.collectFor.set(SOMEONE, () => {
      throw new Error("boom");
    });
    await collector.setAuto(SOMEONE, { enabled: true, via: "alt", intervalHours: 6, jitterPercent: 15, alignToDay: false });
    await collector.settled();
    collector.deleteAccount(SOMEONE);
    expect(accountExists(db, SOMEONE)).toBe(false);
    expect(db.prepare("SELECT COUNT(*) FROM collect_runs WHERE account_id = ?").pluck().get(SOMEONE)).toBe(0);
    expect(db.prepare("SELECT COUNT(*) FROM follow_settings WHERE account_id = ?").pluck().get(SOMEONE)).toBe(0);
    await expectRejected(() => collector.deleteAccount(SOMEONE), "not-found");
  });

  it("refuses to delete an account with snapshots, or one being collected", async () => {
    await expectRejected(() => collector.deleteAccount(ME), "has-snapshots");
    expect(accountExists(db, ME)).toBe(true);

    await collector.previewAccount("someone");
    collector.addAccount(SOMEONE);
    worker.collectFor.set(SOMEONE, () => new Promise<never>(() => {}));
    await collector.setAuto(SOMEONE, { enabled: true, via: "alt", intervalHours: 6, jitterPercent: 15, alignToDay: false });
    await expectRejected(() => collector.deleteAccount(SOMEONE), "busy");
  });
});

describe("stopping", () => {
  it("turns collection off, keeps the data, and can be resumed", async () => {
    worker.logins = [selfLogin(ME, "me")];
    worker.collectFor.set(ME, fetched("2026-02-01T00:00:00.000Z", ["3"], ["5"]));
    await enable();
    await collector.settled();
    collector.confirmTrial(ME);
    expect(collector.setTracking(ME, false)).toMatchObject({ stoppedAt: "2026-02-01T00:00:00.000Z", snapshots: 2 });
    expect((await autoOf()).phase).toEqual({ kind: "off" });
    clock = new Date("2026-03-01T00:00:00.000Z");
    collector.tick();
    await collector.settled();
    expect(listSnapshots(db, ME)).toHaveLength(2);
    await expectRejected(enable(), "stopped");
    // 再停一次不改原来的时间。
    expect(collector.setTracking(ME, false).stoppedAt).toBe("2026-02-01T00:00:00.000Z");

    expect(collector.setTracking(ME, true).stoppedAt).toBeNull();
    expect((await autoOf()).phase).toEqual({ kind: "off" });
  });

  it("resumes when the account is added again or a newer archive is imported", async () => {
    saveProfiles(db, fetched("2026-01-01T00:00:00.000Z", [], []).profiles, "2026-01-02T00:00:00.000Z");
    collector.setTracking(ME, false);
    expect((await collector.previewAccount("me")).tracked).toBe(false);
    expect(collector.addAccount(ME)).toMatchObject({ stoppedAt: null, snapshots: 1 });

    collector.setTracking(ME, false);
    importOrCheck(db, archive("2026-02-10T00:00:00.000Z", ["3"], ["5"]), "archive");
    expect(isTracked(db, ME)).toBe(true);
  });

  it("still writes a collection that was already running", async () => {
    worker.logins = [selfLogin(ME, "me")];
    worker.collectFor.set(ME, fetched("2026-02-01T00:00:00.000Z", ["3"], ["5"]));
    await enable();
    await collector.settled();
    collector.confirmTrial(ME);
    worker.collectFor.set(ME, fetched("2026-02-02T00:00:00.000Z", ["4", "3"], ["5"]));
    clock = new Date("2026-02-02T00:00:00.000Z");
    collector.tick();
    collector.setTracking(ME, false);
    await collector.settled();
    expect(listSnapshots(db, ME)).toHaveLength(3);
    expect(isTracked(db, ME)).toBe(false);
  });
});

describe("alignedRunAt", () => {
  it("picks the first whole-hour slot after half an interval, in the given zone", () => {
    // 上海 2026-02-01 08:00 采过；每 24 小时：过半个间隔是 20:00，下一个整点是次日 0 点 = 16:00Z。
    expect(alignedRunAt("2026-02-01T00:00:00.000Z", 24, 0, () => 0, "Asia/Shanghai")).toBe("2026-02-01T16:00:00.000Z");
    // 每 3 小时，上海 08:00 采过：过半个间隔是 09:30，下一个整点是 12:00 = 04:00Z（不是 09:00）。
    expect(alignedRunAt("2026-02-01T00:00:00.000Z", 3, 0, () => 0, "Asia/Shanghai")).toBe("2026-02-01T04:00:00.000Z");
  });

  it("counts slots on the wall clock across a daylight saving change", () => {
    // 纽约 2026-03-08 凌晨 2 点跳到 3 点。0 点（EST，05:00Z）采过，每 6 小时：下一个是当天 06:00 EDT = 10:00Z。
    expect(alignedRunAt("2026-03-08T05:00:00.000Z", 6, 0, () => 0, "America/New_York")).toBe("2026-03-08T10:00:00.000Z");
    // 每 24 小时：3 月 7 日 10:00 EST 采过，下一个是 3 月 8 日 0 点 EST = 05:00Z；再下一个是 3 月 9 日 0 点 EDT = 04:00Z。
    expect(alignedRunAt("2026-03-07T15:00:00.000Z", 24, 0, () => 0, "America/New_York")).toBe("2026-03-08T05:00:00.000Z");
    expect(alignedRunAt("2026-03-08T05:00:00.000Z", 24, 0, () => 0, "America/New_York")).toBe("2026-03-09T04:00:00.000Z");
  });
});
