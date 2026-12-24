import { z } from "zod";
import type { UserProfile } from "./api";
import { userIdSchema } from "./userId";

// 采集（twscrape worker）相关的接口约定。设计见 docs/architecture.md“以后的数据源”。
// “采集账号”（CollectorLogin）指登录到 worker 里、用来发请求的 X 账号；
// “被追踪的账号”是 /api/accounts 里那些，两者可以是同一个号（self 采集）。
// 拉列表默认用小号池（被追踪的账号自己不发请求）；锁推账号小号看不到，要改成 self，用它自己的登录拉。

// ---- cookie ----

/** twscrape 用 cookie 登录只需要这两项；其余 cookie 不上传。 */
export const xCookiesSchema = z.object({
  authToken: z.string().regex(/^[0-9a-f]{40}$/i, "auth_token 应是 40 位十六进制"),
  ct0: z.string().regex(/^[0-9a-f]{32,}$/i, "ct0 应是至少 32 位十六进制"),
});
export type XCookies = z.infer<typeof xCookiesSchema>;

export class CookieParseError extends Error {}

/**
 * 从用户粘贴的文本里取出 auth_token 和 ct0。支持：
 * - 请求头里的 Cookie 字符串：`auth_token=…; ct0=…`（可带 `Cookie:` 前缀）
 * - Cookie-Editor / EditThisCookie 导出的 JSON 数组：`[{ "name": "auth_token", "value": "…" }, …]`
 * - JSON 对象：`{ "auth_token": "…", "ct0": "…" }`
 * - Netscape 的 cookies.txt（每行用 Tab 分成 7 列，第 6、7 列是名字和值）
 * 出错时抛 CookieParseError，message 直接给用户看。
 */
export function parseXCookies(text: string): XCookies {
  const trimmed = text.trim();
  if (!trimmed) throw new CookieParseError("还没有粘贴 cookie");
  const pairs = trimmed.startsWith("[") || trimmed.startsWith("{") ? fromJson(trimmed) : fromText(trimmed);
  const authToken = pairs.get("auth_token");
  const ct0 = pairs.get("ct0");
  const missing = [!authToken && "auth_token", !ct0 && "ct0"].filter(Boolean);
  if (missing.length > 0) throw new CookieParseError(`没有找到 ${missing.join(" 和 ")}`);
  const parsed = xCookiesSchema.safeParse({ authToken, ct0 });
  if (!parsed.success) throw new CookieParseError(parsed.error.issues.map((i) => i.message).join("；"));
  return parsed.data;
}

function fromJson(text: string): Map<string, string> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new CookieParseError("看起来是 JSON，但格式不对");
  }
  const pairs = new Map<string, string>();
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item && typeof item === "object" && "name" in item && "value" in item) {
        const { name, value } = item as { name: unknown; value: unknown };
        if (typeof name === "string" && typeof value === "string") pairs.set(name, value.trim());
      }
    }
  } else if (data && typeof data === "object") {
    for (const [name, value] of Object.entries(data)) if (typeof value === "string") pairs.set(name, value.trim());
  }
  return pairs;
}

function fromText(text: string): Map<string, string> {
  const pairs = new Map<string, string>();
  const lines = text.split(/\r?\n/);
  // cookies.txt：注释行以 # 开头（#HttpOnly_ 前缀的也是 cookie 行），有效行是 7 列。
  if (lines.some((l) => l.split("\t").length === 7)) {
    for (const line of lines) {
      const cols = line.split("\t");
      if (cols.length === 7) pairs.set(cols[5]!.trim(), cols[6]!.trim());
    }
    return pairs;
  }
  const header = text.replace(/^\s*cookie\s*:\s*/i, "");
  for (const part of header.split(/[;\n]/)) {
    const eq = part.indexOf("=");
    if (eq > 0) pairs.set(part.slice(0, eq).trim(), stripQuotes(part.slice(eq + 1).trim()));
  }
  return pairs;
}

const stripQuotes = (v: string) => (v.length >= 2 && v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v);

