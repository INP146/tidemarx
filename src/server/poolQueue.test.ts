import { expect, it } from "vitest";
import { createPoolQueue, PRIORITY } from "./poolQueue";

/** 一件要手动放行的事。 */
function job(name: string, log: string[]) {
  let finish!: () => void;
  const done = new Promise<void>((r) => (finish = r));
  return { finish, run: async () => (log.push(name), await done) };
}

it("runs one at a time: most urgent first, then in order of arrival, without interrupting the current one", async () => {
  const run = createPoolQueue();
  const log: string[] = [];
  const [a, b, c, d] = ["a", "b", "c", "d"].map((n) => job(n, log));
  const all = [run(PRIORITY.scheduled, a!.run), run(PRIORITY.scheduled, b!.run), run(PRIORITY.scheduled, c!.run), run(PRIORITY.user, d!.run)];
  for (const j of [b, c, d]) j!.finish();
  await new Promise((r) => setTimeout(r));
  expect(log).toEqual(["a"]);
  a!.finish();
  await Promise.all(all);
  expect(log).toEqual(["a", "d", "b", "c"]);
});

it("goes on after a failure and hands the error back", async () => {
  const run = createPoolQueue();
  const failed = run(PRIORITY.scheduled, () => Promise.reject(new Error("boom")));
  const next = run(PRIORITY.scheduled, async () => "ok");
  await expect(failed).rejects.toThrow("boom");
  expect(await next).toBe("ok");
});
