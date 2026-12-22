import { useSearchParams } from "wouter";
/**
 * 给浏览器历史的每一条记下它在本站里的序号（存在 history.state 里，刷新后还在）：
 * 第一次打开的那条是 0，站内每 push 一次加 1，replace 沿用当前的序号，后退、前进时读回那条自己的序号。
 * 返回按钮靠它判断“上一页是不是本站的”：是就后退，回到来时的页面；
 * 不是（直接打开、从外面的链接进来）就去页面给的默认去处。
 *
 * 每条历史离开时（push 出新的一条、或者后退前进离开它）记下内容区滚到的位置，
 * 后退、前进回到它时由外壳恢复（见 restoreScroll）。位置只记在内存里，刷新后不恢复。
 *
 * 在 pushState / replaceState 上加序号，而不是换页后再补：wouter 的 navigate、Redirect 都经过这两个函数，
 * 这样分得清 push 和 replace。
 */
const KEY = "tidemarxIndex";

function indexOf(state: unknown): number | undefined {
  if (state && typeof state === "object" && KEY in state) {
    const value = (state as Record<string, unknown>)[KEY];
    if (typeof value === "number") return value;
  }
  return undefined;
}

function withIndex(state: unknown, index: number) {
  return { ...(state && typeof state === "object" ? state : {}), [KEY]: index };
}

let current = indexOf(window.history.state) ?? 0;
/** 各条历史离开时的滚动位置，按序号。 */
const positions = new Map<number, number>();
/** 最近一次换页是不是后退、前进。 */
let popped = false;
let scroller: HTMLElement | null = null;

const saveScroll = () => {
  if (scroller) positions.set(current, scroller.scrollTop);
};

/** 在入口调用一次，要早于任何换页。 */
export function trackHistory() {
  const { history } = window;
  if (indexOf(history.state) === undefined) history.replaceState(withIndex(history.state, current), "");

  const push = history.pushState.bind(history);
  const replace = history.replaceState.bind(history);
  history.pushState = (state, unused, url) => {
    saveScroll();
    popped = false;
    current += 1;
    push(withIndex(state, current), unused, url);
  };
  history.replaceState = (state, unused, url) => {
    popped = false;
    replace(withIndex(state, current), unused, url);
  };
  // 先于 wouter 注册（它在组件挂载时才订阅），这时页面还是离开的那一页，记下的是它的位置。
  window.addEventListener("popstate", () => {
    saveScroll();
    current = indexOf(history.state) ?? 0;
    popped = true;
  });
}

/** 现在这一页在本站历史里的序号，以及是不是后退、前进回到这里的。 */
export const historyEntry = () => ({ index: current, returned: popped });

/** 上一条历史是本站的页面时后退，否则换到 fallback。 */
export function goBack(fallback: string, navigate: (to: string) => void) {
  if (current > 0) window.history.back();
  else navigate(fallback);
}

/**
 * 换页后调用：后退、前进回来的页面恢复离开时的位置，其余回到顶部。
 * 数据是异步加载的，回来时页面可能还不够高，所以每帧试一次，直到滚得到那里、
 * 用户自己动了、或者过了 3 秒。返回取消函数。
 */
export function restoreScroll(el: HTMLElement): () => void {
  scroller = el;
  // 不在这里清掉 popped：开发时 StrictMode 会把 effect 跑两遍。下一次 push、replace 自然会清。
  const target = popped ? positions.get(current) : undefined;
  if (!target) {
    el.scrollTo({ top: 0 });
    return () => {};
  }
  const deadline = performance.now() + 3000;
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    for (const type of INPUT_EVENTS) el.removeEventListener(type, stop);
  };
  const attempt = () => {
    const reachable = el.scrollHeight - el.clientHeight >= target;
    el.scrollTop = target;
    if (reachable || performance.now() > deadline) stop();
    else frame = requestAnimationFrame(attempt);
  };
  for (const type of INPUT_EVENTS) el.addEventListener(type, stop, { passive: true });
  attempt();
  return stop;
}

const INPUT_EVENTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/**
 * 存在地址查询参数里的页面状态（翻页、筛选）：离开再后退回来时还在，后退才回得到原来的滚动位置。
 * update 一次改几个参数（undefined 表示去掉，等于默认值的就传 undefined），用 replace，不增加历史条目：
 * 返回箭头回到的是上一个页面，而不是上一次翻页。
 */
export function useQuery(): [URLSearchParams, (updates: Record<string, string | undefined>) => void] {
  const [params, setParams] = useSearchParams();
  const update = (updates: Record<string, string | undefined>) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(updates)) {
          if (value === undefined) out.delete(key);
          else out.set(key, value);
        }
        return out;
      },
      { replace: true },
    );
  return [params, update];
}

/** 查询参数里的选项：不在 allowed 里（或没有）时用第一个，即默认值。 */
export const queryChoice = <T extends string>(raw: string | null, allowed: readonly T[]): T => allowed.find((a) => a === raw) ?? allowed[0]!;

/** 查询参数里的翻页位置：不是非负整数时当作 0。 */
export const queryOffset = (raw: string | null): number => (raw && /^\d+$/.test(raw) ? Number(raw) : 0);

/** 写回查询参数：等于默认值（选项的第一个、翻页的 0）时去掉。 */
export const choiceParam = <T extends string>(value: T, allowed: readonly T[]) => (value === allowed[0] ? undefined : value);
export const offsetParam = (offset: number) => (offset === 0 ? undefined : String(offset));

/** 地址里的多选（`a,b`）：只认得 allowed 里的，一个都没有时当作全选。 */
export function parseSet<T extends string>(raw: string | null, allowed: readonly T[]): T[] {
  const picked = allowed.filter((a) => raw?.split(",").includes(a));
  return picked.length > 0 ? picked : [...allowed];
}
/** 写回地址：全选时去掉，其余按 allowed 的顺序用逗号连起来。 */
export const setParam = <T extends string>(values: readonly T[], allowed: readonly T[]) =>
  values.length === allowed.length ? undefined : allowed.filter((a) => values.includes(a)).join(",");
