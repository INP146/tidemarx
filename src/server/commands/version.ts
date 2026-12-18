// tidemarx 的版本号格式：X.Y.Z，或预发布 X.Y.Z-rcN（见 docs/release.md“版本号”）。
// 发布脚本（scripts/release.ts）和 tidemarx update --version 都按这里认版本号、比大小，不各写一份。
// 纯函数，不依赖 Node 以外的东西：发布脚本在 CI 上也直接引用。

const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc([1-9]\d*))?$/;

/** 还没发布过任何版本时 package.json 里的版本号。 */
export const UNRELEASED_VERSION = "0.0.0";

export interface Version {
  major: number;
  minor: number;
  patch: number;
  /** 预发布的序号（-rc2 是 2）；正式版是 undefined。 */
  rc: number | undefined;
}

export function parseVersion(text: string): Version | undefined {
  const m = VERSION_RE.exec(text);
  if (!m) return undefined;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), rc: m[4] === undefined ? undefined : Number(m[4]) };
}

export const isVersion = (text: string): boolean => parseVersion(text) !== undefined;

export const isPrerelease = (text: string): boolean => parseVersion(text)?.rc !== undefined;

/**
 * 比大小：0.1.0-rc1 < 0.1.0-rc2 < 0.1.0-rc10 < 0.1.0 < 0.1.1。
 * rc 的序号按数字比（SemVer 的规则会把 rc10 排在 rc2 前面，所以不用通用的 semver 比较）。
 */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`不是版本号：${!x ? a : b}`);
  return x.major - y.major || x.minor - y.minor || x.patch - y.patch || (x.rc ?? Infinity) - (y.rc ?? Infinity) || 0;
}
