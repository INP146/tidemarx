import { Popover } from "@base-ui/react/popover";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { FiCalendar, FiChevronDown, FiExternalLink, FiInfo, FiMapPin, FiSliders, FiTrendingUp, FiUsers, FiX } from "react-icons/fi";
import { LuDiff } from "react-icons/lu";
import { Link } from "wouter";
import { type EventDirection, eventDirectionSchema, type EventType, eventTypeSchema, type FeedFilter, type FollowBaseline, type FollowEvent, type HandleObservation, type PersonEventPage, type PersonSummary, type UserProfile } from "../../shared/api";
import { useApi } from "../api";
import { CollectPanel } from "../collect/collectPanel";
import { collectUrl, Empty, ErrorBox, FilterGroups, type FilterOption, Header, Loading, Pager, personUrl, Tabs, xUserUrl } from "../components";
import { formatCount, formatExact, formatTime, formatWindow } from "../format";
import { offsetParam, parseSet, queryOffset, setParam, useQuery } from "../history";
import { Feed } from "../posts";
import { ProfileBio, ProfileMarks, profileName, UserAvatar, useProfile } from "../profiles";
import { dateFormat } from "../timeZone";

const PAGE_SIZE = 100;

/**
 * 一个人的详情页，照 X 的个人主页（布局搬自 ArchiveX 的 account-page.tsx）：横幅、头像、资料，下面按标签列出和这个人有关的数据，
 * 有什么显示什么。库里有任何数据的人都有，不限于被追踪的账号；设计见 docs/modules.md「详情页」。
 */
export function PersonPage({ userId, tab }: { userId: string; tab?: PersonTab }) {
  const person = useApi<PersonSummary>(`/users/${userId}`);
  // 确认库里有这个人再要资料：资料缺了会去查 X，不能随便打开一个地址就发请求。
  if (person.status === "ok") return <Person person={person.data} tab={tab} />;
  return (
    <>
      <Header title="用户" subtitle={userId} back="/" />
      {person.status === "loading" ? <Loading /> : <ErrorBox message={person.message} />}
    </>
  );
}

type PersonTab = FeedFilter | "events";
const TAB_LABEL: Record<PersonTab, string> = { posts: "帖子", replies: "回复", media: "媒体", events: "事件" };

/** 有数据的标签；开着帖子同步的账号，还没有也显示。事件总是有：什么都没有的人也要有一页说明。 */
function tabsOf({ account, posts }: PersonSummary): PersonTab[] {
  const syncing = account?.posts.enabled ?? false;
  return [...(["posts", "replies", "media"] as const).filter((t) => syncing || posts[t] > 0), "events"];
}

