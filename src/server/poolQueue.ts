/**
 * 小号池里做事的先后（docs/modules.md「调度」）：只看有多急，不看是哪一类数据，数字小的先做。
 */
export const PRIORITY = {
  /** 用户正在等的，如试跑、手动同步。 */
  user: 0,
  /** 到点的定时采集。 */
  scheduled: 1,
  /** 补漏：帖子的补档。 */
  gaps: 2,
  /** 全量扫描。每页排一次队，别的事可以插在两页之间。 */
  full: 3,
} as const;

/**
 * 小号池一次只做一件事：池里的号翻页时被 twscrape 锁着，同时采两个账号，后一个只能干等，
 * 等久了会被误报成限流（worker 也会拒绝第二个）。空出来时取最急的，同样急的先来先做；已经开始的不打断。
 */
export function createPoolQueue() {
  const waiting: { priority: number; start: () => void }[] = [];
  let busy = false;
  const next = () => {
    if (busy || waiting.length === 0) return;
    // reduce 只在更急时才换，所以同样急的保持先来后到。
    const first = waiting.reduce((a, b) => (b.priority < a.priority ? b : a));
    waiting.splice(waiting.indexOf(first), 1);
    busy = true;
    first.start();
  };
  /** 排队，轮到时执行 fn。前一件失败不影响后面的。 */
  return async function run<T>(priority: number, fn: () => Promise<T>): Promise<T> {
    await new Promise<void>((start) => {
      waiting.push({ priority, start });
      next();
    });
    try {
      return await fn();
    } finally {
      busy = false;
      next();
    }
  };
}
