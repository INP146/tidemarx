import { FiExternalLink } from "react-icons/fi";
import type { UserEvent, UserHistory } from "../../shared/api";
import type { RelationKind } from "../../shared/snapshot";
import { useApi } from "../api";
import { Empty, ErrorBox, Header, Loading, Section, xUserUrl } from "../components";
import { formatTime, formatWindow } from "../format";
import { ProfileBio, ProfileMarks, profileName, UserAvatar, useProfile } from "../profiles";

const STATUS: Record<RelationKind, { yes: string; no: string }> = {
  follower: { yes: "正在关注你", no: "已取关你" },
  following: { yes: "你正在关注", no: "你已取关" },
};

/** 两张记录的顺序、标题和每条记录的说法（取关后再关注的那次写“又关注”）。 */
const KINDS = ["following", "follower"] as const;
const EVENTS: Record<RelationKind, { title: string; follow: string; refollow: string; unfollow: string }> = {
  following: { title: "你关注 Ta 的记录", follow: "你关注了 Ta", refollow: "你又关注了 Ta", unfollow: "你取关了 Ta" },
  follower: { title: "Ta 关注你的记录", follow: "Ta 关注了你", refollow: "Ta 又关注了你", unfollow: "Ta 取关了你" },
};

/** 某个人和账号之间的全部关注、取关记录，上面是他的资料和简介（还没查到时只有 ID）。 */
export function UserPage({ accountId, userId }: { accountId: string; userId: string }) {
  const history = useApi<UserHistory>(`/accounts/${accountId}/users/${userId}`);
  const data = history.status === "ok" ? history.data : null;
  const profile = useProfile(userId);
  const name = profileName(profile);

  return (
    <>
      <Header title={name ?? "用户"} subtitle={profile?.username ? `@${profile.username}` : userId} back={`/accounts/${accountId}`} />
      <div className="x-lead">
        <UserAvatar profile={profile} size={48} />
        <div>
          <h2>
            {name ?? userId} <ProfileMarks profile={profile} />
          </h2>
          <p className="x-lead-meta muted">
            {profile?.username && <>@{profile.username} · </>}
            <span className="num">ID {userId}</span>
            {profile?.status === "unavailable" && <> · {formatTime(profile.checkedAt)} 查过，X 上没有这个人</>}
          </p>
          {profile?.description && <ProfileBio profile={profile} />}
          {data && (
            <div className="x-lead-badges">
              {KINDS.map((kind) => {
                const last = data[kind].at(-1);
                if (!last) return null;
                const on = last.type === "follow";
                return (
                  <span key={kind} className={on ? "x-badge is-on" : "x-badge"}>
                    {on ? STATUS[kind].yes : STATUS[kind].no}
                  </span>
                );
              })}
            </div>
          )}
        </div>
        <a className="x-outline-button" href={xUserUrl(userId)} target="_blank" rel="noreferrer">
          在 X 上打开 <FiExternalLink />
        </a>
      </div>
      {history.status === "loading" && <Loading />}
      {history.status === "error" && <ErrorBox message={history.message} />}
      {data && (
        <div className="x-split">
          {KINDS.map((kind) => (
            <EventSection key={kind} kind={kind} events={data[kind]} />
          ))}
        </div>
      )}
    </>
  );
}

/** 一种关系的全部记录，用和右栏快照历史一样的时间轴，最新的在上面；圆点颜色表示关注（蓝）还是取关（红）。 */
function EventSection({ kind, events }: { kind: RelationKind; events: UserEvent[] }) {
  const words = EVENTS[kind];
  return (
    <Section title={words.title}>
      {events.length > 0 ? (
        <ol className="x-timeline">
          {events
            .map((e, i) => {
              const type = e.type === "follow" ? (i > 0 ? "refollowed" : "followed") : "unfollowed";
              const label = e.type === "unfollow" ? words.unfollow : i > 0 ? words.refollow : words.follow;
              return { e, type, label };
            })
            .reverse()
            .map(({ e, type, label }, i) => (
              <li key={i} className={`x-timeline-item is-${type}${i === 0 ? " is-latest" : ""}`}>
                <strong className="x-timeline-label">{label}</strong>
                <div className="x-time num">{formatWindow(e.notBefore, e.notAfter)}</div>
              </li>
            ))}
        </ol>
      ) : (
        <Empty>没有{words.title}。</Empty>
      )}
    </Section>
  );
}
