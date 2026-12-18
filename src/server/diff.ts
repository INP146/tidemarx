/**
 * 拿一份新的完整列表和当前列表比对，只看谁在谁不在，不看位置（规则见 docs/architecture.md「比对算法」）。
 * 两份列表都是越靠前越晚关注。
 */
export interface ListDiff {
  /** 新列表里有、当前列表里没有的人，按从早到晚排列（写入时 seq 依次增大）。 */
  followed: string[];
  /** 当前列表里有、新列表里没有的人。 */
  unfollowed: string[];
}

export function diffLists(current: readonly string[], next: readonly string[]): ListDiff {
  const currentSet = new Set(current);
  const nextSet = new Set(next);
  return {
    followed: next.filter((id) => !currentSet.has(id)).reverse(),
    unfollowed: current.filter((id) => !nextSet.has(id)),
  };
}
