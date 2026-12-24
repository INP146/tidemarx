// 数据版本和迁移链（规则见 docs/data-versioning.md，照 Readling 的 DataVersion.swift 改写）。
//
// 整个 data/ 目录（网页的库 tidemarx.sqlite 和 worker 的 worker.db、twscrape 的账号库）只有一个数据版本：
// 最后一次迁移到的应用版本，记在 tidemarx.sqlite 的 data_version 表里。迁移只在链上相邻的版本之间进行，
// 每对相邻版本恰好一个步骤；跨好几个版本升级时依次执行，没有跨版本的捷径。
//
// 下一版的版本号到发布时才定：开发中的版本在链上写作 NEXT，它的步骤是 steps/<上一版>_to_next.ts。
// 发布脚本的 prepare 把 NEXT 改成正式版本号，post-release 在打完 tag 后重新开启 NEXT（scripts/release.ts）。
// 版本发布以后，它在链上的位置、它的步骤和冻结的结构（schemas/<版本>/）都不再改。
import type { DB } from "../db";
import { compareVersions, isVersion, UNRELEASED_VERSION } from "../commands/version";

/** 开发中的版本在链上的占位名。 */
export const NEXT = "next";

/** 一个迁移步骤：把 from 版本的数据改成 to 版本的。 */
export interface Step {
  from: string;
  to: string;
  /**
   * 在迁移事务里执行，只写 SQL：只依赖 from 版本冻结的结构（schemas/<from>/），不引用 store.ts 之类会继续变的代码。
   * worker.db 存在时以 worker 的名字挂在同一个连接上（ALTER TABLE worker.logins …）；不存在时 hasWorker 为 false，
   * 不用管它：worker 启动时会按当前的结构新建。
   */
  up(context: StepContext): void;
}

export interface StepContext {
  db: DB;
  hasWorker: boolean;
}

/** 一条迁移链：已发布的版本依次排列，开发中时最后是 NEXT；steps 是每对相邻版本之间的步骤。 */
export interface Chain {
  versions: readonly string[];
  steps: readonly Step[];
}

const DEV_SUFFIX = `+${NEXT}`;

/** 链上第 index 项写进数据库的版本：开发中的版本写 `<上一版>+next`，还没发布过时是 `0.0.0+next`。 */
export function label(chain: Chain, index: number): string {
  const version = chain.versions[index]!;
  if (version !== NEXT) return version;
  return `${index > 0 ? chain.versions[index - 1]! : UNRELEASED_VERSION}${DEV_SUFFIX}`;
}

/** 这份代码写进数据库的版本。 */
export const currentLabel = (chain: Chain = CHAIN): string => label(chain, chain.versions.length - 1);

/**
 * 某个数据版本在链上的位置；不在链上时是 undefined。
 * 开发版的数据 `X+next` 已经按当时的写法跑过从 X 出发的那一步，所以它在 X 的下一项：
 * 还在开发时是 NEXT，发布以后是 NEXT 改成的那个版本。`0.0.0+next` 是第一个版本发布前的开发数据，在链的第一项。
 */
export function indexOf(chain: Chain, version: string): number | undefined {
  if (version.endsWith(DEV_SUFFIX)) {
    const base = version.slice(0, -DEV_SUFFIX.length);
    const at = base === UNRELEASED_VERSION ? -1 : chain.versions.indexOf(base);
    if (base === NEXT || (at < 0 && base !== UNRELEASED_VERSION) || at + 1 >= chain.versions.length) return undefined;
    return at + 1;
  }
  if (version === NEXT) return undefined;
  const at = chain.versions.indexOf(version);
  return at < 0 ? undefined : at;
}

/** 数据版本是不是合法的写法：X.Y.Z、X.Y.Z-rcN，或者开发版的 `<这两种之一>+next`。 */
export function isDataVersion(version: string): boolean {
  return isVersion(version.endsWith(DEV_SUFFIX) ? version.slice(0, -DEV_SUFFIX.length) : version);
}

/** 按 SemVer 比较数据版本；`X+next` 排在 X 之后、X 的下一个正式版之前。 */
export function compareDataVersions(a: string, b: string): number {
  const split = (v: string) => (v.endsWith(DEV_SUFFIX) ? ([v.slice(0, -DEV_SUFFIX.length), 1] as const) : ([v, 0] as const));
  const [x, dx] = split(a);
  const [y, dy] = split(b);
  return compareVersions(x, y) || dx - dy;
}

