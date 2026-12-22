import { TZDate } from "@date-fns/tz";

// 下次采集时间怎么算，各类数据共用。

const addHours = (iso: string, h: number) => new Date(Date.parse(iso) + h * 3600_000).toISOString();

/** 下次采集时间：from + 间隔 ×（1 ± 浮动百分比）。random 返回 [0, 1)。 */
export const nextRunAt = (from: string, hours: number, jitterPercent: number, random: () => number) =>
  addHours(from, hours * (1 + (jitterPercent / 100) * (2 * random() - 1)));

/**
 * 对齐到整点的下次采集时间：时区 zone 里 0 点起每隔 hours 小时的整点（间隔都能整除 24），取 from 过了半个间隔之后的第一个，
 * 再往后浮动 0～浮动百分比个间隔（只往后，不提前，免得落到前一天）。整点按墙上时间算，夏令时那天由 TZDate 处理。
 * 这样每天的第一次采集总在 0 点刚过，跨 0 点的那个区间基本就是前一天的。见 docs/architecture.md「时区」。
 */
export function alignedRunAt(from: string, hours: number, jitterPercent: number, random: () => number, zone: string): string {
  const earliest = Date.parse(from) + (hours * 3600_000) / 2;
  const day = new TZDate(earliest, zone);
  let slot = new TZDate(day.getFullYear(), day.getMonth(), day.getDate(), 0, zone);
  for (let k = 1; slot.getTime() < earliest; k++) slot = new TZDate(day.getFullYear(), day.getMonth(), day.getDate(), k * hours, zone);
  return new Date(slot.getTime() + hours * 3600_000 * (jitterPercent / 100) * random()).toISOString();
}
