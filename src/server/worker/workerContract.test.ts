import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  addLoginRequestSchema,
  collectJobSchema,
  collectJobStartedSchema,
  collectRequestSchema,
  lookupRequestSchema,
  lookupResultSchema,
  collectResultSchema,
  postDetailsRequestSchema,
  postDetailsResultSchema,
  replaceCookiesRequestSchema,
  setProxyRequestSchema,
  timelineRequestSchema,
  timelineResultSchema,
  userByHandleRequestSchema,
  userByHandleResultSchema,
  workerErrorSchema,
  workerHealthSchema,
  workerLoginSchema,
} from "./worker";

// 和 worker 的契约测试：collector/contract/ 里的每份样例，这边的 zod schema 和 worker 的 pydantic 模型
// （collector/tests/test_contract.py）都必须给出同样的结论。加消息时两边都要登记，漏了哪边测试就失败。

const CONTRACT_DIR = path.join(import.meta.dirname, "../../../collector/contract");

const SCHEMAS: Record<string, z.ZodType> = {
  "health.json": workerHealthSchema,
  "error.json": workerErrorSchema,
  "login.json": workerLoginSchema,
  "collect-result.json": collectResultSchema,
  "collect-job-started.json": collectJobStartedSchema,
  "collect-job.json": collectJobSchema,
  "add-login-request.json": addLoginRequestSchema,
  "replace-cookies-request.json": replaceCookiesRequestSchema,
  "collect-request.json": collectRequestSchema,
  "set-proxy-request.json": setProxyRequestSchema,
  "lookup-request.json": lookupRequestSchema,
  "lookup-result.json": lookupResultSchema,
  "user-by-handle-request.json": userByHandleRequestSchema,
  "user-by-handle-result.json": userByHandleResultSchema,
  "timeline-request.json": timelineRequestSchema,
  "timeline-result.json": timelineResultSchema,
  "post-details-request.json": postDetailsRequestSchema,
  "post-details-result.json": postDetailsResultSchema,
};

interface Contract {
  valid: unknown[];
  invalid: { why: string; value: unknown }[];
}

const files = readdirSync(CONTRACT_DIR).filter((f) => f.endsWith(".json"));

describe("worker contract", () => {
  it("has a schema for every sample file and a sample file for every schema", () => {
    expect(files.toSorted()).toEqual(Object.keys(SCHEMAS).toSorted());
  });

  for (const file of files) {
    const contract = JSON.parse(readFileSync(path.join(CONTRACT_DIR, file), "utf8")) as Contract;
    const schema = SCHEMAS[file];
    if (!schema) continue;

    it(`${file}: accepts every valid sample`, () => {
      expect(contract.valid.length).toBeGreaterThan(0);
      for (const value of contract.valid) {
        const r = schema.safeParse(value);
        expect(r.success, r.success ? "" : z.prettifyError(r.error)).toBe(true);
      }
    });

    for (const { why, value } of contract.invalid) {
      it(`${file}: rejects ${why}`, () => {
        expect(schema.safeParse(value).success).toBe(false);
      });
    }
  }
});
