import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { FiBarChart2, FiCloud, FiExternalLink, FiHardDrive, FiHeart, FiMessageCircle, FiPlay, FiRepeat } from "react-icons/fi";
import { Link, useLocation } from "wouter";
import type { FeedItem, Post, PostMedia } from "../shared/api";
import { Empty, ErrorBox, Loading, personUrl } from "./components";
import { useFeed } from "./feed";
import { formatCount, formatExact, formatPostTime, formatTime } from "./format";
import { foldText, postText } from "./postText";
import { ProfileMarks, profileName, RichText, UserAvatar, useProfile } from "./profiles";

// 帖子的显示，照 X 网页版的时间线（布局搬自 ArchiveX 的 post-timeline.tsx）。只读：没有点赞、收藏这些按钮。

export const postUrl = (postId: string) => `/posts/${postId}`;
/** 不需要知道作者的 handle。 */
export const xPostUrl = (postId: string) => `https://x.com/i/status/${postId}`;

/**
 * 一条时间线，滚到底自动加载。path 是接口的地址，带着查询参数；换了地址要换一个组件（用 key）。
 * gallery：只列图片和视频，排成方格。empty：一条都没有时说什么。
 */
export function Feed({ path, gallery, empty }: { path: `${string}?${string}`; gallery?: boolean; empty: ReactNode }) {
  const feed = useFeed(path);
  const { more, error, loadMore } = feed;
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!end.current || !more || error) return;
    // 滚动的是内容区，不是整个页面：不写明 root 的话，提前量会被内容区裁掉。
    const root = end.current.closest(".x-content");
    const observer = new IntersectionObserver(([e]) => e?.isIntersecting && void loadMore(), { root, rootMargin: "800px 0px" });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [more, error, loadMore]);

  if (feed.loading) return error ? <FeedError message={error} retry={loadMore} /> : <Loading />;
  if (feed.items.length === 0) return <Empty>{empty}</Empty>;
  return (
    <>
      {feed.total !== undefined && (
        <div className="x-filters">
          <span className="x-filter-count">共 {formatCount(feed.total)} 条</span>
        </div>
      )}
      {gallery ? (
        <div className="x-gallery">{feed.items.flatMap((i) => i.post?.media.map((m) => <Thumbnail key={m.id} post={i.post!} media={m} />) ?? [])}</div>
      ) : (
        feed.items.map((i) => <FeedRow key={`${i.by}/${i.id}`} item={i} />)
      )}
      {error ? <FeedError message={error} retry={loadMore} /> : <div ref={end} className="x-feed-end">{more ? "加载中…" : "没有更早的了"}</div>}
    </>
  );
}

function FeedError({ message, retry }: { message: string; retry: () => Promise<void> }) {
  return (
    <>
      <ErrorBox message={message} />
      <div className="x-feed-end">
        <button type="button" className="x-outline-button" onClick={() => void retry()}>
          重试
        </button>
      </div>
    </>
  );
}

function FeedRow({ item }: { item: FeedItem }) {
  const { post } = item;
  const context = item.kind === "repost" && <RepostLine by={item.by} at={item.at} />;
  if (post) return <PostCell post={post} context={context} />;
  return (
    <article className="x-post">
      {context}
      <div className="x-post-gone">
        {item.missing === "pending" ? "这条转发的原帖还没拿到内容，之后会补上。" : "这条转发的原帖看不到了。"}{" "}
        <a href={xPostUrl(item.postId)} target="_blank" rel="noreferrer">
          去 X 上看
        </a>
      </div>
    </article>
  );
}

function RepostLine({ by, at }: { by: string; at: string }) {
  const name = profileName(useProfile(by)) ?? by;
  return (
    <div className="x-post-context">
      <FiRepeat aria-hidden />
      <span>
        <Link href={personUrl(by)}>{name}</Link> 转发了 · <time dateTime={at} title={formatTime(at)}>{formatPostTime(at)}</time>
      </span>
    </div>
  );
}

/**
 * 时间线里的一条帖子，整条点进单帖页。
 * line：和上下的帖子是一串，头像那一列画竖线连起来（单帖页的上文）。
 */