// ---- 代理 ----

/**
 * 采集账号的代理（可选）：http、https 或 socks5，可带用户名和密码，必须写端口。
 * 密码里的 @ : / 要按 URL 编码（%40 等）。socks5 由 twscrape 改成 socks5h，域名在代理那边解析。
 * worker 里也有同一个正则（collector/src/tidemarx_worker/protocol.py），契约样例保证两边一致。
 */
export const PROXY_PATTERN = /^(http|https|socks5|socks5h):\/\/(?:[^\s:@/]+(?::[^\s@/]*)?@)?(?:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*|\[[0-9A-Fa-f:.]+\]):[0-9]{1,5}$/;
export const proxySchema = z.string().regex(PROXY_PATTERN, "代理要写成 socks5://主机:端口 或 http://用户名:密码@主机:端口");

/** 去掉用户输入两边的空白和末尾的 /，协议名转小写；不做校验。 */
export function normalizeProxy(input: string): string {
  return input.trim().replace(/\/+$/, "").replace(/^[A-Za-z0-9]+(?=:\/\/)/, (m) => m.toLowerCase());
}

// ---- 请求体 ----

/** 采集账号的用途：小号（查资料、拉公开账号的列表），或者采集某个被追踪账号自己的列表（登录的必须就是它）。 */
export const collectorRoleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("alt") }),
  z.object({ kind: z.literal("self"), accountId: userIdSchema }),
]);
export type CollectorRole = z.infer<typeof collectorRoleSchema>;

/** X 的 handle（不带 @）：1–15 位字母、数字、下划线。 */
export const handleSchema = z.string().regex(/^[A-Za-z0-9_]{1,15}$/, "handle 只能是 1–15 位字母、数字或下划线");

/** 去掉用户输入里的空白、开头的 @ 和 x.com 链接前缀，不做校验。 */
export function normalizeHandle(input: string): string {
  return input
    .trim()
    .replace(/^(https?:\/\/)?(www\.)?(x|twitter)\.com\//i, "")
    .replace(/^@/, "")
    .replace(/[/?#].*$/, "");
}

/**
 * POST /api/collector/logins：添加一个采集账号。
 * twscrape 没有“当前登录的是谁”的查询，项目也不自己拼请求（见 AGENTS.md），所以 cookie 属于谁由用户说明：
 * 小号手填 handle（worker 用它查出 ID）；self 采集不用填，就是被追踪的那个账号。
 * worker 无法核实 cookie 真的属于这个号，填错是用户的责任。
 */
export const addLoginBodySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("alt"), username: handleSchema, cookies: xCookiesSchema, proxy: proxySchema.nullable().optional() }),
  z.object({ kind: z.literal("self"), accountId: userIdSchema, cookies: xCookiesSchema, proxy: proxySchema.nullable().optional() }),
]);
export type AddLoginBody = z.infer<typeof addLoginBodySchema>;

/**
 * 按 handle 开始追踪一个账号，分两步：
 * - POST /api/collector/accounts/preview { username, fromX }：找出这个人（AccountPreview），给用户看是不是要找的号。
 *   先看本地的资料（采集、查资料时存下的）；本地没有，或者 fromX 为 true，才用小号去 X 上查，查到的存进资料。
 * - POST /api/collector/accounts { userId }：确认追踪这个人，用本地存着的资料（所以要先查过），不再请求 X。
 * 新账号还没有快照，第一次采集确认后作为基线。还没有快照的账号可以删掉：DELETE /api/collector/accounts/:accountId。
 */
export const previewAccountBodySchema = z.object({ username: handleSchema, fromX: z.boolean().optional() });
export const addAccountBodySchema = z.object({ userId: userIdSchema });
export type AddAccountBody = z.infer<typeof addAccountBodySchema>;

/** PUT /api/collector/accounts/:id/tracking 的请求体：停止追踪（数据留着）或恢复。 */
export const trackingBodySchema = z.object({ tracking: z.boolean() });
export type TrackingBody = z.infer<typeof trackingBodySchema>;

