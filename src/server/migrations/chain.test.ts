import { expect, it } from "vitest";
import { CHAIN, type Chain, chainErrors, compareDataVersions, currentLabel, indexOf, isDataVersion, label, NEXT, type Step, stepsFrom } from "./chain";

const step = (from: string, to: string): Step => ({ from, to, up: () => {} });
const developing: Chain = { versions: ["0.1.0", "0.2.0-rc1", "0.2.0", NEXT], steps: [step("0.1.0", "0.2.0-rc1"), step("0.2.0-rc1", "0.2.0"), step("0.2.0", NEXT)] };
const released: Chain = { versions: ["0.1.0", "0.2.0"], steps: [step("0.1.0", "0.2.0")] };
const unreleased: Chain = { versions: [NEXT], steps: [] };

it("writes the last release plus next while developing", () => {
  expect(currentLabel(developing)).toBe("0.2.0+next");
  expect(currentLabel(released)).toBe("0.2.0");
  expect(currentLabel(unreleased)).toBe("0.0.0+next");
  expect(label(developing, 1)).toBe("0.2.0-rc1");
});

it("places development data right after the version it started from", () => {
  expect(indexOf(developing, "0.1.0")).toBe(0);
  expect(indexOf(developing, "0.2.0+next")).toBe(3);
  // 0.1.0+next 跑过的是当时从 0.1.0 出发的那一步，后来那一版发布成了 0.2.0-rc1。
  expect(indexOf(developing, "0.1.0+next")).toBe(1);
  // 第一版发布前的开发数据在链的第一项：发布以后就是第一个版本的数据。
  expect(indexOf(unreleased, "0.0.0+next")).toBe(0);
  expect(indexOf(released, "0.0.0+next")).toBe(0);
  for (const v of ["0.3.0", NEXT, "next+next", "0.2.0+next", "0.9.0+next"]) expect(indexOf(released, v), v).toBeUndefined();
});

it("orders development data after its base and before the next release", () => {
  const ordered = ["0.0.0+next", "0.1.0", "0.1.0+next", "0.2.0-rc1", "0.2.0-rc1+next", "0.2.0", "0.2.0+next", "0.3.0"];
  expect([...ordered].reverse().sort(compareDataVersions)).toEqual(ordered);
  expect(isDataVersion("0.2.0-rc1+next")).toBe(true);
  for (const v of ["dev", "next", "0.1+next", "0.1.0+dev"]) expect(isDataVersion(v), v).toBe(false);
});

it("runs every step from where the data stands", () => {
  expect(stepsFrom(developing, "0.1.0")?.map((s) => s.to)).toEqual(["0.2.0-rc1", "0.2.0", NEXT]);
  expect(stepsFrom(developing, "0.2.0")?.map((s) => s.to)).toEqual([NEXT]);
  expect(stepsFrom(developing, "0.2.0+next")).toEqual([]);
  expect(stepsFrom(released, "0.0.0+next")?.map((s) => s.to)).toEqual(["0.2.0"]);
  expect(stepsFrom(developing, "0.1.1")).toBeUndefined();
});

it("finds a broken chain", () => {
  expect(chainErrors(developing)).toEqual([]);
  expect(chainErrors(unreleased)).toEqual([]);
  expect(chainErrors({ versions: [], steps: [] })).toEqual(["迁移链是空的"]);
  expect(chainErrors({ versions: [NEXT, "0.1.0"], steps: [step(NEXT, "0.1.0")] }).join()).toMatch(/只有最后一项可以是 next/);
  expect(chainErrors({ versions: ["0.2.0", "0.1.0"], steps: [step("0.2.0", "0.1.0")] }).join()).toMatch(/严格递增/);
  expect(chainErrors({ versions: ["0.1.0", NEXT], steps: [] }).join()).toMatch(/应该有 1 个步骤/);
  expect(chainErrors({ versions: ["0.1.0", NEXT], steps: [step("0.1.0", "0.2.0")] }).join()).toMatch(/应该是 0\.1\.0 → next/);
});

it("has a consistent chain in this code", () => {
  expect(chainErrors(CHAIN)).toEqual([]);
});