export function PostCell({ post, context, line }: { post: Post; context?: ReactNode; line?: boolean }) {
  const profile = useProfile(post.authorId);
  const open = useOpen(postUrl(post.id));
  return (
    <article className={line ? "x-post is-link has-line" : "x-post is-link"} onClick={open}>
      {context}
      <div className="x-post-main">
        <div className="x-post-side">
          <Link href={personUrl(post.authorId)} tabIndex={-1} aria-hidden>
            <UserAvatar profile={profile} size={40} />
          </Link>
        </div>
        <div className="x-post-body">
          <div className="x-post-head">
            <Byline authorId={post.authorId} />
            <span aria-hidden>·</span>
            <Link href={postUrl(post.id)} className="x-post-time">
              <time dateTime={post.postedAt} title={formatTime(post.postedAt)}>
                {formatPostTime(post.postedAt)}
              </time>
            </Link>
            <XLink postId={post.id} />
          </div>
          <PostContent post={post} />
          <PostStatsRow post={post} />
        </div>
      </div>
    </article>
  );
}

/** 单帖页的主角：字大一号，写全时间和各项数字。 */
export function PostDetail({ post }: { post: Post }) {
  const profile = useProfile(post.authorId);
  const { replies, reposts, quotes, likes, views } = post.stats;
  const numbers = [
    [views, "查看"],
    [replies, "回复"],
    [reposts, "转发"],
    [quotes, "引用"],
    [likes, "喜欢"],
  ] as const;
  return (
    <article className="x-post x-post-detail">
      <div className="x-post-main">
        <Link href={personUrl(post.authorId)} tabIndex={-1} aria-hidden>
          <UserAvatar profile={profile} size={40} />
        </Link>
        <div className="x-post-head">
          <Byline authorId={post.authorId} stacked />
          <XLink postId={post.id} />
        </div>
      </div>
      <PostContent post={post} full />
      <p className="x-post-detail-time num">{formatTime(post.postedAt)}</p>
      <div className="x-post-numbers num">
        {numbers.map(([n, label]) => n !== null && <span key={label} title={`${formatExact(n)} ${label}`}><b>{formatCount(n)}</b> {label}</span>)}
        <small>{formatTime(post.seenAt)} 看到的数字</small>
      </div>
    </article>
  );
}

/** 点整行打开；点到里面的链接、按钮、视频，或者是在选文字，交给它们自己。 */
function useOpen(href: string) {
  const [, navigate] = useLocation();
  return (e: MouseEvent<HTMLElement>) => {
    if ((e.target as Element).closest("a, button, video") || window.getSelection()?.toString()) return;
    e.stopPropagation();
    navigate(href);
  };
}

function Byline({ authorId, stacked }: { authorId: string; stacked?: boolean }) {
  const profile = useProfile(authorId);
  return (
    <span className={stacked ? "x-post-byline is-stacked" : "x-post-byline"}>
      <Link href={personUrl(authorId)} className="x-user-cell-name" title={authorId}>
        <strong>{profileName(profile) ?? authorId}</strong>
        <ProfileMarks profile={profile} />
      </Link>
      {profile?.username && <span className="x-user-cell-handle">@{profile.username}</span>}
    </span>
  );
}

function XLink({ postId }: { postId: string }) {
  return (
    <a className="x-ext" href={xPostUrl(postId)} target="_blank" rel="noreferrer" title="在 X 上打开" aria-label="在 X 上打开">
      <FiExternalLink />
    </a>
  );
}

/**
 * 正文、媒体、引用的帖子。nested：已经在引用卡片里，不再往下画卡片。
 * full：正文写全（单帖页的主角），其余地方太长的折叠。
 */
function PostContent({ post, nested, full }: { post: Post; nested?: boolean; full?: boolean }) {
  const { replyingTo, body } = postText(post);
  return (
    <>
      {post.replyTo && <ReplyingTo post={post} handles={replyingTo} plain={nested} />}
      {body && <PostBody post={post} body={body} fold={full ? "never" : nested ? "always" : "expandable"} />}
      {post.media.length > 0 && <MediaGrid media={post.media} full={full} />}
      {post.quotedId && !nested && (post.quoted ? <QuoteCard post={post.quoted} /> : <div className="x-post-quote x-post-gone">引用的帖子没有存下来。<a href={xPostUrl(post.quotedId)} target="_blank" rel="noreferrer">去 X 上看</a></div>)}
    </>
  );
}

