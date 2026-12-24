import { afterEach, beforeEach, expect, it } from "vitest";
import { type CollectVia, DEFAULT_POST_GROUP } from "../../shared/collector";
import { saveAccount } from "../accounts";
import { type Collector, createCollector } from "../collector";
import { type DB, openDatabase } from "../db";
import { altLogin, FakeWorker, selfLogin } from "../worker/testing/fakeWorker";
import { type TimelineResult, WorkerRejected } from "../worker/worker";

// 分组怎么轮（docs/posts.md「同步分组」）。random 取中间值，间隔不浮动。

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse("2026-02-01T00:00:00.000Z");
const acc = (n: number) => `18000000000000000${String(n).padStart(2, "0")}`;
const empty: TimelineResult = { page: null, cursor: null, retryAt: null };

let db: DB;
let worker: FakeWorker;
let clock: number;
let collector: Collector;

beforeEach(() => {
  db = openDatabase(":memory:");
  worker = new FakeWorker();
  worker.logins = [altLogin("900", "spare")];
  clock = START;
  collector = createCollector(db, worker, { now: () => new Date(clock), random: () => 0.5 });
});
afterEach(() => db.close());

const join = async (n: number, groupId: number | null = DEFAULT_POST_GROUP, via: CollectVia = "alt") => {
  if (!db.prepare("SELECT 1 FROM accounts WHERE account_id = ?").get(acc(n))) saveAccount(db, acc(n), new Date(clock).toISOString());
  if (!worker.timelineFor.has(acc(n))) worker.timelineFor.set(acc(n), () => empty);
  await collector.setPosts(acc(n), { groupId, via, originals: true, replies: true, reposts: true, media: true });
  await collector.settled();
};
/** 直接放进分组，不触发加入时的那一次。 */
const put = (n: number, groupId = DEFAULT_POST_GROUP) => {
  saveAccount(db, acc(n), new Date(clock).toISOString());
  worker.timelineFor.set(acc(n), () => empty);
  db.prepare("INSERT INTO post_settings (account_id, originals, replies, reposts, media, group_id) VALUES (?, 1, 1, 1, 1, ?)").run(acc(n), groupId);
};
/** 每分钟 tick 一次，返回这段时间里开始的同步：[第几分钟, 第几个账号]。 */
const pass = async (ms: number): Promise<[number, number][]> => {
  const from = clock;
  const before = collector.countRuns();
  for (let t = MINUTE; t <= ms; t += MINUTE) {
    clock = from + t;
    collector.tick();
    await collector.settled();
  }
  const added = collector.countRuns() - before;
  return collector
    .runs(Math.max(1, added))
    .slice(0, added)
    .reverse()
    .map((r) => [(Date.parse(r.startedAt) - from) / MINUTE, Number(r.accountId.slice(-2))]);
};
const group = (name: string, intervalHours: 1 | 3 | 6 | 12 | 24) => collector.postGroups.create({ name, intervalHours }).id;
const groupOf = (n: number) => db.prepare("SELECT group_id FROM post_settings WHERE account_id = ?").pluck().get(acc(n));

it("spreads a group evenly over its interval and keeps going round", async () => {
  for (const n of [1, 2, 3]) await join(n);
  // 三个都马上有了第一次；之后每 6 ÷ 3 = 2 小时一个。
  expect(collector.countRuns()).toBe(3);
  expect(await pass(12 * HOUR)).toEqual([[120, 1], [240, 2], [360, 3], [480, 1], [600, 2], [720, 3]]);
});

it("starts accounts that were never synced one a minute, ahead of the rest", async () => {
  await join(1);
  for (const n of [2, 3, 4]) put(n);
  expect(await pass(10 * MINUTE)).toEqual([[1, 2], [2, 3], [3, 4]]);
  // 然后回到平常的间隔：6 ÷ 4 = 1.5 小时。
  expect(await pass(83 * MINUTE)).toEqual([[83, 1]]);
});

it("runs each group at its own pace", async () => {
  const fast = group("勤", 1);
  await join(1);
  await join(2, fast);
  const runs = await pass(6 * HOUR);
  expect(runs.filter(([, n]) => n === 2).map(([m]) => m)).toEqual([60, 120, 180, 240, 300, 360]);
  expect(runs.filter(([, n]) => n === 1).map(([m]) => m)).toEqual([360]);
});

it("brings the next one forward when an account joins", async () => {
  await join(1);
  clock += HOUR;
  await join(2);
  // 1 原来要等到第 6 小时，现在两个账号，隔 3 小时一个。
  expect(await pass(3 * HOUR)).toEqual([[180, 1]]);
});

it("keeps what was synced when an account changes group", async () => {
  const fast = group("勤", 1);
  await join(1);
  await join(2, fast);
  clock += 10 * MINUTE;
  await join(1, fast);
  expect(collector.countRuns()).toBe(2); // 换组不重新开始
  expect((await pass(HOUR)).map(([, n]) => n)).toEqual([1, 2]);
});

