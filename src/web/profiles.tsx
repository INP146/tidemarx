import { useEffect, useState, useSyncExternalStore } from "react";
import { FiLock, FiUser } from "react-icons/fi";
import type { ProfilesBody, ProfilesResponse, UserProfile } from "../shared/api";
import { sendJson } from "./api";

// 资料（名字、头像）的前端缓存。页面上每个 UserRef 用 useProfile 要自己的资料，
// 同一时刻要的 ID 攒成一批 POST /api/profiles；后端说还在排队查的，过几秒再要一次，直到不再排队。
// 后端负责去重、限流和重查的节奏（src/server/profiles.ts），这里只管别重复要。

const FLUSH_MS = 30;
const RETRY_MS = 4000;
const CHUNK = 500;

class ProfileStore {
  private readonly profiles = new Map<string, UserProfile>();
  /** 已经要过的 ID（要过就不再要，除非后端说还在排队）。 */
  private readonly asked = new Set<string>();
  private readonly wanted = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get = (id: string) => this.profiles.get(id);

  want(id: string) {
    if (this.asked.has(id)) return;
    this.asked.add(id);
    this.wanted.add(id);
    this.schedule();
  }

  private schedule() {
    this.timer ??= setTimeout(() => void this.flush(), FLUSH_MS);
  }

  private async flush() {
    this.timer = undefined;
    const ids = [...this.wanted];
    this.wanted.clear();
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      try {
        const res = await sendJson<ProfilesResponse>("POST", "/profiles", { ids: chunk } satisfies ProfilesBody);
        for (const [id, p] of Object.entries(res.profiles)) this.profiles.set(id, p);
        if (res.pending.length > 0) {
          setTimeout(() => {
            for (const id of res.pending) this.wanted.add(id);
            this.schedule();
          }, RETRY_MS);
        }
      } catch {
        // 拿不到就先显示 ID；下次这些 ID 再出现在页面上时重新要。
        for (const id of chunk) this.asked.delete(id);
      }
    }
    for (const l of this.listeners) l();
  }
}

const store = new ProfileStore();

/** 一个人的资料；还没有时为 undefined（先显示 ID）。 */
export function useProfile(userId: string): UserProfile | undefined {
  useEffect(() => store.want(userId), [userId]);
  return useSyncExternalStore(store.subscribe, () => store.get(userId));
}

export const profileName = (p: UserProfile | undefined) => p?.displayName || p?.username || null;

/** 头像：有资料用 X 的头像；加载失败（对方换了头像，旧地址 404）或没有头像时显示名字首字母；连名字都没有时显示灰色人形。 */
export function UserAvatar({ profile, size }: { profile: UserProfile | undefined; size: 32 | 48 }) {
  const [broken, setBroken] = useState(false);
  const url = profile?.avatarUrl;
  useEffect(() => setBroken(false), [url]);
  const name = profileName(profile);
  if (url && !broken) {
    return (
      <span className={`x-avatar x-avatar-${size}`} aria-hidden>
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

/** 名字后面的小标记：锁推、X 上已经查不到。 */
export function ProfileMarks({ profile }: { profile: UserProfile | undefined }) {
  if (!profile) return null;
  return (
    <>
      {profile.protected && <FiLock className="x-profile-lock" aria-label="锁推" title="锁推" />}
      {profile.status === "unavailable" && (
        <span className="x-badge" title="X 上查不到这个人：注销、被封或不存在">
          已不可用
        </span>
      )}
    </>
  );
}
