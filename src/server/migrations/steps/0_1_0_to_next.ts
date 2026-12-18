import type { Step } from "../chain";

/**
 * 0.1.0 → 开发中的下一版（next）。
 * - 网页的库：表结构没有变化。删掉旧的比对算法按列表顺序推断出的“取关后又关注”：同一次快照里、同一个人、
 *   同一种关系既有 unfollow 又有 follow 的那两条事件。新的比对只看谁在谁不在，一次快照里一个人最多一条事件，
 *   “取关后又关注”改成跨快照判断（docs/architecture.md「比对算法」）。删掉的两条一减一加，每次快照之后的人数
 *   和名单都不变，只是这个人在列表里回到原来的位置。
 * - worker.db：没有变化。
 *
 * 这一版改了表结构（schema.sql 或 collector/src/tidemarx_worker/schema.sql）就在这里写怎么把 0.1.0 的数据改过来：
 * 只写 SQL，照着 schemas/0.1.0/ 里冻结的结构写，不引用 store.ts 之类会继续变的代码（docs/data-versioning.md）。
 * 改 worker.db 时先看 hasWorker，表名前加 worker.。上面的清单跟着改，发布说明和下一个读代码的人都看它。
 */
export const step: Step = {
  from: "0.1.0", to: "next",
  up: ({ db }) => {
    db.exec(`
      DELETE FROM events WHERE snapshot_id IS NOT NULL AND (snapshot_id, kind, user_id) IN (
        SELECT snapshot_id, kind, user_id FROM events
        WHERE snapshot_id IS NOT NULL
        GROUP BY snapshot_id, kind, user_id
        HAVING COUNT(DISTINCT type) = 2
      )
    `);
  },
};