/** 按 handle 找到的人，确认追踪前给用户看。 */
export interface AccountPreview {
  /** 资料（profile.protected：锁推，小号看不到它的列表，要用它自己的号采集）。 */
  profile: UserProfile;
  /** local：本地存着的资料，看到的时间是 profile.seenAt，可能已经旧了；x：刚用小号从 X 上查的。 */
  source: "local" | "x";
  /** 资料里的人数，只有从 X 上查时才有。 */
  followersCount: number | null;
  friendsCount: number | null;
  /** 已经在追踪了。 */
  tracked: boolean;
}

/** PUT /api/collector/logins/:userId/cookies：cookie 失效后换一份（必须还是同一个号）。 */
export const replaceCookiesBodySchema = z.object({ cookies: xCookiesSchema });
export type ReplaceCookiesBody = z.infer<typeof replaceCookiesBodySchema>;

/** PUT /api/collector/logins/:userId/proxy：换代理或清掉（null）。保存前先用新代理请求一次，通了才保存。 */
export const setProxyBodySchema = z.object({ proxy: proxySchema.nullable() });
export type SetProxyBody = z.infer<typeof setProxyBodySchema>;

/** 拉列表用哪个池：alt 小号池（默认，只能拉公开账号），self 这个账号自己的登录（锁推账号只能这样）。 */
export const COLLECT_VIAS = ["alt", "self"] as const;
export type CollectVia = (typeof COLLECT_VIAS)[number];

/** 自动采集的间隔可选值（小时）。 */
export const COLLECT_INTERVALS = [3, 6, 12, 24] as const;

/** 下次采集时间在间隔上下随机浮动的百分比（0 = 不浮动），免得每次都在同样的钟点采、几个账号一直同时开始。 */
export const COLLECT_JITTERS = [0, 10, 15, 25] as const;

/**
 * PUT /api/collector/accounts/:accountId/auto：自动采集的开关、用哪个池、间隔和浮动。
 * 从关到开时，后端先试跑一次（只比对不写入），确认后才开始定时采集。
 */
export const autoCollectBodySchema = z.object({
  enabled: z.boolean(),
  via: z.enum(COLLECT_VIAS),
  intervalHours: z.union(COLLECT_INTERVALS.map((h) => z.literal(h))),
  jitterPercent: z.union(COLLECT_JITTERS.map((p) => z.literal(p))),
  /** 对齐到整点：下次采集落在设置的时区里 0 点起每隔一个间隔的整点之后（浮动只往后推）。见 docs/architecture.md「时区」。 */
  alignToDay: z.boolean(),
});
export type AutoCollectBody = z.infer<typeof autoCollectBodySchema>;

/** 同步分组的周期可选值（小时）：组里的账号多久轮一遍。 */
export const POST_GROUP_INTERVALS = [1, 3, 6, 12, 24] as const;

/** 默认分组：一直都在，不能删。 */
export const DEFAULT_POST_GROUP = 1;

/** 帖子的同步分组：组里的账号匀着轮流同步，intervalHours 一轮（docs/posts.md「同步分组」）。 */
export interface PostGroup {
  id: number;
  name: string;
  intervalHours: (typeof POST_GROUP_INTERVALS)[number];
  /** 组里有几个账号，其中几个还没同步过。 */
  accounts: number;
  neverSynced: number;
  /** 忙不过来：等得最久的账号已经几小时没同步，明显超过了周期。没有落后为空。 */
  overdueHours: number | null;
}

/** POST /api/collector/post-groups 新建，PUT /api/collector/post-groups/:id 改名、改周期。删除（DELETE）时组里的账号回到默认分组。 */
export const postGroupBodySchema = z.object({
  name: z.string().trim().min(1, "分组要有名字").max(20, "名字最多 20 个字"),
  intervalHours: z.union(POST_GROUP_INTERVALS.map((h) => z.literal(h))),
});
export type PostGroupBody = z.infer<typeof postGroupBodySchema>;

