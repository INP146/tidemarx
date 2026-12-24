import { z } from "zod";
import { type RelationKind, snapshotSchema } from "./snapshot";
import { userIdSchema } from "./userId";

// 前端和后端之间的接口约定，只在这里定义一次。

/** POST /api/snapshots 的请求体。 */
export const importBodySchema = z.object({
  source: z.literal("archive"),
  snapshot: snapshotSchema,
});
export type ImportBody = z.input<typeof importBodySchema>;
/** 快照来自哪里。浏览器只能上传归档；graphql 由采集服务（twscrape worker）拉取，只在后端产生。 */
export type SnapshotSource = "archive" | "graphql";

/** 列表页的四种列表：follower、following、两边都有的人（互关），以及在任一列表里出现过的所有人。 */
export const relationListSchema = z.enum(["follower", "following", "mutual", "seen"]);
export type RelationList = z.infer<typeof relationListSchema>;

/**
 * 某个人在某一时刻和账号的关系，四种互不重叠：互关、只有对方关注我、只有我关注对方、互不关注。
 * “出现过”列表按它筛选：过去（每次快照之后有过的状态，含现在）和现在各勾几种。
 */
export const relationStateSchema = z.enum(["mutual", "follower", "following", "none"]);
export type RelationState = z.infer<typeof relationStateSchema>;

/** 列表的排列方式：按关注（变化）的时间从新到旧，或从旧到新。列表页由服务端排，变化页在前端排。 */
export const listSortSchema = z.enum(["newest", "oldest"]);
export type ListSort = z.infer<typeof listSortSchema>;

/** 一次快照里某一种关系的变化。三组 ID 互不重叠，都从事件算出。 */
export interface KindChanges {
  /** 这次快照之后的人数。 */
  total: number;
  /** 新关注：这种关系里第一次出现的人，越靠前越晚关注。基线时为空。 */
  followed: string[];
  unfollowed: string[];
  /** 取关后又关注：之前某次快照记为取关、这次又出现的人，越靠前越晚关注。 */
  refollowed: string[];
  /**
   * 上面三组里，这次变化让双方成为互关或不再互关的人：新关注、取关又关注看变化之后另一种关系在不在，
   * 取关看变化之前在不在。顺序不定，只用来筛选。
   */
  mutual: string[];
}

/**
 * 一次快照带来的变化。GET /api/accounts/:id/snapshots 的每一项，
 * 也是 POST /api/snapshots 导入成功时响应里的 changes。
 */
export interface SnapshotChanges {
  snapshotId: number;
  source: string;
  takenAt: string;
  /** 上一次快照的时间；变化发生在它和 takenAt 之间。基线为 null。 */
  previousTakenAt: string | null;
  /** 这个账号的第一次快照：所有人都记为关注，时间下界未知，不列出 ID。 */
  baseline: boolean;
  follower: KindChanges;
  following: KindChanges;
}

/**
 * 核对一份比最新快照更早的快照（归档）时，某一种关系的结果。“没变过的人”是前后两次快照之间关系没变的人，
 * 这份快照必须和他们一致；变过的人在不在都说得通。
 */
export interface KindCheck {
  /** 这份快照里的人数。 */
  total: number;
  /** 拿来比的“没变过的人”（前后都在列表里的）人数。 */
  compared: number;
  /** 前后两次快照之间变过的人数，不检查。 */
  changed: number;
  /** 没变过、前后都在，这份快照里却没有的人。 */
  missing: string[];
  /** 这份快照里有，前后两份列表里都没有的人。 */
  extra: string[];
}

/** 核对的结果：快照的时间落在 previousTakenAt 和 nextTakenAt 这两次快照之间。什么都不写入。 */
export interface SnapshotCheck {
  takenAt: string;
  previousTakenAt: string;
  nextTakenAt: string;
  /** 两种关系都没有缺的、多的，顺序也一致。 */
  consistent: boolean;
  follower: KindCheck;
  following: KindCheck;
}

/**
 * POST /api/snapshots 成功时的响应：比最新快照新的照常导入；更早的只核对，不写事件
 * （见 docs/architecture.md「多个数据源混用」）。
 */
