import type { Hono } from "hono";
import { z } from "zod";
import { eventDirectionSchema, eventTypeSchema, type PeopleSearchPage, type PersonEventPage, type PersonSummary } from "../shared/api";
import { userIdSchema } from "../shared/userId";
import { accountSummary } from "./accountSummary";
import type { DB } from "./db";
import { filterTimeline, followTimeline, hasFollowEvents } from "./follows/timeline";
import { handleHistory, handleTakenOver } from "./handles";
import { fail, listParam, pageQuerySchema } from "./http";
import { countPersonPosts } from "./posts/read";
import { getProfile, searchPeople } from "./profiles";

// 一个人在全站的数据：各类数据在这里拼到一起，给详情页用（docs/modules.md「详情页」）。不限于被追踪的账号。

/** 库里有什么和这个人有关的数据；什么都没有为空。 */
export function personSummary(db: DB, userId: string): PersonSummary | undefined {
  const account = accountSummary(db, userId) ?? null;
  const hasEvents = hasFollowEvents(db, userId);
  const posts = countPersonPosts(db, userId);
  if (!account && !hasEvents && posts.posts + posts.replies === 0 && !getProfile(db, userId)) return undefined;
  return { userId, account, hasEvents, posts, handles: handleHistory(db, userId), handleTakenOver: handleTakenOver(db, userId) };
}

const eventsQuerySchema = pageQuerySchema.extend({
  /** 只看和这个人之间的。 */
  with: userIdSchema.optional(),
  direction: listParam(eventDirectionSchema),
  type: listParam(eventTypeSchema),
});
const searchQuerySchema = pageQuerySchema.extend({ q: z.string().max(200) });

export function addPeopleRoutes(api: Hono, db: DB) {
  /** 搜本地的人（handle（含曾用的）、名字、简介、ID），不会去查 X。 */
  api.get("/search/people", (c) => {
    const query = searchQuerySchema.safeParse(c.req.query());
    if (!query.success) return fail(c, 400, "bad-request", z.prettifyError(query.error));
    const { q, offset, limit } = query.data;
    let found = searchPeople(db, q, offset, limit);
    // 只有 ID、还没有资料的人（刚从归档导入的）搜不到名字，按完整的 ID 能找到。
    const id = q.trim();
    if (found.total === 0 && userIdSchema.safeParse(id).success && personSummary(db, id)) found = { total: 1, items: [{ userId: id, formerHandle: null }] };
    return c.json({ ...found, offset } satisfies PeopleSearchPage);
  });

  /** 只读库里的，不会因为打开一个地址就去查 X。 */
  api.get("/users/:userId", (c) => {
    const id = c.req.param("userId");
    if (!userIdSchema.safeParse(id).success) return fail(c, 400, "bad-request", `用户 ID 格式不对：${id}`);
    const person = personSummary(db, id);
    return person ? c.json(person) : fail(c, 404, "not-found", `没有这个人的数据：${id}`);
  });

  /** 和这个人有关的事件，从新到旧，可按方向和类型筛选。没有数据的人是空的，不是错误。 */
  api.get("/users/:userId/events", (c) => {
    const id = c.req.param("userId");
    if (!userIdSchema.safeParse(id).success) return fail(c, 400, "bad-request", `用户 ID 格式不对：${id}`);
    const query = eventsQuerySchema.safeParse(c.req.query());
    if (!query.success) return fail(c, 400, "bad-request", z.prettifyError(query.error));
    const { with: other, direction, type, offset, limit } = query.data;
    const { items, counts } = filterTimeline(followTimeline(db, id, other), id, { direction, type });
    return c.json({ total: items.length, counts, offset, items: items.slice(offset, offset + limit) } satisfies PersonEventPage);
  });
}
