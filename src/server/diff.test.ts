import { describe, expect, it } from "vitest";
import { diffLists } from "./diff";

// 列表都是越靠前越晚关注。
describe("diffLists", () => {
  it("treats everything as followed when there is no history (baseline)", () => {
    expect(diffLists([], ["c", "b", "a"])).toEqual({
      followed: ["a", "b", "c"], // 从早到晚
      unfollowed: [],
    });
  });

  it("finds new follows and unfollows anywhere in the list", () => {
    const d = diffLists(["d", "c", "b", "a"], ["f", "e", "d", "b"]);
    expect(d.followed).toEqual(["e", "f"]);
    expect(d.unfollowed).toEqual(["c", "a"]);
  });

  it("reports no changes for an identical list", () => {
    expect(diffLists(["b", "a"], ["b", "a"])).toEqual({ followed: [], unfollowed: [] });
  });

  it("ignores positions: people who moved are not changes", () => {
    expect(diffLists(["c", "b", "a"], ["a", "c", "b"])).toEqual({ followed: [], unfollowed: [] });
    // 中间少了一个、多了一个，其余的人位置怎么变都不算变化。
    expect(diffLists(["d", "c", "b", "a"], ["b", "x", "d", "a"])).toEqual({ followed: ["x"], unfollowed: ["c"] });
  });

  it("keeps the new list's order among new follows, a new id in the middle included", () => {
    expect(diffLists(["c", "b", "a"], ["y", "c", "x", "b", "a"]).followed).toEqual(["x", "y"]);
  });
});