export type ImportResult = { outcome: "imported"; changes: SnapshotChanges } | { outcome: "checked"; check: SnapshotCheck };

/** GET /api/accounts 的每一项。 */
export interface AccountSummary {
  id: string;
  username: string;
  displayName: string;
  /** 开始追踪的时间；早先没记下的为空。 */
  addedAt: string | null;
  /** 停止追踪的时间：数据还在，不再采集。还在追踪为空。 */
  stoppedAt: string | null;
  snapshots: number;
  lastTakenAt: string | null;
  followers: number;
  following: number;
  /** 帖子：时间线存下了多少条，有没有开着同步。 */
  posts: { stored: number; enabled: boolean };
}

/**
 * 列表里的一个人，以及他最近一次关注发生的时间区间（互关列表里是成为互关的那次，即两边较晚的一次；
 * 出现过的人列表里是第一次出现的那次）。
 */
export interface RelationEntry {
  userId: string;
  /** 空 = 基线，不知道。 */
  notBefore: string | null;
  notAfter: string;
}

/** GET /api/accounts/:id/relations/:list 的响应。越靠前越晚关注（互关：越晚成为互关越靠前；出现过：越晚第一次出现越靠前）。 */
export interface RelationPage {
  total: number;
  offset: number;
  items: RelationEntry[];
}

// ---- 一个人在全站的数据（设计见 docs/modules.md「详情页」） ----

/** 连续看到某个人用同一个 handle 的一段：第一次和最后一次看到的时间。 */
export interface HandleObservation {
  username: string;
  firstSeenAt: string;
  lastSeenAt: string;
}

/**
 * GET /api/users/:userId 的响应：库里有哪些和这个人有关的数据，详情页据此决定显示什么。
 * 什么都没有时是 404，不会去查 X。资料另外用 POST /api/profiles 要。
 */
export interface PersonSummary {
  userId: string;
  /** 他是被追踪的账号时的概况；不是为空。 */
  account: AccountSummary | null;
  /** 有没有和他有关的事件（含基线）。 */
  hasEvents: boolean;
  /** 存下了他的多少帖子（含他转发的）、回复，和自己写的里带图片或视频的。没被追踪的人只有碰巧被引用、转发时带出来的。 */
  posts: { posts: number; replies: number; media: number };
  /** 看到过他用的 handle，从新到旧，第一个是现在的。改名发生在前后两段之间。 */
  handles: HandleObservation[];
  /** 他现在的 handle 后来又被看到在别人那里：多半已经改名，只是还没再看到他。 */
  handleTakenOver: boolean;
}

/**
 * 一次关注或取关：from 关注（取关）了 to，至少一方是被追踪的账号。
 * 两边都被追踪、各记了一次的已经合成一条，时间区间是两边的交集（src/server/follows/timeline.ts）。
 */
export interface FollowEvent {
  kind: "follow";
  type: "follow" | "unfollow";
  from: string;
  to: string;
  /** 空 = 基线：不是这时候关注的，只知道到 notAfter 时已经在关注。 */
  notBefore: string | null;
  notAfter: string;
  /** 之前取关过，这次又关注。 */
  again: boolean;
}

/** 被追踪账号的第一次快照，整份合成一条：当时有多少关注者、正在关注多少人。 */
export interface FollowBaseline {
  kind: "follow-baseline";
  accountId: string;
  takenAt: string;
  followers: number;
  following: number;
}

/** 事件时间线里的一条。以后别的类有自己的 kind。 */
export type PersonEvent = FollowEvent | FollowBaseline;

/** 事件是谁做的：out 是这个人对别人，in 是别人对这个人。第一次快照两边都有，两种都算。 */
export const eventDirectionSchema = z.enum(["out", "in"]);
export type EventDirection = z.infer<typeof eventDirectionSchema>;

/** 事件的类型，互不重叠。baseline：第一次看到时已经在关注（含被追踪账号的第一次快照）。 */
export const eventTypeSchema = z.enum(["followed", "unfollowed", "refollowed", "baseline"]);
export type EventType = z.infer<typeof eventTypeSchema>;

