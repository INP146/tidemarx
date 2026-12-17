import type { SiteSettings } from "../shared/api";
import type { DB } from "./db";

/** 服务器所在的时区（Node 按 TZ 环境变量或系统设置得出）。 */
export const serverTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * 全站设置。时区：按哪个时区算日子（日期的显示、日期范围、概览的分段，以及采集对齐到整点），浏览器和服务器都用这一个，
 * 不各用各的本地时间。没设过就跟着服务器的时区。见 docs/architecture.md「时区」。
 */
export function getSettings(db: DB): SiteSettings {
  const chosen = (db.prepare("SELECT time_zone FROM site_settings WHERE id = 1").pluck().get() as string | null | undefined) ?? null;
  const server = serverTimeZone();
  return { timeZone: chosen ?? server, chosenTimeZone: chosen, serverTimeZone: server };
}

/** 设时区；null = 跟着服务器。调用方先校验时区名（timeZoneBodySchema）。 */
export function setTimeZone(db: DB, zone: string | null): SiteSettings {
  db.prepare("INSERT INTO site_settings (id, time_zone) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET time_zone = excluded.time_zone").run(zone);
  return getSettings(db);
}