function Person({ person, tab }: { person: PersonSummary; tab?: PersonTab }) {
  const { userId, account } = person;
  const [query, setQuery] = useQuery();
  const withId = query.get("with") ?? undefined;
  const profile = useProfile(userId, true);
  const tabs = tabsOf(person);
  // 没指明时显示第一个有的；带着 with 的旧地址是看事件。
  const active = tab ?? (withId ? "events" : tabs[0]!);
  const tabUrl = (t: PersonTab) => (t === tabs[0] && !withId ? `/users/${userId}` : t === "events" ? (withId ? personUrl(userId, withId) : `/users/${userId}/events`) : `/users/${userId}${t === "posts" ? "" : `/${t}`}`);
  const name = profileName(profile) ?? (account?.displayName || null);
  const username = profile?.username ?? account?.username;

  /** eventsTab：正在看事件时，“事件”这一格换成带筛选菜单的（由 Events 给，条数在它那里）。 */
  const renderTabs = (eventsTab?: ReactNode) => (
    <Tabs
      label="这个人的数据"
      tabs={(tabs.includes(active) ? tabs : [active, ...tabs]).map((t) => ({
        id: t,
        href: tabUrl(t),
        label: TAB_LABEL[t],
        active: t === active,
        content: t === "events" ? eventsTab : undefined,
      }))}
    />
  );

  return (
    <>
      <Header title={name ?? "用户"} subtitle={username ? `@${username}` : userId} back={withId ? `/users/${withId}/overview` : "/"} />
      <Banner url={profile?.bannerUrl ?? null} />
      <section className="x-person">
        <div className="x-person-top">
          <UserAvatar profile={profile} size="large" fallbackName={name ?? undefined} />
          <div className="x-person-actions">
            <a className="x-icon-button" href={xUserUrl(userId)} target="_blank" rel="noreferrer" title="在 X 上打开" aria-label="在 X 上打开">
              <FiExternalLink />
            </a>
            {account && (
              <>
                {account.stoppedAt === null && (
                  // 开没开着记在地址里：别的页面（任务、还没有快照时的提示）可以直接链接到打开的面板。
                  <CollectPanel
                    account={account}
                    open={query.has("collect")}
                    onOpenChange={(open) => setQuery({ collect: open ? "1" : undefined })}
                    trigger={
                      <button type="button" className="x-icon-button" title="采集设置" aria-label="采集设置">
                        <FiSliders />
                      </button>
                    }
                  />
                )}
                <Link className="x-icon-button" href={`/users/${userId}/overview`} title="概览" aria-label="概览">
                  <FiTrendingUp />
                </Link>
                <Link className="x-icon-button" href={`/users/${userId}/changes`} title="变化" aria-label="变化">
                  <LuDiff />
                </Link>
              </>
            )}
          </div>
        </div>
        <h2>
          {name ?? <span className="num">{userId}</span>} <ProfileMarks profile={profile} />
        </h2>
        {username && <p className="muted">@{username}</p>}
        <Handles person={person} />
        {profile?.description && <ProfileBio profile={profile} />}
        <div className="x-person-meta">
          {profile?.location && (
            <span>
              <FiMapPin aria-hidden /> {profile.location}
            </span>
          )}
          {profile?.joinedAt && (
            <span>
              <FiCalendar aria-hidden /> {dateFormat({ year: "numeric", month: "long" }).format(new Date(profile.joinedAt))} 加入
            </span>
          )}
          <span className="num">ID {userId}</span>
        </div>
        <Counts profile={profile} person={person} />
        {account?.stoppedAt && (
          <p className="x-person-note">
            {formatTime(account.stoppedAt)} 停止追踪，不再采集。在<Link href="/accounts">账号</Link>里可以恢复。
          </p>
        )}
      </section>
      {active === "events" ? (
        <Events key={userId} person={person} withId={withId} renderTabs={renderTabs} />
      ) : (
        <>
          {renderTabs()}
          <div className="x-person-body">
            <PersonPosts key={active} person={person} filter={active} />
          </div>
        </>
      )}
    </>
  );
}

/** 曾用的 handle（悬停看是什么时候看到的），以及现在这个 handle 可能已经不是他的了。 */
function Handles({ person: { handles, handleTakenOver } }: { person: PersonSummary }) {
  const [current, ...former] = handles;
  const seen = (h: HandleObservation) =>
    h.firstSeenAt === h.lastSeenAt ? `${formatTime(h.firstSeenAt)} 看到` : `${formatTime(h.firstSeenAt)} – ${formatTime(h.lastSeenAt)} 看到`;
  return (
    <>
      {current && handleTakenOver && (
        <p className="x-person-note">@{current.username} 后来在别人那里看到过，Ta 可能已经改名。最后一次看到 Ta 用它是在 {formatTime(current.lastSeenAt)}。</p>
      )}
      {former.length > 0 && (
        <p className="x-person-note">
          曾用{" "}
          {former.map((h, i) => (
            <span key={h.firstSeenAt} title={seen(h)}>
              {i > 0 && "、"}@{h.username}
            </span>
          ))}
        </p>
      )}
    </>
  );
}

function Banner({ url }: { url: string | null }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [url]);
  // X 给的地址不带尺寸，加上才拿得到图。
  return <div className="x-banner">{url && !broken && <img src={`${url}/1500x500`} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} />}</div>;
}

/**
 * 关注数、关注者数、帖子数，同 X 只有一行；本站另有自己的数字时，两份对照放在旁边按钮的弹出层里（CountsDetail）。
 * 显示 X 资料里的；还不知道时，人数用最近一次快照的。存下的帖子不是全部，不拿来顶替帖子数。
 * 被追踪的账号有完整名单，人数点进去；没被追踪的没有，不能点。
 */
