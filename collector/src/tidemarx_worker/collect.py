"""拉一个被追踪账号的 follower 和 following。设计见 docs/architecture.md“以后的数据源”。

- 用哪个池由 Node 指定：alt 小号池（默认；对方锁推时小号看不到列表，报 code=protected，Node 记为跳过），
  或 self 池（这个账号自己的登录，池里只有它，请求一定由它自己发出）。
- 顺序：twscrape 按 X 返回的条目顺序给出用户（越靠前越晚关注），跨页的重复它已经去掉，这里再按第一次出现去一次重，
  保证 Node 收到的列表没有重复（Node 收到重复会把这次采集记为失败）。
- 完整性不在这里判断：twscrape 遇到连续空页、翻页卡住、单条解析失败时会静默少给，Node 拿资料里的人数核对。
- 限流时 twscrape 锁住账号，等到窗口结束再接着翻；每次最多等 WAIT_TIMEOUT_S，所以大账号可能要很久。
  采集在后台进行（jobs.py），Node 轮询进度，不靠一个长时间挂着的 HTTP 请求。
"""

from collections.abc import AsyncIterator, Callable, Coroutine
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Literal, NamedTuple, Protocol

from twscrape import API, AccountsPool
from twscrape.accounts_pool import NoAccountError
from twscrape.queue_client import AbortReqError, GqlFeaturesOutdatedError

from .errors import WorkerError
from .logins import Logins
from .protocol import BioLink, CollectedAccount, CollectProgress, CollectResult, Profile, ReportedCounts
from .twlog import TWLOG

# 一个限流窗口是 15 分钟，多给一点。超过它说明不是普通的限流，停下来报错，不无限等。
WAIT_TIMEOUT_S = 20 * 60
WAIT_INTERVAL_S = 30


class ListApi(Protocol):
    """twscrape.API 里用到的部分。测试里换成假的。"""

    async def user_by_id(self, uid: int) -> Any: ...

    async def user_by_login(self, login: str) -> Any: ...

    def followers(self, uid: int) -> AsyncIterator[Any]: ...

    def following(self, uid: int) -> AsyncIterator[Any]: ...


def twscrape_api(pool: AccountsPool) -> ListApi:
    return API(pool)


@dataclass
class Progress:
    """采集进度，后台任务边拉边改，查询时转成 CollectProgress。"""

    phase: Literal["profile", "followers", "following"] = "profile"
    followers: int = 0
    following: int = 0
    reported: ReportedCounts | None = None
    updated_at: datetime = field(default_factory=lambda: datetime.now(UTC))

    def touch(self) -> None:
        self.updated_at = datetime.now(UTC)

    def snapshot(self) -> CollectProgress:
        return CollectProgress(phase=self.phase, followers=self.followers, following=self.following, reported=self.reported, updated_at=self.updated_at)


class Started(NamedTuple):
    """Collector.start 的结果：发请求的采集账号（用户 ID，看门狗据此找 twscrape 的警告），和真正去拉的协程。"""

    senders: list[str]
    run: Coroutine[Any, Any, CollectResult]


