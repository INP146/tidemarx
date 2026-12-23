import { useSyncExternalStore } from "react";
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
 * 同一页的几个标签共用一条历史（切换用 replace，返回时不会一个个退回标签），各自另记离开时的地址和滚动位置，
 * 切回来时恢复（见 switchTab）。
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
/** 各条历史里切走的标签：离开时的地址（带着筛选、翻页）和滚动位置。外层按序号，里层按标签。 */
const leftTabs = new Map<number, Map<string, { url: string; top: number }>>();
/** 现在这一页是不是回来的（后退、前进，或者切回看过的标签），以及那时要恢复的位置。 */
let returned = false;
let target: number | undefined;
let scroller: HTMLElement | null = null;

/** 换了几次页或标签，外壳据此恢复滚动位置：只看路径不够，搜索页的标签在查询参数里。 */
let visits = 0;
const visitListeners = new Set<() => void>();
const arrive = (back: boolean, top?: number) => {
  returned = back;
  target = top;
  visits += 1;
  for (const listener of visitListeners) listener();
};
const subscribeVisits = (listener: () => void) => {
  visitListeners.add(listener);
  return () => void visitListeners.delete(listener);
};
export const useVisit = () => useSyncExternalStore(subscribeVisits, () => visits);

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
    current += 1;
    // 这个序号以前可能属于另一条（后退之后又点了别的），那条的标签不能算到新的这条上。
    leftTabs.delete(current);
    push(withIndex(state, current), unused, url);
    arrive(false);
  };
  history.replaceState = (state, unused, url) => {
    returned = false;
    target = undefined;
    replace(withIndex(state, current), unused, url);
  };
  // 先于 wouter 注册（它在组件挂载时才订阅），这时页面还是离开的那一页，记下的是它的位置。
  window.addEventListener("popstate", () => {
    saveScroll();
    current = indexOf(history.state) ?? 0;
    arrive(true, positions.get(current));
  });
}

/** 现在这一页在本站历史里的序号，以及是不是回到这里的（后退、前进，或者切回看过的标签）。 */
export const historyEntry = () => ({ index: current, returned });

/**
 * 在同一页的标签之间切换，不增加历史条目。from、to 是标签的标识，在这一页里唯一；
 * to 在这条历史里看过就回到离开时的地址和滚动位置，没看过就去 href、从它的内容开头看起（见 tabStart）。
 * 点正在看的标签（from 等于 to）是去掉它的筛选和翻页。
 */
export function switchTab(nav: HTMLElement, from: string, to: string, href: string, navigate: (to: string, options: { replace: true }) => void) {
  if (from === to) return navigate(href, { replace: true });
  const left = leftTabs.get(current) ?? new Map<string, { url: string; top: number }>();
  leftTabs.set(current, left);
  left.set(from, { url: window.location.pathname + window.location.search, top: scroller?.scrollTop ?? 0 });
  const saved = left.get(to);
  const start = tabStart(nav);
  navigate(saved?.url ?? href, { replace: true });
  arrive(saved !== undefined, saved?.top ?? start);
}

/**
 * 没看过的标签从哪里看起。标签在标题栏里的就是顶部；标签前面还有内容、自己吸顶的（详情页，前面是资料），
 * 已经吸住时停在刚好吸住的地方，不跳回资料，还没吸住时不动。
 */
function tabStart(nav: HTMLElement): number {
  const style = getComputedStyle(nav);
  const before = nav.previousElementSibling;
  if (!scroller || !before || style.position !== "sticky") return 0;
  // 吸住的位置按手机顶栏完全露出来算：往回滚时它会露出来。
  const pinnedAt = parseFloat(style.top) + (parseFloat(style.getPropertyValue("--bar-collapse")) || 0);
  const natural = before.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top + scroller.scrollTop;
  return Math.min(scroller.scrollTop, Math.ceil(natural - pinnedAt));
}

/** 上一条历史是本站的页面时后退，否则换到 fallback。 */
export function goBack(fallback: string, navigate: (to: string) => void) {
  if (current > 0) window.history.back();
  else navigate(fallback);
}

/**
 * 换页、换标签后调用：回来的（后退、前进，或者切回看过的标签）恢复离开时的位置，其余回到顶部（没看过的标签见 tabStart）。
 * 数据是异步加载的，回来时页面可能还不够高，所以每帧试一次，直到滚得到那里、
 * 用户自己动了、或者过了 3 秒。换页时栏宽还在过渡的话（styles.css 的“外壳”）等它结束：宽度变了，内容的高度也跟着变。
 * 返回取消函数。
 */
export function restoreScroll(el: HTMLElement): () => void {
  scroller = el;
  // 不在这里清掉 target：开发时 StrictMode 会把 effect 跑两遍。下一次 push、replace 自然会清。
  const top = target;
  if (!top) {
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
    const resizing = (el.parentElement?.getAnimations().length ?? 0) > 0;
    const reachable = !resizing && el.scrollHeight - el.clientHeight >= top;
    el.scrollTop = top;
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
