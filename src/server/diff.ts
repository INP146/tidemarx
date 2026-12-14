/**
 * 拿一份新的完整列表和当前列表比对。两份列表都是越靠前越晚关注。
 *
 * 前提：X 的列表严格按关注时间排序（已用真实归档确认）。于是新列表一定是
 *   上面：这段时间里新关注、或取关后又关注的人（按关注时间排）
 *   下面：一直没动过的人，保持原来的相对顺序
 * 从最底下往上找“一直没动过”的最长一段：都是老 ID，并且越往上原来的名次越大（越晚关注）。
 * 这一段之上的老 ID 就是“取关后又关注”，这是在上述前提下数量最少的解释。
 * 位置没变的“取关后又关注”（例如最新的那个人）从列表上看不出来，只能漏掉。
 */
export interface ListDiff {
  /** 新关注的人，按从早到晚排列（写入时 seq 依次增大）。包含 refollowed。 */
  followed: string[];
  /** 不在新列表里的人。 */
  unfollowed: string[];
  /** 两次快照之间取关后又关注的人（也出现在 followed 里）。 */
  refollowed: string[];
}

export function diffLists(current: readonly string[], next: readonly string[]): ListDiff {
  // 原来的名次：越晚关注越大。
  const oldRank = new Map<string, number>();
  current.forEach((id, i) => oldRank.set(id, current.length - 1 - i));
  const nextSet = new Set(next);
  const unfollowed = current.filter((id) => !nextSet.has(id));

  let pos = next.length - 1;
  for (let lastRank = -1; pos >= 0; pos--) {
    const rank = oldRank.get(next[pos]!);
    if (rank === undefined || rank <= lastRank) break;
    lastRank = rank;
  }

  const followed: string[] = [];
  const refollowed: string[] = [];
  for (; pos >= 0; pos--) {
    const id = next[pos]!;
    followed.push(id);
    if (oldRank.has(id)) refollowed.push(id);
  }
  return { followed, unfollowed, refollowed };
}