function Counts({ profile, person: { account, posts } }: { profile: UserProfile | undefined; person: PersonSummary }) {
  const listed = account && account.snapshots > 0 ? account : null;
  // 同 X 的算法：帖子数里有回复和转发。
  const stored = posts.posts + posts.replies;
  const storedPosts = stored > 0 || account?.posts.enabled ? stored : null;
  const rows: CountRow[] = [
    { label: "正在关注", onX: profile?.followingCount ?? null, local: listed?.following ?? null, path: "following" },
    { label: "关注者", onX: profile?.followersCount ?? null, local: listed?.followers ?? null, path: "followers" },
    { label: "帖子", onX: profile?.postsCount ?? null, local: storedPosts },
  ];
  const seenAt = rows.some((r) => r.onX !== null) ? (profile?.seenAt ?? null) : null;
  const hasLocal = rows.some((r) => r.local !== null);
  const notes = [
    !hasLocal && seenAt && `${formatTime(seenAt)} 在 X 上看到的数字`,
    profile?.status === "unavailable" && `${formatTime(profile.checkedAt)} 查过，X 上没有这个人`,
  ].filter(Boolean);
  return (
    <>
      <div className="x-person-counts num">
        {rows.map(({ label, onX, local, path }) => {
          const n = onX ?? (path ? local : null);
          if (n === null) return null;
          const text = (
            <>
              <b title={formatExact(n)}>{formatCount(n)}</b> {label}
            </>
          );
          return listed && path ? (
            <Link key={label} href={`/users/${listed.id}/${path}`}>
              {text}
            </Link>
          ) : (
            <span key={label}>{text}</span>
          );
        })}
        {hasLocal && <CountsDetail rows={rows} seenAt={seenAt} takenAt={listed?.lastTakenAt ?? null} />}
      </div>
      <p className="x-person-note">{notes.join(" · ")}</p>
    </>
  );
}

/** path：有名单的，点进去的地址。null 是不知道，和 0 不同。 */
type CountRow = { label: string; onX: number | null; local: number | null; path?: string };