/** GET /api/users/:userId/events?with=&direction=&type=&offset=&limit= 的响应，从新到旧。 */
export interface PersonEventPage {
  /** 筛选之后的条数。 */
  total: number;
  /** 筛选菜单上的条数：all 不筛选；每个选项的条数按另一组现在的筛选算。 */
  counts: { all: number; direction: Record<EventDirection, number>; type: Record<EventType, number> };
  offset: number;
  items: PersonEvent[];
}

/** GET /api/search/people?q=&offset=&limit= 的响应：按 handle、名字、简介、ID 搜本地的人，最像的在前。 */
export interface PeopleSearchPage {
  total: number;
  offset: number;
  /** formerHandle：靠曾用的 handle 找到的，是哪一个；否则为空。 */
  items: { userId: string; formerHandle: string | null }[];
}

// ---- 帖子（设计见 docs/posts.md） ----

/** posts：原创、引用、转发；replies：回复。 */
export const feedFilterSchema = z.enum(["posts", "replies", "media"]);
export type FeedFilter = z.infer<typeof feedFilterSchema>;

export interface PostMedia {
  id: number;
  kind: "photo" | "video" | "gif";
  /** done：下载到本地了，用 /api/media/<id> 看。其余的从 X 加载：pending 等着下载，failed 下载不了，skipped 设置里没要。 */
  status: "done" | "pending" | "failed" | "skipped";
  /** X 上的地址。 */
  url: string;
  altText: string | null;
  width: number | null;
  height: number | null;
}

/** GET /api/media、POST /api/media/retry 的响应：全站图片和视频下载到哪了。 */
export interface MediaStorage {
  /** 下载好的个数和总大小。 */
  done: number;
  bytes: number;
  pending: number;
  /** 试过几次都不行、或者 X 上已经没有的。 */
  failed: number;
  /** 设置里没要的。 */
  skipped: number;
  /** 所在磁盘还剩多少；还没下载过为空。 */
  freeBytes: number | null;
  /** 现在停着的原因：还有要下载的但下载不了（磁盘不够、连不上），或者指定的目录不在（外接盘没插）。 */
  paused: string | null;
}

export type MediaKind = "photo" | "video" | "gif";

/** GET /api/media/activity：图片和视频现在下载到哪了。 */
export interface MediaActivity {
  /** 正在下载的。total：文件多大，服务器没说为空。 */
  active: { id: number; postId: string; authorId: string; kind: MediaKind; bytes: number; total: number | null }[];
  /** 现在这一批：从开始下载到没有要下载的为止。没在下载为空。 */
  batch: {
    startedAt: string;
    /** 下载好的个数；没成的（之后再试，或者放弃了）；一共收到多少，含正在下载的。 */
    done: number;
    failed: number;
    bytes: number;
  } | null;
  /** 最近几秒的速度。 */
  bytesPerSecond: number;
  /** 等着下载的，含正在下载的。 */
  pending: Record<MediaKind, number>;
  /** pending 里出过错、还没到时间再试的，和其中最早什么时候再试。 */
  retrying: number;
  retryAt: string | null;
  /** 不再自动试的。 */
  failed: number;
  /** 同 MediaStorage.paused。 */
  paused: string | null;
}

/** 互动数，看到这条帖子时的；X 没给为空。 */
export interface PostStats {
  replies: number | null;
  reposts: number | null;
  quotes: number | null;
  likes: number | null;
  views: number | null;
}

/** 存下的一条帖子。作者的资料另外用 POST /api/profiles 要。 */
export interface Post {
  id: string;
  authorId: string;
  /** 原文，链接是 t.co 短链。回复的开头可能带着 @对方，末尾可能带着媒体或引用的短链。 */
  text: string;
  links: BioLink[];
  postedAt: string;
  /** 内容和互动数是什么时候看到的。 */
  seenAt: string;
  /** 是回复时，回复哪条、回复谁。postId 为空：原帖已经看不到了；username：本地知道他的 handle 才有。 */
  replyTo: { postId: string | null; userId: string | null; username: string | null } | null;
  /** 引用了哪条；quoted 是它的内容，没存下（或者已经是被引用的那层）为空。 */
  quotedId: string | null;
  quoted: Post | null;
  media: PostMedia[];
  stats: PostStats;
}