/** 展开过的帖子。点进别的页再返回时还是展开的，高度没变，才回得到原来的滚动位置。 */
const expandedPosts = new Set<string>();

/** 正文，太长的折叠（同 X）。never：总是全文，链接也写全。expandable：点“显示更多”就地展开；always：引用卡片，不展开，点卡片进那条帖子看全文。 */
function PostBody({ post, body, fold }: { post: Post; body: string; fold: "never" | "expandable" | "always" }) {
  const [expanded, setExpanded] = useState(() => expandedPosts.has(post.id));
  const head = fold === "never" || (fold === "expandable" && expanded) ? null : foldText(body);
  return (
    <>
      <p className="x-post-text">
        <RichText text={head ?? body} links={post.links} fullLinks={fold === "never"} />
        {head !== null && "…"}
      </p>
      {head !== null && fold === "expandable" && (
        <button
          type="button"
          className="x-post-more"
          onClick={() => {
            expandedPosts.add(post.id);
            setExpanded(true);
          }}
        >
          显示更多
        </button>
      )}
    </>
  );
}

/** “回复 @谁”。正文开头没有 @ 时（回复自己、X 没带上），用本地知道的 handle。 */
function ReplyingTo({ post, handles, plain }: { post: Post; handles: string[]; plain?: boolean }) {
  const { username, userId, postId } = post.replyTo!;
  const names = handles.length > 0 ? handles : username ? [`@${username}`] : [];
  return (
    <div className="x-post-replying">
      回复{" "}
      {names.length === 0 && postId && (plain ? "一条帖子" : <a href={xPostUrl(postId)} target="_blank" rel="noreferrer">一条帖子</a>)}
      {names.map((n, i) => (
        <span key={n}>
          {i > 0 && " "}
          {/* 本地认得的人进详情页，其余去 X。 */}
          {userId && username && n.toLowerCase() === `@${username.toLowerCase()}` ? (
            <Link href={personUrl(userId)}>{n}</Link>
          ) : (
            <a href={`https://x.com/${n.slice(1)}`} target="_blank" rel="noreferrer">
              {n}
            </a>
          )}
        </span>
      ))}
    </div>
  );
}

function QuoteCard({ post }: { post: Post }) {
  const profile = useProfile(post.authorId);
  const open = useOpen(postUrl(post.id));
  return (
    <div className="x-post-quote is-link" onClick={open}>
      <div className="x-post-head">
        <UserAvatar profile={profile} size={20} />
        <Byline authorId={post.authorId} />
        <span aria-hidden>·</span>
        <Link href={postUrl(post.id)} className="x-post-time">
          <time dateTime={post.postedAt} title={formatTime(post.postedAt)}>
            {formatPostTime(post.postedAt)}
          </time>
        </Link>
      </div>
      <PostContent post={post} nested />
    </div>
  );
}

/** 下载好的用本地的，还没有的先从 X 加载。small：缩略图大小，只有从 X 加载时有小图可选。 */
function mediaSrc({ id, status, kind, url }: PostMedia, size: "small" | "medium" | "orig"): string {
  return status === "done" ? `/api/media/${id}` : kind === "photo" ? `${url}?name=${size}` : url;
}

/** 右上角的标记：这一个是本地的，还是从 X 加载的。从 X 加载的写明为什么没下载；icon：格子小，只画图标，说明在悬停提示里。 */
const SOURCE: Record<PostMedia["status"], { short: string; title: string }> = {
  done: { short: "已下载", title: "已经下载到本地" },
  pending: { short: "待下载", title: "还没下载，现在是从 X 加载的" },
  failed: { short: "下载失败", title: "下载不了，现在是从 X 加载的" },
  skipped: { short: "未下载", title: "设置了不下载，现在是从 X 加载的" },
};