/** X 显示的和本站记录的数字对照，各写明是什么时候的。对不上是正常的，所以附上原因。悬停就打开，触屏和键盘上是点开。 */
function CountsDetail({ rows, seenAt, takenAt }: { rows: CountRow[]; seenAt: string | null; takenAt: string | null }) {
  const cell = (n: number | null) => (n === null ? "—" : formatExact(n));
  return (
    <Popover.Root>
      <Popover.Trigger className="x-counts-button" aria-label="数字的来源" openOnHover delay={100} closeDelay={100}>
        <FiInfo aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="x-counts-positioner" side="bottom" align="center" sideOffset={4} collisionPadding={16}>
          <Popover.Popup className="x-counts-popup" aria-label="数字的来源">
            <table className="num">
              <thead>
                <tr>
                  <td />
                  <th scope="col">X 显示</th>
                  <th scope="col">本站记录</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.label}>
                    <th scope="row">{r.label}</th>
                    <td>{cell(r.onX)}</td>
                    <td>{cell(r.local)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="x-counts-notes">
              {seenAt && <p>X 的数字是 {formatTime(seenAt)} 看到的。</p>}
              {takenAt && <p>本站的人数来自 {formatTime(takenAt)} 的快照。</p>}
              {seenAt && takenAt && <p>两边时间不同，X 也可能还算着被封、停用的账号，所以人数常常差几个。</p>}
              {rows.some((r) => !r.path && r.local !== null) && <p>本站的帖子只算存下的，含回复和转发。</p>}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function PersonPosts({ person: { userId, account, posts }, filter }: { person: PersonSummary; filter: FeedFilter }) {
  return (
    <>
      {!account && posts[filter] > 0 && (
        <div className="x-filters">
          <span className="x-filter-count">没有追踪 Ta，只有碰巧被引用、转发时存下的 {formatCount(posts[filter])} 条，不是全部</span>
        </div>
      )}
      <Feed
        path={`/users/${userId}/posts?filter=${filter}`}
        gallery={filter === "media"}
        empty={
          account?.posts.enabled ? (
            <>
              还没有存下{TAB_LABEL[filter]}。同步的进度在<Link href="/tasks">任务</Link>里看，要存哪几类在<Link href={collectUrl(userId)} replace>采集设置</Link>里选。
            </>
          ) : (
            `没有存下 Ta 的${TAB_LABEL[filter]}。`
          )
        }
      />
    </>
  );
}

const DIRECTIONS = eventDirectionSchema.options;
const EVENT_TYPES = eventTypeSchema.options;
const DIRECTION_LABEL: Record<EventDirection, string> = { out: "Ta 关注、取关别人", in: "别人关注、取关 Ta" };
const EVENT_TYPE_LABEL: Record<EventType, string> = { followed: "新关注", unfollowed: "取关", refollowed: "取关又关注", baseline: "已经在关注" };

/**
 * 和这个人有关的事件，从新到旧；给了 withId 时只看和那个人之间的（只由地址里的 `?with=` 决定）。
 * 方向和类型在“事件”标签的菜单里筛，同样在地址里（`?direction=&type=`），由服务端筛。
 */
function Events({ person, withId, renderTabs }: { person: PersonSummary; withId?: string; renderTabs: (eventsTab: ReactNode) => ReactNode }) {
  const { userId, account } = person;
  const [query, setQuery] = useQuery();
  const offset = queryOffset(query.get("offset"));
  const directions = parseSet(query.get("direction"), DIRECTIONS);
  const types = parseSet(query.get("type"), EVENT_TYPES);
  const filtered = directions.length < DIRECTIONS.length || types.length < EVENT_TYPES.length;
  const params = Object.entries({ with: withId, direction: setParam(directions, DIRECTIONS), type: setParam(types, EVENT_TYPES) });
  const page = useApi<PersonEventPage>(`/users/${userId}/events?offset=${offset}&limit=${PAGE_SIZE}${params.map(([k, v]) => (v ? `&${k}=${v}` : "")).join("")}`);
  const total = page.status === "ok" ? page.data.total : 0;
  // 换筛选、翻页要重新请求，这时菜单还开着：先留着上一次的条数，不闪。
  const last = useRef<PersonEventPage>(undefined);
  if (page.status === "ok") last.current = page.data;
  const counts = last.current?.counts;
  // 换筛选时回到第一页。
  const options = <T extends string>(param: "direction" | "type", all: readonly T[], picked: readonly T[], labels: Record<T, string>, count?: Record<T, number>) =>
    all.map(
      (v): FilterOption => ({
        id: v,
        label: labels[v],
        count: count?.[v],
        checked: picked.includes(v),
        disabled: picked.length === 1 && picked[0] === v,
        onChange: (on) => setQuery({ [param]: setParam(on ? [...picked, v] : picked.filter((p) => p !== v), all), offset: undefined }),
      }),
    );

  return (
    <>
      {renderTabs(
        <EventsTab filtered={filtered} summary={last.current && `${filtered ? "筛选后 " : "共 "}${formatCount(last.current.total)} 条`}>
          <FilterGroups
            groups={[
              { label: "方向", options: options("direction", DIRECTIONS, directions, DIRECTION_LABEL, counts?.direction) },
              { label: "类型", options: options("type", EVENT_TYPES, types, EVENT_TYPE_LABEL, counts?.type) },
            ]}
            active={filtered}
            onReset={() => setQuery({ direction: undefined, type: undefined, offset: undefined })}
          />
        </EventsTab>,
      )}
      <div className="x-person-body">
        {withId && (
          <div className="x-range-summary">
            <div className="x-range-summary-text">
              <strong>
                只看和 <Mention userId={withId} /> 有关的
              </strong>
              {page.status === "ok" && offset === 0 && !filtered && <Standing events={page.data.items} />}
            </div>
            <button type="button" className="x-icon-button x-filter-button" aria-label="看全部事件" title="看全部事件" onClick={() => setQuery({ with: undefined, offset: undefined })}>
              <FiX aria-hidden />
            </button>
          </div>
        )}
        {page.status === "loading" && <Loading />}
        {page.status === "error" && <ErrorBox message={page.message} />}
        {page.status === "ok" &&
          (total === 0 ? (
            <Empty>
              {page.data.counts.all > 0 ? (
                "没有符合条件的事件。"
              ) : withId ? (
                "这两个人之间没有记录。"
              ) : account ? (
                <>
                  还没有快照。在<Link href={collectUrl(userId)} replace>采集设置</Link>里打开自动采集，或者导入这个账号的归档，之后的关注、取关会列在这里。
                </>
              ) : (
                "没有和被追踪账号有关的事件。"
              )}
            </Empty>
          ) : (
            <>
              {!account && !withId && (
                <div className="x-filters">
                  <span className="x-filter-count">没有追踪 Ta，只包括和被追踪账号有关的事件</span>
                </div>
              )}
              {page.data.items.map((e) =>
                e.kind === "follow" ? <FollowRow key={`${e.from}/${e.to}/${e.type}/${e.notAfter}`} event={e} userId={userId} /> : <BaselineRow key="baseline" event={e} />,
              )}
              <Pager offset={offset} pageSize={PAGE_SIZE} total={total} onChange={(v) => setQuery({ offset: offsetParam(v) })} />
            </>
          ))}
      </div>
    </>
  );
}

/** 正在看的“事件”标签：点一下打开筛选菜单（同 X 首页“正在关注”标签的箭头），最上面是条数。有筛选时箭头变成强调色。 */
function EventsTab({ filtered, summary, children }: { filtered: boolean; summary?: string; children: ReactNode }) {
  return (
    <Popover.Root>
      <Popover.Trigger className="is-active" aria-current="page" title="筛选事件">
        <span>
          {TAB_LABEL.events}
          <FiChevronDown className={filtered ? "x-tab-chevron is-filtered" : "x-tab-chevron"} aria-label={filtered ? "已筛选" : undefined} aria-hidden={!filtered} />
        </span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="x-counts-positioner" side="bottom" align="center" sideOffset={4} collisionPadding={16}>
          <Popover.Popup className="x-filter-menu is-popup" aria-label="筛选事件">
            <p className="x-filter-menu-summary num">{summary ?? "加载中…"}</p>
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** 两个人之间现在的关系：每个方向看最近一条（事件从新到旧，第一条就是）。 */
function Standing({ events }: { events: PersonEventPage["items"] }) {
  const latest = new Map<string, FollowEvent>();
  for (const e of events) if (e.kind === "follow" && !latest.has(e.from)) latest.set(e.from, e);
  return (
    <span>
      {[...latest.values()].map((e) => (
        <span key={e.from}>
          <Mention userId={e.from} plain /> {e.type === "follow" ? "正在关注" : "没有关注"} <Mention userId={e.to} plain />
        </span>
      ))}
    </span>
  );
}

/** 一次关注或取关，写明是谁对谁；头像是对方的，对方的名字点进对方的详情页。 */
function FollowRow({ event: e, userId }: { event: FollowEvent; userId: string }) {
  const other = e.from === userId ? e.to : e.from;
  const profile = useProfile(other);
  const baseline = e.notBefore === null;
  const verb = e.type === "unfollow" ? "取关了" : baseline ? "已经在关注" : e.again ? "又关注了" : "关注了";
  return (
    <EventRow
      icon={
        <Link href={personUrl(other)} tabIndex={-1} aria-hidden>
          <UserAvatar profile={profile} size={40} />
        </Link>
      }
      time={baseline ? `${formatTime(e.notAfter)} 第一次看到，不知道从什么时候开始` : formatWindow(e.notBefore, e.notAfter)}
    >
      <Mention userId={e.from} plain={e.from === userId} />{" "}
      <span className={`x-event-verb${e.type === "unfollow" ? " is-unfollow" : baseline ? " is-baseline" : ""}`}>{verb}</span>{" "}
      <Mention userId={e.to} plain={e.to === userId} />
    </EventRow>
  );
}

/** 被追踪账号自己的第一次快照：当时已有的人不知道是什么时候关注的，合成一行。 */
function BaselineRow({ event: e }: { event: FollowBaseline }) {
  return (
    <EventRow
      icon={
        <span className="x-event-icon" aria-hidden>
          <FiUsers />
        </span>
      }
      time={formatTime(e.takenAt)}
    >
      第一次快照：<strong className="num">{formatCount(e.followers)}</strong> 个关注者，正在关注 <strong className="num">{formatCount(e.following)}</strong> 人
    </EventRow>
  );
}

function EventRow({ icon, time, children }: { icon: ReactNode; time: string; children: ReactNode }) {
  return (
    <div className="x-event">
      {icon}
      <div>
        <p>{children}</p>
        <div className="x-user-cell-meta num">{time}</div>
      </div>
    </div>
  );
}

/** 句子里提到的人：@handle，还没有资料时是 ID。plain：不做成链接（就是这一页的人）。 */
function Mention({ userId, plain }: { userId: string; plain?: boolean }) {
  const profile = useProfile(userId);
  const text = <strong>{profile?.username ? `@${profile.username}` : userId}</strong>;
  return plain ? text : <Link href={personUrl(userId)}>{text}</Link>;
}
