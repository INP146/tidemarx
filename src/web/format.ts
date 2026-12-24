// 时间和数字的显示。变化只知道发生在一个区间里，界面按区间显示，不编造具体时间。
// 日期和时间按全站设置的时区显示（timeZone.ts），不按浏览器的本地时间。
import { dateFormat } from "./timeZone";

const DATE_TIME = { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" } as const;
const DATE_ONLY = { year: "numeric", month: "numeric", day: "numeric" } as const;
const MONTH_DAY = { month: "numeric", day: "numeric" } as const;
const CLOCK = { hour: "2-digit", minute: "2-digit" } as const;
const MONTH_DAY_TIME = { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" } as const;
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1, roundingMode: "trunc" });
const compactLossless = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 9 });

export const formatTime = (iso: string | number) => dateFormat(DATE_TIME).format(new Date(iso));
export const formatDate = (iso: string | number) => dateFormat(DATE_ONLY).format(new Date(iso));
export const formatMonthDay = (iso: string | number) => dateFormat(MONTH_DAY).format(new Date(iso));
export const formatMonthDayTime = (iso: string | number) => dateFormat(MONTH_DAY_TIME).format(new Date(iso));
/** 界面上的数字默认用这个：一千起缩写成 3K、12.9K、1.2M，多出的位数截掉，不进位。 */
export const formatCount = (n: number) => compact.format(n);
/** 写全的数字，只用在专门看明细的地方：ⓘ 面板、悬停提示、指标说明、采集的人数核对、翻页的范围。 */
export const formatExact = (n: number) => n.toLocaleString("zh-CN");
/** 坐标轴用：同样缩写，但不丢位数。纵轴范围收紧时相邻刻度只差几个人，截掉会变成一样的。 */
export const formatAxis = (n: number) => compactLossless.format(n);
export const formatSigned = (n: number, format = formatCount) => (n > 0 ? `+${format(n)}` : n < 0 ? `−${format(-n)}` : "0");

/** 一次变化发生的时间区间。notBefore 为空表示基线：只知道不晚于 notAfter。 */
export function formatWindow(notBefore: string | null, notAfter: string): string {
  if (notBefore === null) return `不晚于 ${formatDate(notAfter)}`;
  if (notBefore === notAfter) return formatTime(notAfter);
  return `${formatDate(notBefore)} – ${formatDate(notAfter)}`;
}

/** 文件大小：一位小数，按 1024 进位（和系统里看到的可能差一点）。 */
export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = bytes < 1 ? 0 : Math.min(Math.floor(Math.log2(bytes) / 10), units.length - 1);
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

/** 帖子的时间，同 X：一天以内写多久以前，今年的写月日，更早的带上年份。完整时间放在悬停提示里。 */
export function formatPostTime(iso: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} 小时`;
  const year = dateFormat({ year: "numeric" });
  const sameYear = year.format(new Date(iso)) === year.format(now);
  return dateFormat({ ...(sameYear ? {} : { year: "numeric" }), month: "long", day: "numeric" }).format(new Date(iso));
}

/** 一段时长：45 秒、12 分钟、1 小时 5 分钟。 */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} 小时 ${m % 60} 分钟` : `${h} 小时`;
}

/** 将来的一个时刻还有多久：马上、1 分钟内、12 分钟后。 */
export function formatUntil(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso) - now;
  if (ms <= 0) return "马上";
  return ms < 60_000 ? "1 分钟内" : `${formatDuration(ms)}后`;
}

/** 几点：今天的和接下来 24 小时内的只写时间（不会弄混），别的日子带上月日。 */
export function formatClock(iso: string, now = Date.now()): string {
  const at = new Date(iso);
  const ahead = +at - now;
  return formatDate(iso) === formatDate(now) || (ahead > 0 && ahead < 24 * 3600_000) ? dateFormat(CLOCK).format(at) : formatMonthDayTime(iso);
}
