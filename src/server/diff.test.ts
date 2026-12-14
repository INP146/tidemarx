import { describe, expect, it } from "vitest";
import { diffLists } from "./diff";

// 列表都是越靠前越晚关注。
describe("diffLists", () => {
  it("treats everything as followed when there is no history (baseline)", () => {
    expect(diffLists([], ["c", "b", "a"])).toEqual({
      followed: ["a", "b", "c"], // 从早到晚
      unfollowed: [],
      refollowed: [],
    });
  });

  it("finds new follows on top and unfollows anywhere", () => {
    const d = diffLists(["d", "c", "b", "a"], ["f", "e", "d", "b"]);
    expect(d.followed).toEqual(["e", "f"]);
    expect(d.unfollowed).toEqual(["c", "a"]);
    expect(d.refollowed).toEqual([]);
  });

  it("reports no changes for an identical list", () => {
    expect(diffLists(["b", "a"], ["b", "a"])).toEqual({ followed: [], unfollowed: [], refollowed: [] });
  });

  it("detects someone who unfollowed and followed again (moved to the top)", () => {
    const d = diffLists(["c", "b", "a"], ["a", "c", "b"]);
    expect(d.refollowed).toEqual(["a"]);
    expect(d.followed).toEqual(["a"]);
    expect(d.unfollowed).toEqual([]);
  });

  it("prefers the person who moved up when two simply swap", () => {
    expect(diffLists(["b", "a"], ["a", "b"]).refollowed).toEqual(["a"]);
  });

  it("orders several refollows and new follows by their new position", () => {
    const d = diffLists(["c", "b", "a"], ["x", "a", "b", "c"]);
    // 稳定的只能留一个：留最下面的 c，a、b 被挪到上面。
    expect(d.refollowed).toEqual(["b", "a"]);
    expect(d.followed).toEqual(["b", "a", "x"]);
  });

  it("cannot see a refollow of the newest person (order unchanged)", () => {
    expect(diffLists(["b", "a"], ["b", "a"]).refollowed).toEqual([]);
  });

  it("explains a new id in the middle as follow, then refollow of those above it", () => {
    const d = diffLists(["c", "b", "a"], ["c", "x", "b", "a"]);
    expect(d.followed).toEqual(["x", "c"]);
    expect(d.refollowed).toEqual(["c"]);
  });

  it("explains two successive refollows without contradiction", () => {
    // [C,B,A] → A 取关又关注 → [A,C,B] → C 取关又关注 → [C,A,B]
    const d = diffLists(["c", "b", "a"], ["c", "a", "b"]);
    expect(d.refollowed.sort()).toEqual(["a", "c"]);
    expect(d.followed).toEqual(["a", "c"]);
  });
});
