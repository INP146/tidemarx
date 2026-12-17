// 按哪个时区算日子：全站设置里的那一个（GET /api/settings），不用浏览器自己的本地时间，
// 免得在别的时区打开时，“哪天”“几点”和服务器、和采集对齐的整点对不上。见 docs/architecture.md「时区」。
// 页面上所有按日历算的地方（日期显示、日期范围、概览的分段）都从这里取，不直接用 Date 的本地方法。
import { TZDate } from "@date-fns/tz";

export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

// 拿到设置之前（和测试里）先用浏览器的时区。
let zone = browserTimeZone();
const formats = new Map<string, Intl.DateTimeFormat>();

export const currentTimeZone = () => zone;

/** 换时区（登录后拿到设置时、设置页改了时）。之后渲染的日期都按新时区算。 */
export function setTimeZone(next: string) {
  zone = next;
  formats.clear();
}

/** 一个时刻在所选时区里的日历：getFullYear、getDate、getHours、getDay 等都按那个时区，setDate 等也按那个时区挪。 */
export const zoned = (time: string | number | Date) => new TZDate(typeof time === "string" ? Date.parse(time) : +time, zone);

/** 所选时区里某年某月某日（月从 0 起，日可以越界，同 Date）的零点。 */
export const zonedDay = (year: number, month: number, date: number) => new TZDate(year, month, date, zone);

/** 按所选时区显示日期、时间的格式（中文），同样的选项只建一次。 */
export function dateFormat(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = JSON.stringify(options);
  let format = formats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat("zh-CN", { ...options, timeZone: zone });
    formats.set(key, format);
  }
  return format;
}

/** 时区的简短名字，比如“北京时间”“GMT+09:00”。用来在浏览器所在时区不同时标出日期是按哪个时区算的。 */
export function timeZoneLabel(timeZone = zone): string {
  const part = new Intl.DateTimeFormat("zh-CN", { timeZone, timeZoneName: "long" })
    .formatToParts(Date.now())
    .find((p) => p.type === "timeZoneName");
  return part?.value ?? timeZone;
}