/** 时间线上的一条：by 发的帖子，或者 by 转发了 post。 */
export interface FeedItem {
  /** 转发是转发自己的 ID，其余就是帖子的 ID。 */
  id: string;
  kind: "post" | "repost";
  by: string;
  at: string;
  postId: string;
  post: Post | null;
  /** 转发的原帖没有内容（post 为空）时：还在等着补，还是拿不到。 */
  missing: "pending" | "unavailable" | null;
}

/** GET /api/posts、/api/users/:id/posts?filter=&before=&limit=，从新到旧。next 放进下一次的 before；为空就是到底了。 */
export interface FeedPage {
  items: FeedItem[];
  next: string | null;
  /** 一共多少条，只有搜索（GET /api/search/posts?q=&before=&limit=）给。 */
  total?: number;
}

/** GET /api/posts/:id。above：它回复的一串，从最早的开始；replies：对它的回复，从旧到新。都只有存下来的。 */
export interface PostThread {
  post: Post;
  above: Post[];
  replies: Post[];
}

// ---- 整站的统计和通知（设计见 docs/modules.md「统计、通知」） ----

/** GET /api/stats 的响应。 */
export interface SiteStats {
  /** 在追踪的、停止追踪了（数据还在）的账号数。 */
  accounts: { tracked: number; stopped: number };
  /** 存了多少人的资料；unavailable：其中 X 上已经查不到的。 */
  profiles: { total: number; unavailable: number };
  /** 关注这一类：有快照的账号、快照、在名单里出现过的人、记下的关注和取关（不含基线）。 */
  follows: { accounts: number; snapshots: number; people: number; followed: number; unfollowed: number };
  /**
   * 帖子这一类：存了时间线的账号、它们自己写的和转发的、存下内容的帖子（含被引用、被转发的原帖）、
   * 图片和视频（共多少、下载了多少、占多少字节）、时间线提到但还没拿到内容的。
   */
  posts: { accounts: number; own: number; reposts: number; stored: number; media: number; mediaSaved: number; mediaBytes: number; gaps: number };
}

export interface DiskSpace {
  freeBytes: number;
  totalBytes: number;
}

/** GET /api/stats/storage 的响应：数据占了多少空间、被什么占的。不含程序本身和日志。 */
export interface SiteStorage {
  /** 图片、视频、GIF 只算下载好的。database 含采集服务的库；backups 是升级数据前的备份。 */
  parts: Record<"photo" | "video" | "gif", { files: number; bytes: number }> & Record<"database" | "backups", { bytes: number }>;
  /** 每个账号带来的图片和视频（时间线上的、转发的原帖、引用的），从大到小。同一条由几个账号带来时只存一份，这里各算一次，所以加起来可能比总数大。 */
  accounts: { id: string; files: number; bytes: number }[];
  /** 最大的几个文件。 */
  largest: { id: number; postId: string; authorId: string; kind: "photo" | "video" | "gif"; bytes: number; postedAt: string }[];
  /** 最近 recentDays 天发布或转发的帖子带来的图片和视频，用来估算平常的增长。 */
  recentBytes: number;
  recentDays: number;
  /** 图片和视频的盘剩余低于这么多就停止下载。 */
  reservedBytes: number;
  /** 数据库所在的盘；读不到为空。 */
  disk: DiskSpace | null;
  /** 图片和视频所在的盘；和数据库同一块是 "same"，读不到（外接盘没插）为空。 */
  mediaDisk: DiskSpace | "same" | null;
}

/** 一个账号的一次有变化的快照。gained 含取关后又关注的。 */
export interface FollowNotice {
  kind: "follow-changes";
  accountId: string;
  snapshotId: number;
  previousSnapshotId: number;
  takenAt: string;
  previousTakenAt: string;
  follower: { gained: number; lost: number };
  following: { gained: number; lost: number };
}

/** GET /api/notifications?offset=&limit= 的响应，从新到旧。以后别的类有自己的 kind。 */
export interface NoticePage {
  total: number;
  offset: number;
  items: FollowNotice[];
}

