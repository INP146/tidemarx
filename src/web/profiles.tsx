import "linkify-plugin-hashtag";
import "linkify-plugin-mention";
import Linkify from "linkify-react";
import type { Opts } from "linkifyjs";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { FiLock, FiUser } from "react-icons/fi";
import { MdVerified } from "react-icons/md";
import type { BioLink, ProfilesBody, ProfilesResponse, UserProfile } from "../shared/api";
import { sendJson } from "./api";

// 资料（名字、头像、简介）的前端缓存。页面上每个 UserCell 用 useProfile 要自己的资料，
// 同一时刻要的 ID 攒成一批 POST /api/profiles；后端说还在排队查的，过几秒再要一次，直到不再排队。
// 后端负责去重、限流和重查的节奏（src/server/profiles.ts），这里只管别重复要。

const FLUSH_MS = 30;
const RETRY_MS = 4000;
const CHUNK = 500;

class ProfileStore {
  private readonly profiles = new Map<string, UserProfile>();
  /** 已经要过的 ID（要过就不再要，除非后端说还在排队）；值是要没要过详情页的项目（ProfilesBody.details）。 */
  private readonly asked = new Map<string, boolean>();
  private readonly wanted = new Map<string, boolean>();
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get = (id: string) => this.profiles.get(id);

  want(id: string, details: boolean) {
    const asked = this.asked.get(id);
    if (asked !== undefined && (asked || !details)) return;
    this.asked.set(id, details);
    this.wanted.set(id, details || (this.wanted.get(id) ?? false));
    this.schedule();
  }

  private schedule() {
    this.timer ??= setTimeout(() => void this.flush(), FLUSH_MS);
  }

  private async flush() {
    this.timer = undefined;
    const wanted = [...this.wanted];
    this.wanted.clear();
    for (const details of [false, true]) await this.fetch(wanted.filter(([, d]) => d === details).map(([id]) => id), details);
    for (const l of this.listeners) l();
  }

  private async fetch(ids: string[], details: boolean) {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      try {
        const res = await sendJson<ProfilesResponse>("POST", "/profiles", { ids: chunk, details } satisfies ProfilesBody);
        for (const [id, p] of Object.entries(res.profiles)) this.profiles.set(id, p);
        if (res.pending.length > 0) {
          setTimeout(() => {
            for (const id of res.pending) this.wanted.set(id, details || (this.wanted.get(id) ?? false));
            this.schedule();
          }, RETRY_MS);
        }
      } catch {
        // 拿不到就先显示 ID；下次这些 ID 再出现在页面上时重新要。
        for (const id of chunk) this.asked.delete(id);
      }
    }
  }
}

const store = new ProfileStore();

/** 一个人的资料；还没有时为 undefined（先显示 ID）。details：缺横幅、人数等详情页要的项目时也去查一次，只有详情页用。 */
export function useProfile(userId: string, details = false): UserProfile | undefined {
  useEffect(() => store.want(userId, details), [userId, details]);
  return useSyncExternalStore(store.subscribe, () => store.get(userId));
}

export const profileName = (p: UserProfile | undefined) => p?.displayName || p?.username || null;

/**
 * 头像：有资料用 X 的头像；加载失败（对方换了头像，旧地址 404）或没有头像时显示名字首字母；连名字都没有时显示灰色人形。
 * fallbackName：资料还没到时用来显示首字母的名字（被追踪的账号、采集账号的名字本来就知道）。
 */
export function UserAvatar({ profile, size, fallbackName }: { profile: UserProfile | undefined; size: 20 | 32 | 40 | 48 | "large"; fallbackName?: string }) {
  const [broken, setBroken] = useState(false);
  // X 给的是 48px 的小图（…_normal.jpg），大头像换成 400px 的。
  const url = size === "large" ? profile?.avatarUrl?.replace(/_normal(\.\w+)$/, "_400x400$1") : profile?.avatarUrl;
  useEffect(() => setBroken(false), [url]);
  const name = profileName(profile) ?? (fallbackName || null);
  if (url && !broken) {
    return (
      <span className={`x-avatar x-avatar-${size} has-image`} aria-hidden>
        <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      </span>
    );
  }
  return (
    <span className={name ? `x-avatar x-avatar-${size}` : `x-avatar x-avatar-${size} is-placeholder`} aria-hidden>
      {name ? name.slice(0, 1).toUpperCase() : <FiUser />}
    </span>
  );
}