/** 把 version 的数据带到这份代码的版本要依次执行的步骤；不在链上时是 undefined。 */
export function stepsFrom(chain: Chain, version: string): Step[] | undefined {
  const at = indexOf(chain, version);
  return at === undefined ? undefined : chain.steps.slice(at);
}

/** 迁移链自身的问题：版本的顺序和写法、每对相邻版本恰好一个首尾对上的步骤。发布脚本的 check 和测试都用它。 */
export function chainErrors(chain: Chain): string[] {
  const errors: string[] = [];
  const { versions, steps } = chain;
  if (versions.length === 0) return ["迁移链是空的"];
  versions.forEach((v, i) => {
    if (v === NEXT ? i !== versions.length - 1 : !isVersion(v)) errors.push(`迁移链的第 ${i + 1} 项 ${v} 不对：只有最后一项可以是 ${NEXT}，其余是版本号`);
  });
  const released = versions.filter((v) => v !== NEXT && isVersion(v));
  for (let i = 1; i < released.length; i++) {
    if (compareVersions(released[i - 1]!, released[i]!) >= 0) errors.push(`迁移链要严格递增：${released[i - 1]} 之后是 ${released[i]}`);
  }
  if (steps.length !== versions.length - 1) errors.push(`迁移链有 ${versions.length} 个版本，应该有 ${versions.length - 1} 个步骤，实际是 ${steps.length} 个`);
  steps.forEach((s, i) => {
    const [from, to] = [versions[i], versions[i + 1]];
    if (s.from !== from || s.to !== to) errors.push(`第 ${i + 1} 个步骤应该是 ${from} → ${to}，写的是 ${s.from} → ${s.to}`);
  });
  return errors;
}

// ---- 迁移链：由发布脚本生成（scripts/releaseData.ts），prepare 和 post-release 改它，不要手改 ----
import { step as step_0_1_0_rc1_to_0_1_0_rc2 } from "./steps/0_1_0_rc1_to_0_1_0_rc2";
import { step as step_0_1_0_rc2_to_0_1_0_rc3 } from "./steps/0_1_0_rc2_to_0_1_0_rc3";
import { step as step_0_1_0_rc3_to_0_1_0 } from "./steps/0_1_0_rc3_to_0_1_0";
import { step as step_0_1_0_to_0_1_1 } from "./steps/0_1_0_to_0_1_1";
import { step as step_0_1_1_to_0_1_2 } from "./steps/0_1_1_to_0_1_2";
import { step as step_0_1_2_to_0_2_0_rc1 } from "./steps/0_1_2_to_0_2_0_rc1";
import { step as step_0_2_0_rc1_to_0_2_0_rc2 } from "./steps/0_2_0_rc1_to_0_2_0_rc2";
import { step as step_0_2_0_rc2_to_0_2_0_rc3 } from "./steps/0_2_0_rc2_to_0_2_0_rc3";
import { step as step_0_2_0_rc3_to_0_2_0_rc4 } from "./steps/0_2_0_rc3_to_0_2_0_rc4";
import { step as step_0_2_0_rc4_to_0_2_0_rc5 } from "./steps/0_2_0_rc4_to_0_2_0_rc5";
import { step as step_0_2_0_rc5_to_0_2_0_rc6 } from "./steps/0_2_0_rc5_to_0_2_0_rc6";
import { step as step_0_2_0_rc6_to_next } from "./steps/0_2_0_rc6_to_next";

/** 这份代码的迁移链：已发布的版本依次排列，开发中时最后是 next；steps 是每对相邻版本之间的步骤。 */
export const CHAIN: Chain = {
  versions: ["0.1.0-rc1", "0.1.0-rc2", "0.1.0-rc3", "0.1.0", "0.1.1", "0.1.2", "0.2.0-rc1", "0.2.0-rc2", "0.2.0-rc3", "0.2.0-rc4", "0.2.0-rc5", "0.2.0-rc6", "next"],
  steps: [step_0_1_0_rc1_to_0_1_0_rc2, step_0_1_0_rc2_to_0_1_0_rc3, step_0_1_0_rc3_to_0_1_0, step_0_1_0_to_0_1_1, step_0_1_1_to_0_1_2, step_0_1_2_to_0_2_0_rc1, step_0_2_0_rc1_to_0_2_0_rc2, step_0_2_0_rc2_to_0_2_0_rc3, step_0_2_0_rc3_to_0_2_0_rc4, step_0_2_0_rc4_to_0_2_0_rc5, step_0_2_0_rc5_to_0_2_0_rc6, step_0_2_0_rc6_to_next],
};
// ---- 迁移链结束 ----
