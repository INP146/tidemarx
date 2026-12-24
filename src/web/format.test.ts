import { describe, expect, it } from "vitest";
import { formatAxis, formatClock, formatCount, formatExact, formatSigned, formatUntil } from "./format";

describe("数字的显示", () => {
  it("一千起缩写，多出的位数截掉、不进位", () => {
    expect([0, 999, 1000, 3000, 12_990, 999_999, 1_250_000, 3_000_000_000].map(formatCount)).toEqual(["0", "999", "1K", "3K", "12.9K", "999.9K", "1.2M", "3B"]);
  });

  it("增减带符号", () => {
    expect([1234, -1234, 0].map((n) => formatSigned(n))).toEqual(["+1.2K", "−1.2K", "0"]);
    expect(formatSigned(-1234, formatExact)).toBe("−1,234");
  });

  it("坐标轴相邻的刻度不会写成一样的", () => {
    expect([3010, 3020, 1_234_500, -1500].map(formatAxis)).toEqual(["3.01K", "3.02K", "1.2345M", "-1.5K"]);
  });
});

describe("将来的时刻", () => {
  const now = Date.parse("2026-02-01T12:00:00.000Z");
  const after = (minutes: number) => new Date(now + minutes * 60_000).toISOString();

  it("写还有多久，过了的是马上", () => {
    expect([-5, 0, 0.5, 6, 95].map((m) => formatUntil(after(m), now))).toEqual(["马上", "马上", "1 分钟内", "6 分钟后", "1 小时 35 分钟后"]);
  });

  it("今天和接下来 24 小时内的只写几点，别的日子带上月日", () => {
    expect(formatClock(after(1), now)).toMatch(/^\d{2}:\d{2}$/);
    expect(formatClock(after(23 * 60), now)).toMatch(/^\d{2}:\d{2}$/);
    expect(formatClock(after(-25 * 60), now)).toMatch(/^1\/31 \d{2}:\d{2}$/);
    expect(formatClock(after(48 * 60), now)).toMatch(/^2\/3 \d{2}:\d{2}$/);
  });
});
