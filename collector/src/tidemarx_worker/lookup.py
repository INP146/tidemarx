"""查资料：用小号池逐个查用户（twscrape 0.21 没有批量按 ID 查的接口，不自己补）。

- 一批最多 10 个，一个一个查，同一时间只查一批：请求节奏交给 twscrape 和池里的账号轮换。
- 池子以 wait_timeout=0 创建：所有账号都被限流或失效时立刻停下，剩下的标成 deferred（这次没查成），
  由 Node 过一段时间再要，不在这里等。
- 查不到（user_by_id 返回 None）就是 X 上没有这个人：注销、被封或不存在，分不清是哪种。
"""

import asyncio
from collections.abc import Callable

from twscrape import AccountsPool
from twscrape.accounts_pool import NoAccountError
from twscrape.queue_client import AbortReqError

from .collect import ListApi, to_profile, twscrape_api
from .errors import WorkerError
from .logins import Logins
from .protocol import LookupResult, Profile, UserByHandleResult
from .redact import redact_text


class Lookup:
    def __init__(self, logins: Logins, make_api: Callable[[AccountsPool], ListApi] = twscrape_api):
        self._logins = logins
        self._make_api = make_api
        self._lock = asyncio.Lock()

    async def lookup(self, ids: list[str]) -> LookupResult:
        async with self._lock:
            pool_ids = self._logins.pool_members("alt")
            if not pool_ids:
                return LookupResult(users=[], missing=[], deferred=ids, deferred_reason="还没有小号，在设置页添加一个小号。")
            pool = AccountsPool(str(self._logins.pool_file("alt", "")), raise_when_no_account=True, wait_timeout=0)
            api = self._make_api(pool)
            users: list[Profile] = []
            missing: list[str] = []
            # 查的时候 twscrape 会给用到的账号加“正在用”的锁，不能显示成限流（见 Logins._to_login）。
            self._logins.use(pool_ids)
            try:
                for i, user_id in enumerate(ids):
                    try:
                        user = await api.user_by_id(int(user_id))
                    except NoAccountError:
                        return LookupResult(users=users, missing=missing, deferred=ids[i:], deferred_reason="小号都被限流或失效了，过一会儿再查。")
                    except AbortReqError as e:
                        return LookupResult(users=users, missing=missing, deferred=ids[i:], deferred_reason=f"X 返回了错误：{redact_text(str(e))}")
                    if user is None:
                        missing.append(user_id)
                    else:
                        users.append(to_profile(user))
            finally:
                self._logins.release(pool_ids)
            return LookupResult(users=users, missing=missing, deferred=[], deferred_reason=None)

    async def by_handle(self, handle: str) -> UserByHandleResult:
        """按 handle 查一个人（添加被追踪的账号时用），用小号池。和逐个查资料排同一把锁，请求节奏一样。
        查不到抛 404；没有小号、小号都被限流或失效时当场报错（429），不等。"""
        async with self._lock:
            pool_ids = self._logins.pool_members("alt")
            if not pool_ids:
                raise WorkerError(409, "还没有小号：先在设置页添加一个，用它来查这个账号。")
            pool = AccountsPool(str(self._logins.pool_file("alt", "")), raise_when_no_account=True, wait_timeout=0)
            api = self._make_api(pool)
            self._logins.use(pool_ids)
            try:
                user = await api.user_by_login(handle)
            except NoAccountError:
                raise WorkerError(429, "小号都被限流或失效了，过一会儿再试。") from None
            except AbortReqError as e:
                raise WorkerError(502, f"X 返回了错误：{redact_text(str(e))}") from None
            finally:
                self._logins.release(pool_ids)
            if user is None:
                raise WorkerError(404, f"X 上找不到 @{handle}。")
            return UserByHandleResult(profile=to_profile(user), followers_count=user.followersCount, friends_count=user.friendsCount)
