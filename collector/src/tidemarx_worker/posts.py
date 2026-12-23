"""拉帖子：时间线的一页，和逐个查单帖（补时间线没给内容的）。设计见 docs/posts.md。

- 一次请求只拉一页，拉完就返回：每页单独都有用，Node 拿到就入库，下一页什么时候拉、什么时候停都由它决定。
- 池子以 wait_timeout=0 创建：小号都被限流时立刻返回最早什么时候能再试（retry_at），不在这里等。
- 请求全部由 twscrape 发（user_tweets_and_replies_raw、tweet_details_raw），只有页面里哪些是条目、哪些没给内容由这里读：
  parse_tweets 会略过解析不了的，也不单独列出同一页里又被转发、引用的，只靠它会漏（见 docs/posts.md“实测结果”）。
"""

import asyncio
import dataclasses
import re
from collections.abc import Callable, Iterator
from contextlib import aclosing
from datetime import UTC, datetime
from typing import Any, Literal, Protocol

from twscrape import API, AccountsPool
from twscrape.accounts_pool import NoAccountError
from twscrape.models import parse_tweet, parse_tweets
from twscrape.queue_client import AbortReqError, GqlFeaturesOutdatedError

from .collect import bio_links, to_profile
from .errors import WorkerError
from .logins import Logins
from .protocol import FailedPost, MissingPost, Post, PostDetailsResult, PostMedia, Profile, TimelineItem, TimelinePage, TimelineResult
from .redact import redact_text
from .twlog import TWLOG

# twscrape 的限流按“账号 + 接口”分开锁，键是接口名。
TIMELINE_QUEUE = "UserTweetsAndReplies"
DETAIL_QUEUE = "TweetDetail"
PROFILE_QUEUE = "UserByRestId"

# 一次请求最多多久。正常几秒；网络不通时 twscrape 会反复重试，不能让 Node 一直等。Node 那边的超时要比它长（worker.ts）。
TIMEOUT_S = 90

# 一条帖子里嵌套的转发、引用最多往里走几层。X 实际只给一两层，防的是引用成环。
MAX_NESTING = 4

_TWEET_ENTRY = re.compile(r"(?:^|-)tweet-([1-9][0-9]{0,19})$")

Via = Literal["alt", "self"]


class PostsApi(Protocol):
    """twscrape.API 里用到的部分。测试里换成假的。"""

    async def user_by_id(self, uid: int) -> Any: ...

    def user_tweets_and_replies_raw(self, uid: int, limit: int = -1, kv: Any = None) -> Any: ...

    async def tweet_details_raw(self, twid: int, kv: Any = None) -> Any: ...


