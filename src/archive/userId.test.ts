import { expect, it } from "vitest";
import { isUserId } from "./userId";

it("accepts ids beyond 2^53 as strings", () => {
  expect(isUserId("1800000000000000001")).toBe(true);
  expect(isUserId("50000005")).toBe(true);
});

it("rejects numbers and malformed strings", () => {
  expect(isUserId(50000005)).toBe(false);
  expect(isUserId("")).toBe(false);
  expect(isUserId("0123")).toBe(false);
  expect(isUserId("12a")).toBe(false);
});