it("does not catch up after being off", async () => {
  for (const n of [1, 2, 3]) await join(n);
  clock += 48 * HOUR;
  expect(await pass(2 * HOUR)).toEqual([[1, 1]]);
});

it("waits while the pool is rate limited, instead of piling up", async () => {
  for (const n of [1, 2]) await join(n);
  worker.timelineFor.set(acc(1), () => ({ page: null, cursor: null, retryAt: new Date(START + 10 * HOUR).toISOString() }));
  expect(await pass(9 * HOUR)).toEqual([[180, 1]]);
  worker.timelineFor.set(acc(1), () => empty);
  // 第 60 分钟限流解除，1 做完；下一分钟轮到 2。
  expect(await pass(2 * HOUR)).toEqual([[61, 2]]);
});

it("is not held up by an account that keeps failing, nor by one that uses its own login", async () => {
  worker.logins.push(selfLogin(acc(3), "own"));
  for (const n of [1, 2]) await join(n);
  await join(3, DEFAULT_POST_GROUP, "self");
  worker.timelineFor.set(acc(1), () => {
    throw new WorkerRejected(502, "X 返回了错误");
  });
  worker.timelineFor.set(acc(3), () => ({ page: null, cursor: null, retryAt: new Date(START + 100 * HOUR).toISOString() }));
  // 1 失败后排到最后，不会一直在最前面；3 还在等，跳过它。
  expect(await pass(12 * HOUR)).toEqual([[120, 1], [240, 2], [360, 3], [480, 1], [600, 2], [720, 1]]);
});

it("counts a manual sync, so the account goes to the back", async () => {
  for (const n of [1, 2]) await join(n);
  clock += HOUR;
  collector.syncPosts(acc(1), false);
  await collector.settled();
  expect((await pass(5 * HOUR)).map(([, n]) => n)).toEqual([2, 1]);
});

it("rejects a group that does not exist", async () => {
  await expect(join(1, 99)).rejects.toMatchObject({ code: "no-such-group" });
});

it("assigns many accounts at once, each on its own, and syncs them one by one", async () => {
  const fast = group("勤", 1);
  for (const n of [1, 2, 3, 4]) saveAccount(db, acc(n), new Date(clock).toISOString());
  for (const n of [1, 2]) worker.timelineFor.set(acc(n), () => empty);
  collector.setTracking(acc(3), false);
  // 4 设成用它自己的号，但还没有添加。
  await collector.setPosts(acc(4), { groupId: null, via: "self", originals: true, replies: false, reposts: true, media: true });
  const { failed } = await collector.assignPosts([acc(1), acc(2), acc(3), acc(4), acc(9)], fast);
  await collector.settled();
  expect(failed.map((f) => f.accountId)).toEqual([acc(3), acc(4), acc(9)]);
  expect(failed[1]!.message).toContain("采集账号");
  expect([1, 2, 4].map(groupOf)).toEqual([fast, fast, null]);
  expect(collector.countRuns()).toBe(1); // 不一下子全开始
  expect(await pass(MINUTE)).toEqual([[1, 2]]);

  await collector.assignPosts([acc(1)], null);
  expect(groupOf(1)).toBeNull();
  await expect(collector.assignPosts([acc(1)], 99)).rejects.toMatchObject({ code: "no-such-group" });
});

it("keeps what an account stores and which login it uses when it is assigned", async () => {
  await join(1);
  await collector.setPosts(acc(1), { groupId: null, via: "alt", originals: true, replies: false, reposts: false, media: false });
  await collector.assignPosts([acc(1)], DEFAULT_POST_GROUP);
  await collector.settled();
  expect((await collector.overview()).posts[0]).toMatchObject({ groupId: DEFAULT_POST_GROUP, replies: false, reposts: false, media: false });
});

it("reports every account when no alt can be used", async () => {
  worker.logins = [];
  for (const n of [1, 2]) saveAccount(db, acc(n), new Date(clock).toISOString());
  expect((await collector.assignPosts([acc(1), acc(2)], DEFAULT_POST_GROUP)).failed).toHaveLength(2);
});

it("moves accounts back to the default group when theirs is deleted", async () => {
  const fast = group("勤", 1);
  await join(1, fast);
  collector.postGroups.remove(fast);
  expect(groupOf(1)).toBe(DEFAULT_POST_GROUP);
  expect(() => collector.postGroups.remove(DEFAULT_POST_GROUP)).toThrow("不能删");
});

it("keeps names unique and applies a shorter interval right away", async () => {
  const slow = group("慢", 24);
  expect(() => group("慢", 6)).toThrow("已经有");
  await join(1, slow);
  expect(collector.postGroups.update(slow, { name: "慢", intervalHours: 3 })).toMatchObject({ name: "慢", intervalHours: 3 });
  expect(() => collector.postGroups.update(slow, { name: "默认分组", intervalHours: 3 })).toThrow("已经有");
  expect(await pass(3 * HOUR)).toEqual([[180, 1]]);
});

