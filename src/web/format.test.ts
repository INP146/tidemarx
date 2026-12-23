import { describe, expect, it } from "vitest";
import { formatAxis, formatCount, formatExact, formatSigned } from "./format";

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
