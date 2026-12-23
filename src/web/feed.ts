import { useCallback, useEffect, useRef, useState } from "react";
import type { FeedItem, FeedPage } from "../shared/api";
import { errorMessage, getJson } from "./api";
import { historyEntry } from "./history";

// 一直往下加载的时间线。点进一条帖子再返回时，已经加载的都还在，才回得到原来的滚动位置（history.ts 的 restoreScroll）。
// 没用 TanStack Query：它按内容缓存、自己决定何时重取；这里要的是按浏览器历史的那一条记：后退、前进、切回看过的标签用旧的，重新点进来就取新的。

interface Loaded {
  items: FeedItem[];
  /** 下一页的游标；null = 到底了，undefined = 一页都还没拿到。 */
  next: string | null | undefined;
  /** 一共多少条，只有搜索给。 */
  total?: number;
}

const MAX_REMEMBERED = 20;
const remembered = new Map<string, Loaded>();
function remember(key: string, value: Loaded) {
  remembered.delete(key);
  remembered.set(key, value);
  if (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value!);
}

/** path 变了要换一个组件（用 key），不在同一个里切换。 */
export function useFeed(path: string) {
  const [key] = useState(() => `${historyEntry().index} ${path}`);
  const [feed, setFeed] = useState<Loaded>(() => (historyEntry().returned && remembered.get(key)) || { items: [], next: undefined });
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const live = useRef(true);
  const { next } = feed;

  const loadMore = useCallback(async () => {
    if (busy.current || next === null) return;
    busy.current = true;
    setError(null);
    try {
      const page = await getJson<FeedPage>(`${path}${next ? `&before=${encodeURIComponent(next)}` : ""}`);
      if (live.current) setFeed((f) => ({ items: [...f.items, ...page.items], next: page.next, total: page.total }));
    } catch (e) {
      if (live.current) setError(errorMessage(e));
    } finally {
      busy.current = false;
    }
  }, [path, next]);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    if (feed.next === undefined) void loadMore();
    else remember(key, feed);
    // 只在第一次和拿到新一页时跑；出错后由用户点重试。
  }, [key, feed]);

  return { items: feed.items, total: feed.total, loading: feed.next === undefined, more: typeof next === "string", error, loadMore };
}