/** POST /api/collector/post-groups/assign：把一批账号放进一个分组，groupId 为空是移出、不再同步。逐个检查，各自成败。 */
export const assignPostGroupBodySchema = z.object({
  accountIds: z.array(userIdSchema).min(1).max(10_000),
  groupId: z.number().int().positive().nullable(),
});
export type AssignPostGroupBody = z.infer<typeof assignPostGroupBodySchema>;

/** 没能放进去的账号和原因；其余的都已经生效。 */
export interface AssignPostGroupResult {
  failed: { accountId: string; message: string }[];
}

/**
 * PUT /api/collector/accounts/:accountId/posts：帖子放在哪个同步分组里（空 = 不同步）、用哪个池。
 * 没有试跑：帖子一页一页地收，不用和以前的比对，从没同步过的加入后先同步。四个开关是存哪些；关掉的以后不存，已经存下的留着。
 */
export const postCollectBodySchema = z
  .object({
    groupId: z.number().int().positive().nullable(),
    via: z.enum(COLLECT_VIAS),
    originals: z.boolean(),
    replies: z.boolean(),
    reposts: z.boolean(),
    media: z.boolean(),
  })
  .refine((b) => b.groupId === null || b.originals || b.replies || b.reposts, "至少选一种要存的帖子");
export type PostCollectBody = z.infer<typeof postCollectBodySchema>;

/** POST /api/collector/accounts/:accountId/posts/sync：现在就同步一次。full：全量扫描，翻到 X 不再给为止。 */
export const postSyncBodySchema = z.object({ full: z.boolean() });
export type PostSyncBody = z.infer<typeof postSyncBodySchema>;

// POST /api/collector/accounts/:accountId/trial          重新试跑
// POST /api/collector/accounts/:accountId/trial/confirm  确认试跑结果：写入这次快照，开始定时采集
// DELETE /api/collector/logins/:userId                    删除采集账号（worker 里的 cookie 一起删掉）

// ---- 响应 ----

export interface CollectorLogin {
  /** 这份 cookie 登录的 X 账号：添加时 worker 按用户填的 handle（self 采集就是被追踪账号的 ID）查出来，无法核实 cookie 真的属于它。 */
  userId: string;
  username: string;
  displayName: string;
  role: CollectorRole;
  /** 这个账号发请求用的代理，密码换成了 ***（完整的只存在 worker 里）；没有代理为空，走本机网络。 */
  proxy: string | null;
  /** active：可用；rate_limited：被限流，limitedUntil 之后恢复；invalid：cookie 失效，要重新粘贴。 */
  status: "active" | "rate_limited" | "invalid";
  limitedUntil: string | null;
  lastUsedAt: string | null;
  addedAt: string;
}

/** 一次采集进行到哪了（worker 报上来的，只在内存里，不入库）。 */
export interface CollectProgress {
  phase: "profile" | "followers" | "following";
  /** 已经拉到的人数。 */
  followers: number;
  following: number;
  /** 资料里显示的人数，拉完资料后才有。 */
  reported: { followers: number; following: number } | null;
  /** 最近一次有进展的时间。很久不动，多半是在等 X 的限流。 */
  updatedAt: string;
}

/** 试跑结果里一种关系的情况。 */
export interface TrialKind {
  /** 这次拉到的人数。 */
  fetched: number;
  /** 资料里显示的人数（followers_count / friends_count）。 */
  reported: number;
  /**
   * 上一次写入的采集里，资料人数比拉到的多几个（缺口）；之前没有写入过采集为空。
   * 被封、停用的号计数里还算着、列表里不返回，所以缺口通常不是 0，但应该稳定。
   */
  previousGap: number | null;
  /**
   * 列表看起来是否完整（规则在后端 looksComplete）：缺口和上一次比没有突然变大；没有上一次时，缺口本身要很小。
   * 定时采集不完整就不写入；试跑不完整也可以确认，由用户看着比对结果判断。
   */
  complete: boolean;
  followed: number;
  unfollowed: number;
  refollowed: number;
}

