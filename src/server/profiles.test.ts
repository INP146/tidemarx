import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveAccount } from "./accounts";
import { type DB, openDatabase } from "./db";
import { createProfiles, type Profiles, REFRESH_MS, RETRY_MS, saveProfiles, searchPeople } from "./profiles";
import { FakeWorker } from "./worker/testing/fakeWorker";
import type { WorkerProfile } from "./worker/worker";

let db: DB;
let worker: FakeWorker;
let clock: Date;
let profiles: Profiles;

const p = (id: string, extra: Partial<WorkerProfile> = {}): WorkerProfile => ({
  id,
  username: `u${id}`,
  displayName: `U${id}`,
  avatarUrl: `https://pbs.twimg.com/profile_images/${id}_normal.jpg`,
  protected: false,
  description: "",
  descriptionLinks: [],
  verified: null,
  bannerUrl: null,
  location: "",
  joinedAt: "2020-01-02T00:00:00Z",
  followersCount: 5,
  followingCount: 6,
  postsCount: 7,
  ...extra,
});
const ids = (n: number, from = 1) => Array.from({ length: n }, (_, i) => String(from + i));
const later = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};

beforeEach(() => {
  db = openDatabase(":memory:");
  worker = new FakeWorker();
  clock = new Date("2026-02-01T00:00:00.000Z");
  profiles = createProfiles(db, worker, { now: () => clock });
});
afterEach(() => db.close());

describe("searchPeople", () => {
  const search = (q: string) => searchPeople(db, q, 0, 10).userIds;
  beforeEach(() => {
    saveProfiles(
      db,
      [
        p("1", { username: "tide", displayName: "One" }),
        p("2", { username: "Tide_Pool", displayName: "Two" }),
        p("3", { username: "three", displayName: "Tide watcher" }),
        p("4", { username: "low_tide", displayName: "潮汐观察" }),
        p("5", { username: "five", displayName: "Five", description: "about tides 100%" }),
        p("6", { username: "six", displayName: "Six" }),
      ],
      clock.toISOString(),
    );
  });

  it("ranks handles before names before bios, ignoring case", () => {
    expect(search("TIDE")).toEqual(["1", "2", "3", "4", "5"]);
    expect(search("@tide_pool")).toEqual(["2"]);
    expect(search(" https://x.com/tide?s=20 ")[0]).toBe("1");
    expect(search("潮汐")).toEqual(["4"]);
    expect(search("6")).toEqual(["6"]);
  });

  it("takes wildcards literally and finds nothing for an empty search", () => {
    expect(search("%")).toEqual(["5"]);
    expect(search("e_p")).toEqual(["2"]);
    expect(search("\\")).toEqual([]);
    expect(search(" @ ")).toEqual([]);
  });

  it("finds tracked accounts without a profile and puts them first among equals", () => {
    saveAccount(db, { id: "9", username: "zz_tide", displayName: "" });
    saveAccount(db, { id: "4", username: "low_tide", displayName: "" });
    expect(search("_tide")).toEqual(["4", "9"]);
    expect(searchPeople(db, "tide", 1, 2)).toEqual({ total: 6, userIds: ["2", "3"] });
  });
});

