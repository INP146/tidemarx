from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from x_follower_worker.app import create_app
from x_follower_worker.collect import Collector
from x_follower_worker.jobs import Jobs
from x_follower_worker.errors import WorkerError
from x_follower_worker.logins import Logins
from x_follower_worker.protocol import Cookies
from x_follower_worker.users import XUser

AUTH = "0123456789abcdef0123456789abcdef01234567"
CT0 = "0123456789abcdef0123456789abcdef"
COOKIES = {"authToken": AUTH, "ct0": CT0}


class FakeUserLookup:
    """X 上的用户在 users 里；reject 设为一个 WorkerError 时，下一次查询抛它（模拟 cookie 失效、限流）。"""

    def __init__(self):
        self.users = [XUser("900", "spare", "Spare"), XUser("100", "me", "Me")]
        self.reject: WorkerError | None = None
        self.calls: list[tuple[str, str, Cookies, str | None]] = []

    def _check(self):
        if self.reject:
            e, self.reject = self.reject, None
            raise e

    async def by_handle(self, cookies, handle, proxy):
        self.calls.append(("handle", handle, cookies, proxy))
        self._check()
        return next((u for u in self.users if u.username.lower() == handle.lower()), None)

    async def by_id(self, cookies, user_id, proxy):
        self.calls.append(("id", user_id, cookies, proxy))
        self._check()
        return next((u for u in self.users if u.id == user_id), None)


@pytest.fixture
def lookup():
    return FakeUserLookup()


@pytest.fixture
def logins(tmp_path, lookup):
    return Logins(tmp_path / "worker", lookup)


class FakeListApi:
    """代替 twscrape.API：profile、followers、following 由测试给出；on_call 可以在请求时动账号池或抛错。"""

    def __init__(self):
        self.profile = SimpleNamespace(id_str="100", username="me", displayname="Me", followersCount=3, friendsCount=1)
        self.followers_ids = ["13", "12", "11"]
        self.following_ids = ["900"]
        self.on_call = None
        self.pool = None

    async def _hook(self, what):
        if self.on_call:
            await self.on_call(self.pool, what)

    async def user_by_id(self, uid):
        await self._hook("profile")
        return self.profile

    async def _users(self, what, ids):
        await self._hook(what)
        for i in ids:
            yield SimpleNamespace(id_str=i)

    def followers(self, uid):
        return self._users("followers", self.followers_ids)

    def following(self, uid):
        return self._users("following", self.following_ids)


@pytest.fixture
def list_api():
    return FakeListApi()


@pytest.fixture
def collector(logins, list_api):
    def make(pool):
        list_api.pool = pool
        return list_api

    return Collector(logins, make, wait_timeout=0)


@pytest.fixture
def jobs(collector):
    return Jobs(collector)


@pytest.fixture
def client(logins, jobs):
    # 放在 with 里：整个测试共用一个事件循环，后台采集任务在请求结束后还能接着跑。
    with TestClient(create_app(logins, jobs)) as c:
        yield c
