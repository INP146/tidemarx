import { expect, it } from "vitest";
import { formatRunway, percent, runwayDays } from "./storage";

const GB = 1024 ** 3;
const growth = (recentBytes: number) => ({ recentBytes, recentDays: 28, reservedBytes: GB });

it("estimates how long the space lasts, stopping where downloads stop", () => {
  expect(runwayDays(29 * GB, growth(28 * GB))).toBe(28);
  expect(runwayDays(GB, growth(GB))).toBe(0);
  expect(runwayDays(GB - 1, growth(GB))).toBe(0);
  expect(runwayDays(100 * GB, growth(0))).toBeNull();
});

it("words the estimate roughly, never rounding up", () => {
  expect([0, 1.9, 59.9, 60, 729, 730.5, 3652, 3653].map(formatRunway)).toEqual(["不到 1 天", "1 天", "59 天", "1 个月", "23 个月", "2 年", "9 年", "10 年以上"]);
});

it("does not call a small part nothing", () => {
  expect([percent(0, 10), percent(1, 1000), percent(1, 3), percent(5, 5), percent(0, 0)]).toEqual(["0%", "<1%", "33%", "100%", "0%"]);
});