export interface TrialResult {
  takenAt: string;
  /** 上一次快照的时间，比对就是和它比；账号还没有快照时为空，这次就是基线（不算变化，只看人数）。 */
  previousTakenAt: string | null;
  follower: TrialKind;
  following: TrialKind;
}

export type TrialState =
  | { status: "running"; startedAt: string }
  | { status: "ready"; result: TrialResult }
  | { status: "failed"; at: string; message: string };

/** 一个被追踪账号的自动采集状态。 */
export interface AutoCollect {
  accountId: string;
  /** 有一次采集（含试跑）正在进行或排队。 */
  running: boolean;
  via: CollectVia;
  intervalHours: (typeof COLLECT_INTERVALS)[number];
  jitterPercent: (typeof COLLECT_JITTERS)[number];
  /** 对齐到整点（见 autoCollectBodySchema）。 */
  alignToDay: boolean;
  /** off：关闭（默认）；trial：已打开，等试跑结果确认；on：定时采集中。 */
  phase: { kind: "off" } | { kind: "trial"; trial: TrialState } | { kind: "on"; nextRunAt: string };
  /** skipped：走小号池时对方锁推了，这次没采（不算失败）。 */
  lastRun: { at: string; status: "ok" | "failed" | "skipped"; message: string | null } | null;
}

/** 一个被追踪账号的帖子同步。 */
export interface PostCollect {
  accountId: string;
  /** 在哪个同步分组里；空 = 不同步。 */
  groupId: number | null;
  via: CollectVia;
  originals: boolean;
  replies: boolean;
  reposts: boolean;
  media: boolean;
  /** 正在进行的一次。waitingUntil：小号被限流或出错后等着重试，到这个时间再继续。 */
  running: { startedAt: string; full: boolean; pages: number; itemsNew: number; waitingUntil: string | null } | null;
  /** partial：同步完了，但有些帖子还没拿到内容，之后慢慢补。 */
  lastRun: { at: string; status: "ok" | "partial" | "failed" | "skipped"; message: string | null; itemsNew: number } | null;
  /** 还在等着补的帖子数。 */
  pendingGaps: number;
}

/** 有哪几类数据（docs/modules.md）。加一类就加在这里。 */
export const DATA_KINDS = ["follows", "posts"] as const;
export type DataKind = (typeof DATA_KINDS)[number];

/** 组里的一个账号在这一轮的情况。partial 算在 ok 里；running 含等限流、等重试的。 */
export interface RoundMember {
  accountId: string;
  username: string;
  state: "ok" | "failed" | "skipped" | "running" | "remaining";
  /** 还没轮到的是预计什么时候开始，其余是最近一次什么时候开始的。 */
  at: string;
}

/**
 * 一个同步分组这一轮进行到哪了。组里每个账号都同步过一次算一轮（docs/posts.md「这一轮到哪了」）。
 */
export interface PostGroupProgress extends PostGroup {
  round: {
    /** 这一轮什么时候开始的；还没同步过为空。 */
    startedAt: string | null;
    /** 剩下的都开始过一遍的预计时间；没有剩下的为空。 */
    endsAt: string | null;
  };
  /** 组里的每个账号：先是这一轮轮过的（按先后），再是正在同步的，最后是还没轮到的（按轮到的先后）。 */
  members: RoundMember[];
  /** 下一个（可能是下一轮的第一个）预计什么时候开始，已经过了就是马上；都在同步为空。 */
  next: { accountId: string; username: string; at: string } | null;
  /** 上一个账号还没做完，做完才开始下一个。 */
  waitingForPrevious: boolean;
}

/** 关注的定时采集：每个账号各自定时。 */
export interface FollowSchedule {
  /** 定时采集中的账号数。 */
  accounts: number;
  /** 最先到点的几个；at 已经过了就是马上。 */
  upcoming: { accountId: string; username: string; at: string }[];
}

