"""拉一个被追踪账号自己的 follower 和 following（self 采集）。设计见 docs/architecture.md“以后的数据源”。

- 只用这个账号自己的 self 池：池里只有它，请求一定由它自己发出。
- 顺序：twscrape 按 X 返回的条目顺序给出用户（越靠前越晚关注），跨页的重复它已经去掉，这里再按第一次出现去一次重，
  保证 Node 收到的列表没有重复（Node 收到重复会把这次采集记为失败）。
- 完整性不在这里判断：twscrape 遇到连续空页、翻页卡住、单条解析失败时会静默少给，Node 拿资料里的人数核对。
- 限流时 twscrape 锁住账号，等到窗口结束再接着翻；每次最多等 WAIT_TIMEOUT_S，所以大账号可能要很久。
  采集在后台进行（jobs.py），Node 轮询进度，不靠一个长时间挂着的 HTTP 请求。
"""

from collections.abc import AsyncIterator, Callable, Coroutine
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Literal, Protocol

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


class Collector:
    def __init__(self, logins: Logins, make_api: Callable[[AccountsPool], ListApi] = twscrape_api, wait_timeout: float = WAIT_TIMEOUT_S):
        self._logins = logins
        self._make_api = make_api
        self._wait_timeout = wait_timeout

    def start(self, account_id: str, progress: Progress) -> Coroutine[Any, Any, CollectResult]:
        """当场检查能不能采（不能就抛 WorkerError），并把账号标成“正在采集”；返回的协程负责真正去拉，结束时解除标记。
        调用方必须立刻把协程交给事件循环（jobs.py），否则账号会一直显示正在采集。"""
        login = self._logins.find(account_id)
        if login is None or login["pool"] != "self":
            raise WorkerError(409, "没有可以采集这个账号的登录：先在设置页添加这个账号自己的 cookie。")
        if account_id in self._logins.busy:
            raise WorkerError(409, f"@{login['username']} 正在采集，等它结束。")
        self._logins.busy.add(account_id)
        TWLOG.clear(account_id)  # 只看这一次采集里 twscrape 报的警告
        return self._run(account_id, login["username"], progress)

    async def _run(self, account_id: str, username: str, progress: Progress) -> CollectResult:
        pool = AccountsPool(
            str(self._logins.pool_file("self", account_id)),
            raise_when_no_account=True,
            wait_timeout=self._wait_timeout,
            wait_interval=WAIT_INTERVAL_S,
        )
        api = self._make_api(pool)
        uid = int(account_id)
        try:
            profile = await api.user_by_id(uid)
            if profile is None:
                raise WorkerError(404, f"X 上找不到 @{username}（ID {account_id}），可能已经注销或被封。")
            progress.reported = ReportedCounts(followers=profile.followersCount, following=profile.friendsCount)
            progress.phase = "followers"
            progress.touch()
            profiles: dict[str, Profile] = {account_id: to_profile(profile)}
            followers = await self._ids(api.followers(uid), progress, "followers", profiles)
            progress.phase = "following"
            progress.touch()
            following = await self._ids(api.following(uid), progress, "following", profiles)
        except NoAccountError:
            acc = await pool.get_account(account_id)
            if acc is None or not acc.active:
                reason = f"（X 说：{acc.error_msg}）" if acc and acc.error_msg else ""
                raise WorkerError(409, f"@{username} 的 cookie 失效了，请在设置页更新{reason}。") from None
            if error := TWLOG.network_error(account_id):
                raise WorkerError(502, f"@{username} 连不上 X（检查它的代理或本机网络）：{error}") from None
            raise WorkerError(429, f"@{username} 被 X 限流，等了 {self._wait_timeout / 60:.0f} 分钟还没恢复，这次先不采了。") from None
        except GqlFeaturesOutdatedError as e:
            raise WorkerError(502, f"X 的接口变了，需要升级 twscrape：{e}") from None
        except AbortReqError as e:
            raise WorkerError(502, f"X 返回了错误：{e}") from None
        finally:
            self._logins.busy.discard(account_id)
        # 快照时间取拉完的时刻：翻页期间发生的变化可能已经被拉到，事件的时间上界（not_after）必须不早于它们。
        taken_at = datetime.now(UTC)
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