function SourceBadge({ status, icon }: { status: PostMedia["status"]; icon?: boolean }) {
  const { short, title } = SOURCE[status];
  return (
    <span className={`x-media-source is-${status}`} role="img" title={title} aria-label={title}>
      {status === "done" ? <FiHardDrive aria-hidden /> : <FiCloud aria-hidden />}
      {!icon && short}
    </span>
  );
}

const brokenText = ({ status, kind }: PostMedia) => `${kind === "photo" ? "图片" : "视频"}加载不了，${status === "done" ? "本地的文件可能不在了" : "可能已经从 X 上删掉了"}`;

/** 媒体标签里的一格，点进那条帖子。 */
function Thumbnail({ post, media }: { post: Post; media: PostMedia }) {
  const [broken, setBroken] = useState(false);
  const label = media.altText ?? `${media.kind === "photo" ? "图片" : "视频"}，${formatTime(post.postedAt)}`;
  return (
    <Link href={postUrl(post.id)} aria-label={label} title={formatTime(post.postedAt)}>
      {broken ? (
        <span className="x-media-broken" title={brokenText(media)}>加载不了</span>
      ) : media.kind === "photo" ? (
        <img src={mediaSrc(media, "small")} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      ) : (
        <>
          <video src={mediaSrc(media, "small")} muted playsInline preload="metadata" tabIndex={-1} onError={() => setBroken(true)} />
          <FiPlay className="x-gallery-play" aria-hidden />
        </>
      )}
      {!broken && <SourceBadge status={media.status} icon />}
    </Link>
  );
}

/** 图片和视频，最多四格（X 一条最多四个）。 */
function MediaGrid({ media, full }: { media: PostMedia[]; full?: boolean }) {
  const single = media.length === 1 ? media[0] : undefined;
  // 只有一张时按原比例，太长的裁到 4:5（同 X）。
  const ratio = single?.width && single.height ? Math.max(0.8, single.width / single.height) : undefined;
  return (
    <div className={`x-media is-${Math.min(media.length, 4)}`} style={ratio ? { aspectRatio: ratio, maxWidth: `calc(510px * ${ratio})` } : undefined}>
      {media.map((m) => (
        <Media key={m.id} media={m} single={single !== undefined} full={full} />
      ))}
    </div>
  );
}

/** 时间线里已经下载的只画图标，不和图片抢眼；单帖页（full）都写上字。 */
function Media({ media, single, full }: { media: PostMedia; single: boolean; full?: boolean }) {
  const [broken, setBroken] = useState(false);
  if (broken) return <div className="x-media-broken">{brokenText(media)}</div>;
  const badge = <SourceBadge status={media.status} icon={media.status === "done" && !full} />;
  if (media.kind === "photo") {
    return (
      <a href={mediaSrc(media, "orig")} target="_blank" rel="noreferrer">
        <img src={mediaSrc(media, single ? "medium" : "small")} alt={media.altText ?? ""} title={media.altText ?? undefined} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
        {badge}
      </a>
    );
  }
  const gif = media.kind === "gif";
  return (
    <div>
      <video src={mediaSrc(media, "medium")} controls loop={gif} muted={gif} playsInline preload="metadata" aria-label={media.altText ?? undefined} onError={() => setBroken(true)} />
      {badge}
    </div>
  );
}

function PostStatsRow({ post }: { post: Post }) {
  const { replies, reposts, quotes, likes, views } = post.stats;
  const shared = reposts === null && quotes === null ? null : (reposts ?? 0) + (quotes ?? 0);
  const items = [
    { icon: <FiMessageCircle aria-hidden />, n: replies, label: "回复" },
    { icon: <FiRepeat aria-hidden />, n: shared, label: "转发和引用" },
    { icon: <FiHeart aria-hidden />, n: likes, label: "喜欢" },
    { icon: <FiBarChart2 aria-hidden />, n: views, label: "查看" },
  ];
  return (
    <div className="x-post-stats num">
      {items.map(({ icon, n, label }) => (
        <span key={label} title={n === null ? undefined : `${formatExact(n)} ${label}（${formatTime(post.seenAt)} 看到的）`} aria-label={n === null ? undefined : `${formatExact(n)} ${label}`}>
          {n !== null && (
            <>
              {icon} {formatCount(n)}
            </>
          )}
        </span>
      ))}
    </div>
  );
}