/** 时间线没给内容、等着逐条去查的帖子（全站一起算）。 */
export interface PostGapsProgress {
  pending: number;
  /** 其中现在就能查的；其余的查过没成，在等下次再试。 */
  due: number;
  /** 每隔几分钟查一批、一批最多几条。 */
  everyMinutes: number;
  batch: number;
}

/** GET /api/collector/activity：任务页的“进度”里，除了正在进行的采集（/runs?state=running）以外的。不经过 worker，可以常查。 */
export interface CollectorActivity {
  postGroups: PostGroupProgress[];
  follows: FollowSchedule;
  gaps: PostGapsProgress;
}

/** 有哪些状态的采集可以筛。finished 含失败和跳过的，failed 不含跳过的。 */
export const RUN_STATES = ["running", "finished", "failed"] as const;
export type RunState = (typeof RUN_STATES)[number];

/** GET /api/collector/runs?kind=&state=&offset=&limit=，从新到旧。 */
export interface CollectRunPage {
  total: number;
  offset: number;
  items: CollectRun[];
}

/** 任务中心里的一次采集，数据来自 collect_runs。 */
export type CollectRun = {
  runId: number;
  accountId: string;
  username: string;
  /** 这次用哪个池拉的。 */
  via: CollectVia;
  startedAt: string;
  /** 是这个账号这一类最近的一次：只有它失败了才值得重试。 */
  latest: boolean;
} & (FollowRun | PostRun);

/** 帖子的一次同步。full：全量扫描。进度都在库里，重启后接着跑。 */
export interface PostRun {
  kind: "posts";
  purpose: "scheduled" | "manual" | "full";
  /** 从头算起翻了几页、看到多少条（含设置里不存的）、其中新存下多少。 */
  pages: number;
  itemsSeen: number;
  itemsNew: number;
  /** 翻够几页就算完（第一次同步）；不限为空。 */
  pageLimit: number | null;
  /** 全量扫描大约要看多少条：资料里的帖子数，但 X 最多给到大约 3200 条。不知道、或者不是全量扫描为空。 */
  itemsExpected: number | null;
  state:
    /** waitingUntil：小号被限流或出错后等着，到这个时间再继续。failures：连续出错几次。 */
    | { status: "running"; queued: boolean; waitingUntil: string | null; failures: number }
    /** partial：同步完了，但有些帖子还没拿到内容，之后慢慢补。 */
    | { status: "ok" | "partial" | "failed" | "skipped"; finishedAt: string; message: string | null };
}

/** 关注的一次采集。进行中的进度来自内存（服务重启后没跑完的记为中断）。 */
export interface FollowRun {
  kind: "follows";
  purpose: "trial" | "scheduled";
  state:
    | {
        status: "running";
        /** 还在排队：小号池一次只采一个账号，前面的采完才轮到它。 */
        queued: boolean;
        progress: CollectProgress | null;
      }
    | {
        /** skipped：走小号池时对方锁推了，这次没采（不算失败）。 */
        status: "ok" | "failed" | "skipped";
        finishedAt: string;
        /** 失败或跳过的原因；成功时为空。 */
        message: string | null;
        /** 和上一次快照的比对结果；没拉到列表就失败的为空。 */
        result: TrialResult | null;
        /** 写入快照了没有：定时采集成功即写入；试跑要等确认。 */
        written: boolean;
        /** 试跑的结果还在等确认（确认后写入，关掉或重新试跑就作废）。 */
        awaitingConfirm: boolean;
      };
}

/** GET /api/collector 的响应。 */
export interface CollectorOverview {
  /** worker 没运行时，只能导入归档，不能自动采集、不能补全资料。 */
  worker: { status: "ok"; twscrapeVersion: string } | { status: "unreachable"; message: string };
  logins: CollectorLogin[];
  /** 每个被追踪的账号一项，顺序同 /api/accounts。 */
  autoCollect: AutoCollect[];
  /** 帖子的同步，同样每个账号一项。 */
  posts: PostCollect[];
  /** 帖子的同步分组，默认分组在最前。 */
  postGroups: PostGroup[];
}