class Posts:
    def __init__(self, logins: Logins, make_api: Callable[[AccountsPool], PostsApi] = API, timeout: float = TIMEOUT_S):
        self._logins = logins
        self._make_api = make_api
        self._timeout = timeout
        # 同一时间只有一个帖子的请求在跑。排队由 Node 负责，这里兜底。
        self._lock = asyncio.Lock()

    async def timeline(self, account_id: str, via: Via, cursor: str | None) -> TimelineResult:
        async with self._lock:
            senders, pool, api = self._open(account_id, via)
            uid = int(account_id)
            profile: Profile | None = None
            self._logins.use(senders)
            try:
                async with asyncio.timeout(self._timeout):
                    if cursor is None:
                        # 锁推账号的时间线对小号是空的，和“没有帖子”分不开，所以从头拉时先看一眼资料。
                        user = await api.user_by_id(uid)
                        if user is None:
                            raise WorkerError(404, f"X 上找不到这个账号（ID {account_id}），可能已经注销或被封。")
                        if via == "alt" and user.protected:
                            raise WorkerError(409, f"@{user.username} 是锁推账号，小号看不到它的帖子。", code="protected")
                        profile = to_profile(user)
                    payload = None
                    # limit=1：拿到第一个有内容的页就停。提前退出时要关掉生成器，否则小号一直锁着。
                    async with aclosing(api.user_tweets_and_replies_raw(uid, limit=1, kv={"cursor": cursor} if cursor else None)) as pages:
                        async for rep in pages:
                            payload = rep.json()
                            break
            except NoAccountError:
                return TimelineResult(page=None, cursor=None, retry_at=await self._retry_at(pool, senders, via, (TIMELINE_QUEUE, PROFILE_QUEUE)))
            except (AbortReqError, GqlFeaturesOutdatedError) as e:
                raise WorkerError(502, f"X 返回了错误：{redact_text(str(e))}") from None
            except TimeoutError:
                raise WorkerError(504, self._stalled(senders)) from None
            finally:
                self._logins.release(senders)
        if payload is None:
            return TimelineResult(page=None, cursor=None, retry_at=None)
        next_cursor = bottom_cursor(payload)
        if next_cursor is not None and next_cursor == cursor:
            # 不当作翻到头了：那样会把没拉完的当成拉完。
            raise WorkerError(502, "X 一直返回同一页，翻不下去，过一会儿再试。")
        page = read_page(payload, account_id)
        if profile is not None and all(p.id != account_id for p in page.profiles):
            page.profiles.append(profile)
        return TimelineResult(page=page, cursor=next_cursor, retry_at=None)

    async def details(self, account_id: str, via: Via, ids: list[str]) -> PostDetailsResult:
        """逐个查单帖。一条出错不影响别的。"""
        out = PostDetailsResult(posts=[], profiles=[], unavailable=[], failed=[], deferred=[], retry_at=None)
        found = Collected()
        async with self._lock:
            senders, pool, api = self._open(account_id, via)
            self._logins.use(senders)
            i = 0
            try:
                async with asyncio.timeout(self._timeout):
                    for i, post_id in enumerate(ids):
                        try:
                            rep = await api.tweet_details_raw(int(post_id))
                            payload = rep.json() if rep is not None else {}
                            tweet = parse_tweet(payload, int(post_id))
                        except NoAccountError:
                            out.deferred = ids[i:]
                            out.retry_at = await self._retry_at(pool, senders, via, (DETAIL_QUEUE,))
                            break
                        except TimeoutError:
                            raise
                        except Exception as e:  # 解析失败、X 报错：只算这一条的
                            out.failed.append(FailedPost(id=post_id, message=redact_text(f"{type(e).__name__}: {e}")))
                            continue
                        if tweet is not None and tweet.retweetedTweet is None:
                            found.add(tweet, direct=True)
                        elif tweet is None and is_unavailable(payload, post_id):
                            out.unavailable.append(post_id)
                        else:
                            out.failed.append(FailedPost(id=post_id, message="X 的响应里没有这条帖子的内容。"))
            except TimeoutError:
                out.deferred = ids[i:]
                out.retry_at = datetime.now(UTC)
            finally:
                self._logins.release(senders)
        out.posts, out.profiles = found.result()
        return out

    def _open(self, account_id: str, via: Via) -> tuple[list[str], AccountsPool, PostsApi]:
        if via == "self":
            login = self._logins.find(account_id)
            if login is None or login["pool"] != "self":
                raise WorkerError(409, "没有可以采集这个账号的登录：先在设置页添加这个账号自己的 cookie。")
            senders = [account_id]
        else:
            senders = self._logins.pool_members("alt")
            if not senders:
                raise WorkerError(409, "还没有小号：先在设置页添加一个。")
        for s in senders:
            TWLOG.clear(s)  # 只看这一次请求里 twscrape 报的警告
        pool = AccountsPool(str(self._logins.pool_file(via, account_id)), raise_when_no_account=True, wait_timeout=0)
        return senders, pool, self._make_api(pool)

    async def _retry_at(self, pool: AccountsPool, senders: list[str], via: Via, queues: tuple[str, ...]) -> datetime:
        """没有能用的号：都失效了、或者连不上就报错；都在限流中就给出最早什么时候能再试。"""
        who = "这个账号自己的" if via == "self" else "小号的"
        accounts = [a for s in senders if (a := await pool.get_account(s)) is not None and a.active]
        if not accounts:
            raise WorkerError(409, f"{who} cookie 失效了，请在设置页更新。")
        if error := next((e for s in senders if (e := TWLOG.network_error(s))), None):
            raise WorkerError(502, f"连不上 X（检查代理或本机网络）：{error}")
        # 每个号要等它在这些接口上的锁都过期；最早空出来的那个号就是能再试的时候。
        now = datetime.now(UTC)
        return min(max((t for q in queues if (t := a.locks.get(q))), default=now) for a in accounts)

    def _stalled(self, senders: list[str]) -> str:
        last = next((t for s in senders if (t := TWLOG.last(s))), None)
        hint = f"twscrape 最后报的是：{redact_text(last)}" if last else "可能是代理或网络不通"
        return f"等了 {self._timeout:.0f} 秒 X 还没有响应（{hint}）。"


# ---- 读页面 ----


