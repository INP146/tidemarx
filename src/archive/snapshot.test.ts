import { describe, expect, it } from "vitest";
import { ArchiveError } from "./errors";
import { readSnapshot } from "./snapshot";
import { fakeArchive, filesFrom } from "./testing/fakeArchive";

const read = (map: Map<string, string>) => readSnapshot(filesFrom(map));

async function expectArchiveError(map: Map<string, string>, code: ArchiveError["code"], message?: RegExp) {
  const err = await read(map).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ArchiveError);
  expect((err as ArchiveError).code).toBe(code);
  if (message) expect((err as ArchiveError).message).toMatch(message);
}

describe("readSnapshot", () => {
  it("reads account, time and both lists in file order", async () => {
    const snap = await read(fakeArchive());
    expect(snap).toEqual({
      account: { id: "10000000", username: "somebody", displayName: "Some Body" },
      takenAt: "2026-10-30T20:37:33.087Z",
      followers: ["1800000000000000001", "1700000000000000002", "50000005"],
      following: ["1600000000000000003", "1300000000000000004"],
    });
  });

  it("keeps ids beyond 2^53 exact", async () => {
    const snap = await read(fakeArchive({ followers: ["9007199254740993"] }));
    expect(snap.followers).toEqual(["9007199254740993"]);
  });

  it("joins multiple parts in manifest order", async () => {
    const followers = ["5", "4", "3", "2", "1"];
    const map = fakeArchive({ followers, partSize: 2 });
    expect([...map.keys()]).toContain("data/follower-part2.js");
    expect((await read(map)).followers).toEqual(followers);
  });

  it("accepts empty lists", async () => {
    const snap = await read(fakeArchive({ followers: [], following: [] }));
    expect(snap.followers).toEqual([]);
    expect(snap.following).toEqual([]);
  });

  it("tolerates a trailing semicolon and BOM", async () => {
    const map = fakeArchive();
    map.set("data/follower.js", `﻿${map.get("data/follower.js")};\n`);
    expect((await read(map)).followers).toHaveLength(3);
  });
});

describe("rejects", () => {
  it("a zip without manifest", async () => {
    await expectArchiveError(new Map(), "not-an-archive");
  });

  it("partial archives", async () => {
    await expectArchiveError(fakeArchive({ isPartialArchive: true }), "partial-archive");
  });

  it("a file listed in the manifest but missing", async () => {
    const map = fakeArchive();
    map.delete("data/following.js");
    await expectArchiveError(map, "missing-file", /data\/following\.js/);
  });

  it("files reformatted by an editor (not strict JSON)", async () => {
    const map = fakeArchive();
    map.set("data/follower.js", 'window.YTD.follower.part0 = [\n  {\n    follower: { accountId: "1" },\n  },\n];');
    await expectArchiveError(map, "bad-format", /格式化/);
  });

  it("a file whose variable name does not match the manifest", async () => {
    const map = fakeArchive();
    map.set("data/follower.js", map.get("data/follower.js")!.replace("YTD.follower.part0", "YTD.follower.part1"));
    await expectArchiveError(map, "bad-format", /YTD\.follower\.part1/);
  });

  it("anything that is not an assignment, without executing it", async () => {
    const map = fakeArchive();
    map.set("data/follower.js", 'globalThis.pwned = true; window.YTD.follower.part0 = []');
    await expectArchiveError(map, "bad-format");
    expect((globalThis as Record<string, unknown>).pwned).toBeUndefined();
  });

  it("count differing from the manifest", async () => {
    const map = fakeArchive();
    map.set("data/manifest.js", map.get("data/manifest.js")!.replace('"count" : "3"', '"count" : "4"'));
    await expectArchiveError(map, "count-mismatch", /3 条.*4 条/);
  });

  it("malformed or numeric ids", async () => {
    const map = fakeArchive();
    map.set("data/follower.js", map.get("data/follower.js")!.replace('"accountId" : "50000005"', '"accountId" : 50000005'));
    await expectArchiveError(map, "bad-format", /第 3 条/);
  });

  it("the same id twice in one list", async () => {
    await expectArchiveError(fakeArchive({ followers: ["2", "1", "2"] }), "duplicate-id", /\b2\b/);
  });

  it("a manifest missing required fields", async () => {
    const map = fakeArchive();
    map.set("data/manifest.js", map.get("data/manifest.js")!.replace('"generationDate"', '"generatedOn"'));
    await expectArchiveError(map, "bad-format", /generationDate/);
  });
});
