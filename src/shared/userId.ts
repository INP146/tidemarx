import { z } from "zod";

// X 用户 ID 是 Snowflake 或更早的顺序 ID，超过 2^53，全程按字符串处理。
const ID_PATTERN = /^[1-9][0-9]{0,19}$/;

export function isUserId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

export const userIdSchema = z.string().regex(ID_PATTERN, "不是合法的 X 用户 ID");