class Collected:
    """攒下一批帖子和作者，每条、每人一份。"""

    def __init__(self) -> None:
        self._posts: dict[str, Post] = {}
        self._profiles: dict[str, Profile] = {}

    def add(self, tweet: Any, direct: bool, depth: int = 0) -> None:
        """记下一条有自己内容的帖子，和它引用的（转发由调用方拆开）。"""
        known = self._posts.get(tweet.id_str)
        if known is None or (direct and not known.direct):
            self._posts[tweet.id_str] = to_post(tweet, direct)
        if known is None:
            # 响应里没带作者资料时，twscrape 给的是没有 handle 的占位，不当资料存。
            if tweet.user.username:
                self._profiles.setdefault(tweet.user.id_str, to_profile(tweet.user))
            if tweet.quotedTweet is not None and depth < MAX_NESTING:
                self.add(tweet.quotedTweet, False, depth + 1)

    def __contains__(self, post_id: str) -> bool:
        return post_id in self._posts

    def get(self, post_id: str) -> Post | None:
        return self._posts.get(post_id)

    def result(self) -> tuple[list[Post], list[Profile]]:
        return list(self._posts.values()), list(self._profiles.values())


@dataclasses.dataclass
class Entry:
    id: str
    # X 给的作者 ID；没有内容时不知道。
    author_id: str | None
    pinned: bool


def read_page(payload: dict, account_id: str) -> TimelinePage:
    """时间线的一页响应 → 属于这个账号的条目、它们的内容、提到却没有内容的。
    会话里别人的回复不要；没有内容又不知道作者的记进 missing，由 Node 决定要不要查。"""
    tweets = _all_tweets(payload)
    entries = list(_entries(payload))
    found = Collected()
    items: dict[str, TimelineItem] = {}
    missing: dict[str, MissingPost] = {}
    # 普通条目在前：一条既是置顶、又正好在这一页的，按普通条目算。
    for e in sorted(entries, key=lambda e: e.pinned):
        tweet = tweets.get(e.id)
        if tweet is None:
            if e.author_id in (None, account_id):
                missing.setdefault(e.id, MissingPost(id=e.id, reason="parse"))
            continue
        if tweet.user.id_str != account_id or e.id in items:
            continue
        original = tweet.retweetedTweetIdStr
        items[e.id] = TimelineItem(id=e.id, kind="repost" if original else "post", post_id=original or e.id, at=tweet.date, pinned=e.pinned)
        if original is None:
            found.add(tweet, direct=True)
        elif tweet.retweetedTweet is not None:
            found.add(tweet.retweetedTweet, direct=False)
        else:
            missing.setdefault(original, MissingPost(id=original, reason="repost"))
    seen = {e.id for e in entries}
    for post_id in _conversation_ids(payload):
        if post_id in seen:
            continue
        # 折叠了、但被同一页的转发或引用带出了内容：是账号自己的就照样算一条，不然它进不了时间线。
        if (post := found.get(post_id)) is not None:
            if post.author_id == account_id and post_id not in items:
                items[post_id] = TimelineItem(id=post_id, kind="post", post_id=post_id, at=post.posted_at, pinned=False)
        else:
            missing.setdefault(post_id, MissingPost(id=post_id, reason="collapsed"))
    posts, profiles = found.result()
    # 同一页里别处带出了内容的不算没拿到。
    return TimelinePage(items=list(items.values()), posts=posts, profiles=profiles, missing=[m for m in missing.values() if m.id not in found])


def _all_tweets(payload: dict) -> dict[str, Any]:
    """页面里解析得出的全部帖子，包括嵌在转发、引用里的：同一页里又被转发的那条，parse_tweets 只附在转发里给出。"""
    out: dict[str, Any] = {}

    def add(tweet: Any, depth: int) -> None:
        if tweet is None or depth > MAX_NESTING or tweet.id_str in out:
            return
        out[tweet.id_str] = tweet
        add(tweet.retweetedTweet, depth + 1)
        add(tweet.quotedTweet, depth + 1)

    for tweet in list(parse_tweets(payload)):
        add(tweet, 0)
    return out


def _walk(value: Any) -> Iterator[dict]:
    if isinstance(value, dict):
        yield value
        for v in value.values():
            yield from _walk(v)
    elif isinstance(value, list):
        for v in value:
            yield from _walk(v)


def _entries(payload: dict) -> Iterator[Entry]:
    """页面列出的条目（会话模块里的也算），按页面上的顺序。广告不算。"""
    for ins in _walk(payload):
        if not isinstance(ins.get("type"), str) or not ins["type"].startswith("Timeline"):
            continue
        pinned = ins["type"] == "TimelinePinEntry"
        for source in (ins.get("entry"), ins.get("entries"), ins.get("moduleItems")):
            for x in _walk(source):
                m = _TWEET_ENTRY.search(x["entryId"]) if isinstance(x.get("entryId"), str) else None
                if m is None:
                    continue
                content = (x.get("content") or x.get("item") or {}).get("itemContent") or {}
                if "promotedMetadata" in content:
                    continue
                result = (content.get("tweet_results") or {}).get("result") or {}
                result = result.get("tweet") or result
                legacy = result.get("legacy") or {}
                yield Entry(id=str(result.get("rest_id") or m.group(1)), author_id=legacy.get("user_id_str"), pinned=pinned)


