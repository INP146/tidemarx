import { afterEach, beforeEach, expect, it } from "vitest";
import { createApi } from "./app";
import { type DB, openDatabase } from "./db";

let db: DB;
beforeEach(() => {
  db = openDatabase(":memory:");
});
afterEach(() => db.close());

it("reports healthy once migrations are applied", async () => {
  const res = await createApi(db).request("/health");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true, imports: 0 });
});