it("tells how many wait for a first sync, and when a group falls behind", async () => {
  const mine = () => collector.postGroups.list()[0];
  await join(1);
  put(2);
  expect(mine()).toMatchObject({ accounts: 2, neverSynced: 1, overdueHours: null });
  clock += 7 * HOUR;
  expect(mine()).toMatchObject({ overdueHours: null }); // 随机浮动的范围内
  clock += 2 * HOUR;
  expect(mine()).toMatchObject({ overdueHours: 9 });
});

// ---- 这一轮到哪了 ----

const progress = (groupId = DEFAULT_POST_GROUP) => collector.postGroups.progress().find((g) => g.id === groupId)!;
/** 这一轮每个账号的情况，按给出的先后：[第几个账号, 情况]。 */
const members = (groupId?: number) => progress(groupId).members.map((m) => [Number(m.accountId.slice(-2)), m.state]);
const isoAt = (ms: number) => new Date(START + ms).toISOString();

it("counts a round as everyone in the group having been synced once", async () => {
  for (const n of [1, 2, 3]) await join(n);
  expect(members()).toEqual([[1, "ok"], [2, "ok"], [3, "ok"]]);
  expect(progress()).toMatchObject({ round: { startedAt: isoAt(0), endsAt: null }, next: { accountId: acc(1), at: isoAt(2 * HOUR) } });
  // 每 2 小时一个：轮到 1 时新的一轮开始。
  await pass(2 * HOUR);
  expect(progress()).toMatchObject({
    round: { startedAt: isoAt(2 * HOUR), endsAt: isoAt(6 * HOUR) },
    members: [
      { accountId: acc(1), state: "ok", at: isoAt(2 * HOUR) },
      { accountId: acc(2), state: "remaining", at: isoAt(4 * HOUR) },
      { accountId: acc(3), state: "remaining", at: isoAt(6 * HOUR) },
    ],
    next: { accountId: acc(2), at: isoAt(4 * HOUR) },
  });
  await pass(4 * HOUR);
  expect(members()).toEqual([[1, "ok"], [2, "ok"], [3, "ok"]]);
  await pass(2 * HOUR);
  expect(members()).toEqual([[1, "ok"], [2, "remaining"], [3, "remaining"]]);

  // 重启后从记录里算出同样的。
  const before = progress();
  collector = createCollector(db, worker, { now: () => new Date(clock), random: () => 0.5 });
  expect(progress()).toEqual(before);
});

it("does not start a new round for a manual sync, but counts it", async () => {
  for (const n of [1, 2, 3]) await join(n);
  await pass(2 * HOUR); // 新的一轮：1 做完了
  clock += MINUTE;
  collector.syncPosts(acc(1), false); // 这一轮已经做过的
  collector.syncPosts(acc(3), false); // 还没轮到的
  await collector.settled();
  expect(progress().round.startedAt).toBe(isoAt(2 * HOUR));
  expect(members()).toEqual([[1, "ok"], [3, "ok"], [2, "remaining"]]);
  expect(progress().next?.accountId).toBe(acc(2));
});

it("shows failures, skips and what is still running apart from what is left", async () => {
  for (const n of [1, 2, 3, 4]) put(n);
  expect(progress()).toMatchObject({ round: { startedAt: null }, neverSynced: 4 });
  // 从没同步过的每分钟一个。
  expect(progress().members.map((m) => [m.state, m.at])).toEqual([0, 1, 2, 3].map((m) => ["remaining", isoAt(m * MINUTE)]));
  worker.timelineFor.set(acc(1), () => { throw new WorkerRejected(404, "没有这个账号"); });
  worker.timelineFor.set(acc(2), () => { throw new WorkerRejected(403, "锁推了，", "protected"); });
  worker.timelineFor.set(acc(3), () => ({ ...empty, retryAt: isoAt(20 * MINUTE) }));
  await pass(4 * MINUTE);
  expect(members()).toEqual([[1, "failed"], [2, "skipped"], [3, "running"], [4, "remaining"]]);
  expect(progress()).toMatchObject({ waitingForPrevious: true, next: { accountId: acc(4) } });
});

it("keeps rounds of different groups apart, and puts a newcomer into the round that is on", async () => {
  const fast = group("勤", 1);
  for (const n of [1, 2]) await join(n);
  await join(3, fast);
  await pass(3 * HOUR);
  expect(members()).toEqual([[1, "ok"], [2, "remaining"]]);
  expect(members(fast)).toEqual([[3, "ok"]]);
  put(4);
  expect(members()).toEqual([[1, "ok"], [4, "remaining"], [2, "remaining"]]);
});