def _conversation_ids(payload: dict) -> Iterator[str]:
    """会话模块列出的整串帖子 ID。折叠的会话只给其中几条的内容。"""
    for x in _walk(payload):
        ids = (x.get("conversationMetadata") or {}).get("allTweetIds") if isinstance(x.get("conversationMetadata"), dict) else None
        for i in ids or []:
            if isinstance(i, str) and re.fullmatch(r"[1-9][0-9]{0,19}", i):
                yield i


def bottom_cursor(payload: dict) -> str | None:
    value = next((x.get("value") for x in _walk(payload) if x.get("cursorType") == "Bottom"), None)
    return value if isinstance(value, str) and value else None


def is_unavailable(payload: Any, post_id: str) -> bool:
    """X 是不是明确说了这条帖子看不到。证据不足（响应不完整、解析失败、只是别的回复看不到）一律不算，留着以后再查。"""
    nodes = list(_walk(payload))
    if any(x.get("__typename") == "Tweet" and x.get("rest_id") == post_id for x in nodes):
        return False  # 内容在，只是没解析出来
    errors = payload.get("errors") or [] if isinstance(payload, dict) else []
    if any(isinstance(e, dict) and (e.get("code") == 144 or "No status found with that ID" in str(e.get("message", ""))) for e in errors):
        return True
    entry = next((x for x in nodes if x.get("entryId") == f"tweet-{post_id}"), None)
    if entry is not None and any(x.get("__typename") in ("TweetTombstone", "TweetUnavailable") for x in _walk(entry)):
        return True
    # 会话完整结束了，它的位置却是空的。
    ended = {x.get("direction") for x in nodes if x.get("type") == "TimelineTerminateTimeline"}
    if errors or entry is None or not {"Top", "Bottom"} <= ended:
        return False
    results = ((entry.get("content") or {}).get("itemContent") or {}).get("tweet_results")
    return isinstance(results, dict) and not results.get("result")


# ---- twscrape 的 Tweet → 协议 ----


def to_post(t: Any, direct: bool) -> Post:
    text = plain_text(t.rawContent or "")
    return Post(
        id=t.id_str,
        author_id=t.user.id_str,
        reply_to_id=t.inReplyToTweetIdStr or None,
        reply_to_user_id=t.inReplyToUser.id_str if t.inReplyToUser else None,
        quoted_id=t.quotedTweetIdStr or None,
        text=text,
        links=bio_links(text, t.links or []),
        posted_at=t.date,
        media=to_media(t.media),
        direct=direct,
        payload=dataclasses.replace(t, retweetedTweet=None, quotedTweet=None).json(),
    )


def plain_text(text: str) -> str:
    """X 给的普通帖子正文里 & < > 是转义过的（&amp; 等），长文的不是，twscrape 都原样给出，也不说是哪种。
    转义过的正文里不会有单独的 < > &，有就是长文，不动它。"""
    if re.search(r"[<>]|&(?!(?:amp|lt|gt);)", text):
        return text
    return text.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")


def to_media(media: Any) -> list[PostMedia]:
    """只有这条帖子自己的媒体；嵌套的转发、引用里的属于它们自己。"""

    def item(m: Any, kind: Literal["photo", "video", "gif"], url: str | None) -> list[PostMedia]:
        if not url:
            return []
        return [PostMedia(x_media_id=m.id_str, kind=kind, url=url, alt_text=m.altText, width=m.width, height=m.height)]

    out: list[PostMedia] = []
    for m in media.photos:
        out += item(m, "photo", m.url)
    for m in media.videos:
        out += item(m, "video", best_variant(m.variants))
    for m in media.animated:
        out += item(m, "gif", m.videoUrl)
    return out


def best_variant(variants: list[Any]) -> str | None:
    """码率最高的 mp4。先去掉没有地址的再比；码率不是数字的当作 0（仍是有效的版本）。"""

    def rate(v: Any) -> float:
        return v.bitrate if isinstance(v.bitrate, int | float) and not isinstance(v.bitrate, bool) else 0

    usable = [v for v in variants if v.url and v.contentType == "video/mp4"]
    return max(usable, key=rate).url if usable else None