/** 失败时的响应（4xx）。message 直接给用户看。 */
export interface ApiError {
  error: string;
  message: string;
}

// ---- 资料（名字、头像） ----

/** POST /api/profiles：要这些人的资料。缺的（或很久没更新的）由后端排队交给采集服务去查。 */
export const profilesBodySchema = z.object({
  ids: z.array(userIdSchema).min(1).max(500),
  /**
   * 要详情页显示的全部项目：旧版本存下的资料没有横幅、人数等，缺了也去查一次。
   * 只有详情页用；列表不带，免得升级后一翻列表就多出几千个请求。
   */
  details: z.boolean().default(false),
});
export type ProfilesBody = z.input<typeof profilesBodySchema>;

export interface BioLink {
  shortUrl: string;
  url: string;
  display: string;
}

export interface UserProfile {
  userId: string;
  /** 最近一次看到的资料；从没查到过（只知道 X 上没有这个人）时为空。 */
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  protected: boolean;
  /** 简介原文，链接是 t.co 短链；从没查到过时为空。 */
  description: string | null;
  /** 简介里每个短链对应的原地址和显示文字（X 给的），前端按短链原样替换，不自己从文字里找网址。 */
  descriptionLinks: BioLink[];
  /** 认证标记：blue 蓝标、business 金标（机构）、government 灰标（政府）。 */
  verified: "blue" | "business" | "government" | null;
  /** 横幅，X 给的原地址，没带尺寸（显示时在后面加 `/1500x500`）；没有或还不知道为空。 */
  bannerUrl: string | null;
  /** 所在地原文，没填是空字符串；还不知道为空。 */
  location: string | null;
  joinedAt: string | null;
  /** X 资料里显示的数字（不是我们存了多少），seenAt 时看到的；还不知道为空。 */
  followersCount: number | null;
  followingCount: number | null;
  postsCount: number | null;
  /** unavailable：X 上查不到（注销、被封或不存在，分不清），资料是上次看到的。 */
  status: "ok" | "unavailable";
  seenAt: string | null;
  checkedAt: string;
}

export interface ProfilesResponse {
  /** 库里有的资料（请求里的 ID 不一定都有）。 */
  profiles: Record<string, UserProfile>;
  /** 正在排队查的 ID：过几秒再要一次就可能有了。没在这里的缺资料 ID 暂时查不了（没有小号、被限流等），不用再催。 */
  pending: string[];
}

// ---- 全站设置（时区见 docs/architecture.md「时区」） ----

/** 是不是一个可用的 IANA 时区名（浏览器和 Node 的 Intl 都认）。 */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone.length > 0;
  } catch {
    return false;
  }
}

/** PUT /api/settings/time-zone：按哪个时区算日子；null = 跟着服务器的时区。 */
export const timeZoneBodySchema = z.strictObject({
  timeZone: z.string().max(64).refine(isTimeZone, "不认识这个时区").nullable(),
});
export type TimeZoneBody = z.infer<typeof timeZoneBodySchema>;

/** GET /api/settings 的响应。 */
export interface SiteSettings {
  /** 实际用的时区：设过就是设的那个，没设过是服务器的。 */
  timeZone: string;
  /** 设置里存的；null = 没设过，跟着服务器。 */
  chosenTimeZone: string | null;
  /** 服务器所在的时区。 */
  serverTimeZone: string;
}

// ---- 登录（设计见 docs/architecture.md「登录」） ----

/** POST /api/auth/login 的请求体。 */
export const loginBodySchema = z.strictObject({ password: z.string().min(1).max(1024) });
export type LoginBody = z.input<typeof loginBodySchema>;

/** GET /api/auth/session：不用登录也能查，登录页据此决定显示什么。 */
export interface AuthStatus {
  authenticated: boolean;
  /** 服务器上还没用 `tidemarx password` 设过密码时为 false，这时谁也登录不了。 */
  passwordSet: boolean;
}

/** 没登录或会话过期时，除 /api/auth/* 以外的接口都返回 401 和这个错误码。 */
export const UNAUTHORIZED = "unauthorized";
