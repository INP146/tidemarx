// 时间和数字的显示。变化只知道发生在一个区间里，界面按区间显示，不编造具体时间。

const dateTime = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const dateOnly = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "numeric", day: "numeric" });
const monthDay = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });
const monthDayTime = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export const formatTime = (iso: string | number) => dateTime.format(new Date(iso));
export const formatDate = (iso: string | number) => dateOnly.format(new Date(iso));
export const formatMonthDay = (iso: string | number) => monthDay.format(new Date(iso));
export const formatMonthDayTime = (iso: string | number) => monthDayTime.format(new Date(iso));
export const formatCount = (n: number) => n.toLocaleString("zh-CN");
/** 坐标轴用：一万以下写全，以上用 12.9K 这种缩写。 */
export const formatAxis = (n: number) => (Math.abs(n) < 10000 ? formatCount(n) : compact.format(n));
export const formatSigned = (n: number) => (n > 0 ? `+${formatCount(n)}` : n < 0 ? `−${formatCount(-n)}` : "0");

/** 一次变化发生的时间区间。notBefore 为空表示基线：只知道不晚于 notAfter。 */
export function formatWindow(notBefore: string | null, notAfter: string): string {
  if (notBefore === null) return `不晚于 ${formatDate(notAfter)}`;
  if (notBefore === notAfter) return formatTime(notAfter);
  return `${formatDate(notBefore)} – ${formatDate(notAfter)}`;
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