/** 按用户 ID 显示头像（被追踪的账号、采集账号）：资料从共用的缓存来，没有的会去查。 */
export function AccountAvatar({ userId, name, size = 40 }: { userId: string; name: string; size?: 32 | 40 | 48 }) {
  return <UserAvatar profile={useProfile(userId)} size={size} fallbackName={name} />;
}

const VERIFIED_LABEL: Record<NonNullable<UserProfile["verified"]>, string> = {
  blue: "已认证",
  business: "已认证机构",
  government: "政府或多边组织账号",
};

/** 认证标记（蓝、金、灰，同 X）；没认证或资料还没到时不显示。 */
function VerifiedMark({ profile }: { profile: UserProfile | undefined }) {
  if (!profile?.verified) return null;
  const label = VERIFIED_LABEL[profile.verified];
  return <MdVerified className={`x-verified is-${profile.verified}`} aria-label={label} title={label} />;
}

/** 按用户 ID 显示已知的名字和认证标记（被追踪的账号、采集账号）；名字太长时截断名字，标记留全。 */
export function AccountName({ userId, name }: { userId: string; name: string }) {
  return (
    <strong className="x-account-name">
      <span>{name}</span>
      <VerifiedMark profile={useProfile(userId)} />
    </strong>
  );
}

/** 名字后面的小标记：认证、锁推、X 上已经查不到。顺序同 X。 */
export function ProfileMarks({ profile }: { profile: UserProfile | undefined }) {
  if (!profile) return null;
  return (
    <>
      <VerifiedMark profile={profile} />
      {profile.protected && <FiLock className="x-profile-lock" aria-label="锁推" title="锁推" />}
      {profile.status === "unavailable" && (
        <span className="x-badge" title="X 上查不到这个人：注销、被封或不存在">
          已不可用
        </span>
      )}
    </>
  );
}

// 简介和帖子里的 @提及和 #话题用 linkifyjs 识别；网址不让它认：它会把紧跟在网址后面的中文标点和文字也算进去。
const BIO_TAGS: Opts = {
  target: "_blank",
  rel: "noreferrer",
  className: "x-bio-link",
  validate: { url: false, email: false },
  formatHref: {
    mention: (v) => `https://x.com/${v.slice(1)}`,
    hashtag: (v) => `https://x.com/hashtag/${encodeURIComponent(v.slice(1))}`,
  },
};

/** X 的短链格式是固定的；里面的网址都被 X 换成了它。 */
const SHORT_URL = /https?:\/\/t\.co\/[A-Za-z0-9]+/g;

/** 简介：保留换行。 */
export const ProfileBio = ({ profile }: { profile: UserProfile }) => (
  <p className="x-bio">
    <RichText text={profile.description ?? ""} links={profile.descriptionLinks} />
  </p>
);

/**
 * X 上的一段文字（简介、帖子正文）。网址以 X 给的为准：原文里是 t.co 短链，按 links 换成显示文字（X 截断好的），链接到原地址；
 * fullLinks：不用截断好的，写全原地址（只去掉协议）。对不上的短链原样显示、链接到短链本身。其余文字里的 @提及和 #话题变成到 X 的链接。
 */
export function RichText({ text, links, fullLinks }: { text: string; links: BioLink[]; fullLinks?: boolean }) {
  const known = new Map(links.map((l) => [l.shortUrl, l]));
  const parts: ReactNode[] = [];
  let last = 0;
  const plain = (end: number) => {
    if (end > last) parts.push(<Linkify key={`t${last}`} options={BIO_TAGS}>{text.slice(last, end)}</Linkify>);
  };
  for (const m of text.matchAll(SHORT_URL)) {
    plain(m.index);
    const link = known.get(m[0]);
    parts.push(
      <a key={`u${m.index}`} className="x-bio-link" href={link?.url ?? m[0]} target="_blank" rel="noreferrer" title={link?.url}>
        {link ? (fullLinks ? link.url.replace(/^https?:\/\//, "") : link.display) : m[0]}
      </a>,
    );
    last = m.index + m[0].length;
  }
  plain(text.length);
  return <>{parts}</>;
}
