import { afterEach, beforeEach, expect, it } from "vitest";
import { createApi } from "./app";
import { type DB, openDatabase } from "./db";

let db: DB;
let api: ReturnType<typeof createApi>;
beforeEach(() => {
  db = openDatabase(":memory:");
  api = createApi(db);
});
afterEach(() => db.close());

const post = (body: unknown) =>
  api.request("/snapshots", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const snapshot = {
  account: { id: "100", username: "me", displayName: "Me" },
  takenAt: "2026-01-01T00:00:00.000Z",
  followers: ["2", "1"],
  following: [],
};

it("reports healthy once migrations are applied", async () => {
  const res = await api.request("/health");
  expect(await res.json()).toEqual({ ok: true, snapshots: 0 });
});

it("imports a snapshot", async () => {
  const res = await post({ source: "archive", snapshot });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ baseline: true, follower: { followed: 2, total: 2 } });
});

it("returns 409 for a snapshot that is not newer", async () => {
  await post({ source: "archive", snapshot });
  const res = await post({ source: "archive", snapshot });
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({ error: "not-newer" });
});

it("validates the body", async () => {
  for (const body of [
    {},
    { source: "archive", snapshot: { ...snapshot, followers: [2, 1] } },
    { source: "archive", snapshot: { ...snapshot, followers: ["1", "1"] } },
    { source: "graphql", snapshot },
  ]) {
    expect((await post(body)).status).toBe(400);
  }
  const res = await api.request("/snapshots", { method: "POST", body: "not json" });
  expect(res.status).toBe(400);
});
