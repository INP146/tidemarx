import type { Step } from "../chain";

/**
 * 0.1.0-rc2 → 0.1.0-rc3。
 * - 网页的库：没有变化。
 * - worker.db：没有变化。
 *
 * 这一版改了表结构（schema.sql 或 collector/src/tidemarx_worker/schema.sql）就在这里写怎么把 0.1.0-rc2 的数据改过来：
 * 只写 SQL，照着 schemas/0.1.0-rc2/ 里冻结的结构写，不引用 store.ts 之类会继续变的代码（docs/data-versioning.md）。
 * 改 worker.db 时先看 hasWorker，表名前加 worker.。上面的清单跟着改，发布说明和下一个读代码的人都看它。
 */
export const step: Step = { from: "0.1.0-rc2", to: "0.1.0-rc3", up: () => {} };
