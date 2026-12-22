import { afterEach, beforeEach, expect, it } from "vitest";
import { type DB, openDatabase } from "./db";
import { handleHistory, handleObserver, handleOwner, handleTakenOver } from "./handles";

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
});
afterEach(() => db.close());

const at = (d: number) => `2026-01-0${d}T00:00:00.000Z`;
const see = (userId: string, username: string, d: number) => handleObserver(db)(userId, username, at(d));
/** 从旧到新：[handle, 第一次看到是几号, 最后一次是几号]。 */
const history = (userId: string) => handleHistory(db, userId).toReversed().map((h) => [h.username, new Date(h.firstSeenAt).getUTCDate(), new Date(h.lastSeenAt).getUTCDate()]);

it("extends the same handle and starts a new stretch on a rename", () => {
  see("1", "alice", 1);
  see("1", "alice", 3);
  see("1", "alice_new", 5);
  // 旧的一段停在真的看到的那天，不是发现改名的那天。
  expect(history("1")).toEqual([["alice", 1, 3], ["alice_new", 5, 5]]);
  see("1", "alice", 7); // 又改回来，另起一段
  expect(history("1")).toEqual([["alice", 1, 3], ["alice_new", 5, 5], ["alice", 7, 7]]);
});

it("treats a change of letter case as the same handle", () => {
  see("1", "alice", 1);
  see("1", "Alice", 3);
  expect(history("1")).toEqual([["Alice", 1, 3]]);
});

it("gives the same history in whatever order the sightings arrive", () => {
  const sightings: [string, number][] = [["a", 1], ["a", 2], ["b", 4], ["b", 5], ["c", 7]];
  const orders = [[0, 1, 2, 3, 4], [4, 3, 2, 1, 0], [2, 0, 4, 1, 3], [3, 1, 4, 0, 2]];
  orders.forEach((order, i) => {
    for (const k of order) see(String(i), ...sightings[k]!);
    expect(history(String(i)), order.join()).toEqual([["a", 1, 2], ["b", 4, 5], ["c", 7, 7]]);
  });
});

it("splits a stretch when an older sighting shows another handle in between", () => {
  see("1", "a", 1);
  see("1", "a", 5);
  see("1", "b", 3);
  expect(history("1")).toEqual([["a", 1, 1], ["b", 3, 3], ["a", 5, 5]]);
  see("1", "z", 5); // 同一时刻的另一种说法：留着先记下的
  expect(history("1")).toEqual([["a", 1, 1], ["b", 3, 3], ["a", 5, 5]]);
});

it("knows who holds a handle now, and when that is no longer known", () => {
  see("1", "alice", 1);
  expect(handleOwner(db, "ALICE")).toBe("1");
  see("2", "Alice", 3);
  expect(handleOwner(db, "alice")).toBe("2");
  expect([handleTakenOver(db, "1"), handleTakenOver(db, "2")]).toEqual([true, false]);
  see("1", "alice_new", 4);
  expect(handleTakenOver(db, "1")).toBe(false); // 看到新名字了
  see("2", "bob", 5);
  expect(handleOwner(db, "alice")).toBeUndefined();
  expect(handleOwner(db, "nobody")).toBeUndefined();
});
