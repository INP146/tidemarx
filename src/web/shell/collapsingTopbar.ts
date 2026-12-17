import { type RefObject, useEffect } from "react";

/**
 * 手机上往下翻时顶栏跟着收起、往回翻时露出来（照 X 手机版）。顶栏和标题栏都浮在内容上面，
 * 只用 transform 挪动，内容区的尺寸不变，所以收起时内容不跳。收起的量记在 --bar-collapse 上，
 * 只有手机样式用它；宽屏没有顶栏，高度是 0，量也就一直是 0。
 * 停在半路（手指松开、惯性也停了）时不留半截：没完全展开就收回去，收起到一半也照样收起。
 *
 * content 是自己滚动的内容区，shell 是外壳根元素（量写在它的 CSS 变量上），topbar 是手机顶栏。
 */
export function useCollapsingTopbar(
  content: RefObject<HTMLElement | null>,
  shell: RefObject<HTMLElement | null>,
  topbar: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const el = content.current;
    const root = shell.current;
    if (!el || !root) return;
    let last = Math.max(0, el.scrollTop);
    let collapse = 0;
    let touching = false;
    let idle: ReturnType<typeof setTimeout> | undefined;

    // 只收起顶栏本身，留下刘海屏的安全区（顶栏的上内边距）。
    const maxCollapse = () => {
      const bar = topbar.current;
      return bar ? bar.offsetHeight - parseFloat(getComputedStyle(bar).paddingTop) : 0;
    };
    const apply = (next: number, max: number) => {
      if (next === collapse) return;
      collapse = next;
      root.style.setProperty("--bar-collapse", `${collapse}px`);
      // 顶栏里的图标随收起淡出，免得收起后在安全区里露出半截。
      root.style.setProperty("--bar-progress", String(max > 0 ? collapse / max : 0));
    };
    const snap = () => {
      const max = maxCollapse();
      if (collapse <= 0 || collapse >= max) return;
      const top = Math.max(0, el.scrollTop);
      if (top < max) {
        // 离顶部不到一个顶栏高时，收起量已经顶到“不超过翻过的距离”，只挪顶栏会在标题栏原位置空出一条：
        // 把内容顺势滚到刚好收起（顶栏由 onScroll 跟着收）；内容不够长、滚不到就回到顶部，完全展开。
        const reachable = el.scrollHeight - el.clientHeight >= max;
        el.scrollTo({ top: reachable ? max : 0, behavior: "smooth" });
        return;
      }
      root.classList.add("is-bar-snapping");
      apply(max, max);
    };
    const waitForIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(() => {
        if (!touching) snap();
      }, 120);
    };

    const onScroll = () => {
      root.classList.remove("is-bar-snapping");
      const top = Math.max(0, el.scrollTop);
      const max = maxCollapse();
      // 不超过已经翻过的距离：回到顶部时一定完全露出来。
      apply(Math.min(Math.max(0, collapse + top - last), max, top), max);
      last = top;
      waitForIdle();
    };
    const onTouchStart = () => {
      touching = true;
      clearTimeout(idle);
    };
    // 松开后若有惯性，滚动会继续触发 onScroll，等它停了再收。
    const onTouchEnd = () => {
      touching = false;
      waitForIdle();
    };

    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onTouchEnd, { passive: true });
    return () => {
      clearTimeout(idle);
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [content, shell, topbar]);
}