class Collector:
    def __init__(self, logins: Logins, make_api: Callable[[AccountsPool], ListApi] = twscrape_api, wait_timeout: float = WAIT_TIMEOUT_S):
        self._logins = logins
        self._make_api = make_api
        self._wait_timeout = wait_timeout
        # 正在采集的被追踪账号（用户 ID），同一个账号同时只有一次。
        self._collecting: set[str] = set()
        # 小号池同时只采一个账号：池里的号翻页时被 twscrape 锁着，第二个采集只能干等，等久了会被误报成限流。
        # 排队由 Node 负责（它知道还有谁在等），这里只兜底拒绝。
        self._alt_collecting: str | None = None

    def start(self, account_id: str, via: Literal["alt", "self"], progress: Progress) -> Started:
        """当场检查能不能采（不能就抛 WorkerError），并把账号标成“正在采集”；返回的协程负责真正去拉，结束时解除标记。
        调用方必须立刻把协程交给事件循环（jobs.py），否则账号会一直显示正在采集。"""
        if account_id in self._collecting:
            raise WorkerError(409, "这个账号正在采集，等它结束。")
        if via == "self":
            login = self._logins.find(account_id)
            if login is None or login["pool"] != "self":
                raise WorkerError(409, "没有可以采集这个账号的登录：先在设置页添加这个账号自己的 cookie。")
            senders = [account_id]
        else:
            senders = self._logins.pool_members("alt")
            if not senders:
                raise WorkerError(409, "还没有小号：先在设置页添加一个。")
            if self._alt_collecting is not None:
                raise WorkerError(409, "小号池正在采集别的账号，等它结束。")
            self._alt_collecting = account_id
        self._collecting.add(account_id)
        self._logins.use(senders)
        for s in senders:
            TWLOG.clear(s)  # 只看这一次采集里 twscrape 报的警告
        return Started(senders, self._run(account_id, via, senders, progress))

    async def _run(self, account_id: str, via: Literal["alt", "self"], senders: list[str], progress: Progress) -> CollectResult:
        pool = AccountsPool(
            str(self._logins.pool_file(via, account_id)),
            raise_when_no_account=True,
            wait_timeout=self._wait_timeout,
            wait_interval=WAIT_INTERVAL_S,
        )
        api = self._make_api(pool)
        uid = int(account_id)
        # 发请求的是谁，写在错误信息里。
        who = f"@{self._logins.find(account_id)['username']} " if via == "self" else "小号"
        try:
            profile = await api.user_by_id(uid)
            if profile is None:
                raise WorkerError(404, f"X 上找不到这个账号（ID {account_id}），可能已经注销或被封。")
            if via == "alt" and profile.protected:
                raise WorkerError(409, f"@{profile.username} 是锁推账号，小号看不到它的列表。", code="protected")
            progress.reported = ReportedCounts(followers=profile.followersCount, following=profile.friendsCount)
            progress.phase = "followers"
            progress.touch()
            profiles: dict[str, Profile] = {account_id: to_profile(profile)}
            followers = await self._ids(api.followers(uid), progress, "followers", profiles)
            progress.phase = "following"
            progress.touch()
            following = await self._ids(api.following(uid), progress, "following", profiles)
        except NoAccountError:
            accounts = [await pool.get_account(s) for s in senders]
            usable = [a for a in accounts if a is not None and a.active]
            if not usable:
                reasons = "；".join(a.error_msg for a in accounts if a and a.error_msg)
                said = f"（X 说：{reasons}）" if reasons else ""
                raise WorkerError(409, f"{who}的 cookie {'都' if via == 'alt' else ''}失效了，请在设置页更新{said}。") from None
            if error := next((e for s in senders if (e := TWLOG.network_error(s))), None):
                raise WorkerError(502, f"{who}连不上 X（检查代理或本机网络）：{error}") from None
            raise WorkerError(429, f"{who}被 X 限流，等了 {self._wait_timeout / 60:.0f} 分钟还没恢复，这次先不采了。") from None
        except GqlFeaturesOutdatedError as e:
            raise WorkerError(502, f"X 的接口变了，需要升级 twscrape：{e}") from None
        except AbortReqError as e:
            raise WorkerError(502, f"X 返回了错误：{e}") from None
        finally:
            self._collecting.discard(account_id)
            self._logins.release(senders)
            if self._alt_collecting == account_id:
                self._alt_collecting = None
        # 快照时间取拉完的时刻：翻页期间发生的变化可能已经被拉到，事件的时间上界（not_after）必须不早于它们。
        taken_at = datetime.now(UTC)
        if via == "self":
            await self._logins.refresh_profile(account_id, profile.username, profile.displayname)
        return CollectResult(
            taken_at=taken_at,
            account=CollectedAccount(
                id=account_id,
                username=profile.username,
                display_name=profile.displayname,
                followers_count=profile.followersCount,
                friends_count=profile.friendsCount,
            ),
            followers=followers,
            following=following,
            profiles=list(profiles.values()),
        )

    @staticmethod
    async def _ids(users: AsyncIterator[Any], progress: Progress, kind: Literal["followers", "following"], profiles: dict[str, Profile]) -> list[str]:
        seen: dict[str, None] = {}
        async for u in users:
            if u.id_str not in seen:
                seen[u.id_str] = None
                profiles.setdefault(u.id_str, to_profile(u))
                setattr(progress, kind, len(seen))
                progress.touch()
        return list(seen)


def to_profile(u: Any) -> Profile:
    """twscrape 的 User → 协议里的 Profile。"""
    return Profile(
        id=u.id_str,
        username=u.username,
        display_name=u.displayname,
        avatar_url=u.profileImageUrl or None,
        protected=bool(u.protected),
        description=u.rawDescription or "",
        description_links=bio_links(u.rawDescription or "", u.descriptionLinks or []),
        verified=verified_kind(u),
        banner_url=u.profileBannerUrl or None,
        location=u.location or "",
        # X 没给注册时间时 twscrape 填 1970 年，当作不知道。
        joined_at=u.created if u.created.year > 1970 else None,
        # 只是显示用的数字：X 万一给出负数，不能让整次采集因此失败。
        followers_count=max(u.followersCount, 0),
        following_count=max(u.friendsCount, 0),
        posts_count=max(u.statusesCount, 0),
    )


def bio_links(text: str, links: list[Any]) -> list[BioLink]:
    """简介里 t.co 短链对应的原地址（twscrape 的 descriptionLinks，来自 X 的 entities）。
    descriptionLinks 里还混着资料里“网站”一栏的链接，不在简介文字里的去掉；同一个短链只留一份。"""
    out: dict[str, BioLink] = {}
    for link in links:
        if link.tcourl and link.url and link.tcourl in text:
            out.setdefault(link.tcourl, BioLink(short_url=link.tcourl, url=link.url, display=link.text or link.url))
    return list(out.values())


def verified_kind(u: Any) -> Literal["blue", "business", "government"] | None:
    """X 的认证标记：verified_type 为 Business（金标）、Government（灰标）优先，其次是付费蓝标（is_blue_verified）。
    老式的 verified 在 2023 年后只剩机构账号还带着，也算蓝标。"""
    kind = (u.blueType or "").lower()
    if kind in ("business", "government"):
        return kind
    return "blue" if u.blue or u.verified else None