describe("profiles", () => {
  it("returns stored profiles without looking them up again", () => {
    const bio = {
      description: "bio https://t.co/abc",
      descriptionLinks: [{ shortUrl: "https://t.co/abc", url: "https://example.com/a", display: "example.com/a" }],
    };
    saveProfiles(db, [p("1", { protected: true, verified: "blue", bannerUrl: "https://pbs.twimg.com/profile_banners/1/1700000000", location: "Tokyo", ...bio })], "2026-01-31T00:00:00.000Z");
    const r = profiles.get(["1"]);
    expect(r).toEqual({
      profiles: {
        "1": {
          userId: "1",
          username: "u1",
          displayName: "U1",
          avatarUrl: "https://pbs.twimg.com/profile_images/1_normal.jpg",
          protected: true,
          ...bio,
          verified: "blue",
          bannerUrl: "https://pbs.twimg.com/profile_banners/1/1700000000",
          location: "Tokyo",
          joinedAt: "2020-01-02T00:00:00.000Z",
          followersCount: 5,
          followingCount: 6,
          postsCount: 7,
          status: "ok",
          seenAt: "2026-01-31T00:00:00.000Z",
          checkedAt: "2026-01-31T00:00:00.000Z",
        },
      },
      pending: [],
    });
    expect(worker.lookupCalls).toEqual([]);
  });

  it("queues missing ones, looks them up in batches, and records who X does not have", async () => {
    for (const id of ids(12)) if (id !== "5") worker.known.set(id, p(id));
    const first = profiles.get([...ids(12), "1"]);
    expect(first.pending).toEqual(ids(12));
    await profiles.settled();
    expect(worker.lookupCalls).toEqual([ids(10), ids(2, 11)]);

    const second = profiles.get(ids(12));
    expect(second.pending).toEqual([]);
    expect(Object.keys(second.profiles)).toHaveLength(12);
    expect(second.profiles["5"]).toMatchObject({ status: "unavailable", username: null });
    expect(second.profiles["12"]).toMatchObject({ status: "ok", username: "u12" });
  });

  it("keeps the last known profile when someone disappears", async () => {
    saveProfiles(db, [p("1")], "2026-01-01T00:00:00.000Z");
    later(REFRESH_MS);
    profiles.get(["1"]);
    await profiles.settled();
    expect(profiles.get(["1"]).profiles["1"]).toMatchObject({ status: "unavailable", username: "u1", seenAt: "2026-01-01T00:00:00.000Z" });
  });

  it("refreshes only profiles that are old", async () => {
    saveProfiles(db, [p("1"), p("2")], clock.toISOString());
    later(REFRESH_MS - 1000);
    saveProfiles(db, [p("2")], clock.toISOString());
    later(2000);
    expect(profiles.get(["1", "2"]).pending).toEqual(["1"]);
  });

  it("fills in what older versions did not store, only for the person page and only once", async () => {
    const at = clock.toISOString();
    saveProfiles(db, [p("1"), p("2"), p("3")], at);
    db.prepare("UPDATE profiles SET followers_count = NULL WHERE user_id IN ('1', '2')").run(); // 从 0.1.2 升级来的
    expect(profiles.get(["1", "2"]).pending).toEqual([]);

    worker.known.set("1", p("1", { location: "Tokyo" }));
    expect(profiles.get(["1", "3"], true).pending).toEqual(["1"]);
    await profiles.settled();
    expect(profiles.get(["1"], true)).toMatchObject({ profiles: { "1": { location: "Tokyo", followersCount: 5 } }, pending: [] });

    // X 上已经没有的人补不上，查过一次就不再查。
    expect(profiles.get(["2"], true).pending).toEqual(["2"]);
    await profiles.settled();
    expect(profiles.get(["2"], true)).toMatchObject({ profiles: { "2": { status: "unavailable" } }, pending: [] });
  });

  it("backs off when every lookup account is limited, then tries again later", async () => {
    worker.limited = true;
    expect(profiles.get(ids(15)).pending).toEqual(ids(15));
    await profiles.settled();
    expect(worker.lookupCalls).toEqual([ids(10)]); // 第一批就被挡回来，剩下的不再试
    expect(profiles.get(ids(15)).pending).toEqual([]);
    await profiles.settled();
    expect(worker.lookupCalls).toHaveLength(1);

    later(RETRY_MS + 1);
    worker.limited = false;
    worker.known.set("1", p("1"));
    expect(profiles.get(["1"]).pending).toEqual(["1"]);
    await profiles.settled();
    expect(profiles.get(["1"]).profiles["1"]).toMatchObject({ status: "ok" });
  });

  it("backs off while the worker is down", async () => {
    worker.down = true;
    profiles.get(["1", "2"]);
    await profiles.settled();
    expect(profiles.get(["1", "2"]).pending).toEqual([]);
  });

  it("runs one batch at a time even when asked again meanwhile", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const original = worker.lookupUsers.bind(worker);
    let inFlight = 0;
    let maxInFlight = 0;
    worker.lookupUsers = async (batch) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await gate;
      inFlight--;
      return original(batch);
    };
    profiles.get(["1"]);
    profiles.get(["2"]);
    profiles.get(["1", "3"]);
    release();
    await profiles.settled();
    expect(maxInFlight).toBe(1);
    expect(worker.lookupCalls.flat().toSorted()).toEqual(["1", "2", "3"]);
  });
});
