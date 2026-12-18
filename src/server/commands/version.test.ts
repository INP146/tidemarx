import { expect, it } from "vitest";
import { compareVersions, isPrerelease, isVersion, parseVersion } from "./version";

it("accepts releases and release candidates only", () => {
  for (const v of ["0.0.0", "0.1.0", "1.20.3", "0.1.0-rc1", "0.1.0-rc12"]) expect(isVersion(v), v).toBe(true);
  for (const v of ["1.2", "v1.2.3", "01.2.3", "1.2.3-rc0", "1.2.3-rc01", "1.2.3-beta1", "1.2.3-rc", "1.2.3+build", " 1.2.3"]) {
    expect(isVersion(v), v).toBe(false);
  }
  expect(parseVersion("0.1.0-rc2")).toEqual({ major: 0, minor: 1, patch: 0, rc: 2 });
  expect(isPrerelease("0.1.0-rc2")).toBe(true);
  expect(isPrerelease("0.1.0")).toBe(false);
});

it("orders release candidates numerically and before their release", () => {
  const ordered = ["0.0.0", "0.1.0-rc1", "0.1.0-rc2", "0.1.0-rc10", "0.1.0", "0.1.1-rc1", "0.1.1", "0.2.0", "1.0.0"];
  expect([...ordered].reverse().sort(compareVersions)).toEqual(ordered);
  expect(compareVersions("0.1.0", "0.1.0")).toBe(0);
  expect(() => compareVersions("0.1.0", "latest")).toThrow(/不是版本号/);
});
