// 统计页“储存空间”的估算和显示。
import type { SiteStorage } from "../shared/api";

/** 照最近的速度，还有多少天停止下载（剩下 reservedBytes 时）；最近没有新增为空。 */
export function runwayDays(freeBytes: number, { recentBytes, recentDays, reservedBytes }: Pick<SiteStorage, "recentBytes" | "recentDays" | "reservedBytes">): number | null {
  if (recentBytes <= 0) return null;
  return Math.max(0, freeBytes - reservedBytes) / (recentBytes / recentDays);
}

/** 估算出来的，只给个大概。 */
export function formatRunway(days: number): string {
  if (days < 1) return "不到 1 天";
  if (days < 60) return `${Math.floor(days)} 天`;
  if (days < 730) return `${Math.floor(days / 30.44)} 个月`;
  const years = Math.floor(days / 365.25);
  return years >= 10 ? "10 年以上" : `${years} 年`;
}

/** 占几成；有但不到 1% 的不写成 0%。 */
export function percent(part: number, total: number): string {
  if (part <= 0 || total <= 0) return "0%";
  const p = (part / total) * 100;
  return p < 1 ? "<1%" : `${Math.round(p)}%`;
}
