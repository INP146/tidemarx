from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from tidemarx_worker.app import create_app
from tidemarx_worker.collect import Collector
from tidemarx_worker.jobs import Jobs
from tidemarx_worker.lookup import Lookup
from tidemarx_worker.posts import Posts
from tidemarx_worker.errors import WorkerError
from tidemarx_worker.logins import Logins
from tidemarx_worker.protocol import Cookies
from tidemarx_worker.users import XUser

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


def user(id_str, **kw):
    """假的 twscrape User：只有用得到的字段。"""
    base = dict(id_str=id_str, username=f"u{id_str}", displayname=f"U{id_str}", profileImageUrl=f"https://pbs.twimg.com/profile_images/{id_str}_normal.jpg", protected=False, followersCount=0, friendsCount=0, rawDescription="", descriptionLinks=[], blue=False, blueType=None, verified=False, profileBannerUrl=None, location="", created=datetime(2020, 1, 2, tzinfo=UTC), statusesCount=0)
    return SimpleNamespace(**(base | kw))


class FakeListApi:
    """代替 twscrape.API：profile、followers、following 由测试给出；on_call 可以在请求时动账号池或抛错。"""

    def __init__(self):
        self.profile = user("100", username="me", displayname="Me", followersCount=3, friendsCount=1)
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
            yield user(i)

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
def lookup_api():
    """查资料用的假 twscrape：known 里的人查得到，其余查不到；on_call 可以抛错。"""
    api = SimpleNamespace(known={}, calls=[], on_call=None, pool=None)

    async def user_by_id(uid):
        api.calls.append(str(uid))
        if api.on_call:
            await api.on_call(api.pool, str(uid))
        return api.known.get(str(uid))

    async def user_by_login(handle):
        api.calls.append(f"@{handle}")
        if api.on_call:
            await api.on_call(api.pool, handle)
        return next((u for u in api.known.values() if u.username.lower() == handle.lower()), None)

    api.user_by_id = user_by_id
    api.user_by_login = user_by_login
    return api


@pytest.fixture
def lookup_service(logins, lookup_api):
    def make(pool):
        lookup_api.pool = pool
        return lookup_api

    return Lookup(logins, make)


@pytest.fixture
def posts_api():
    """拉帖子用的假 twscrape：pages 按游标给出页面（X 的原始响应），details 按 ID 给出单帖的响应；on_call 可以动账号池或抛错。"""
    api = SimpleNamespace(profile=user("100", username="me"), pages={}, details={}, calls=[], on_call=None, pool=None, closed=0)

    async def call(what, key):
        api.calls.append((what, key))
        if api.on_call:
            await api.on_call(api.pool, what, key)

    async def user_by_id(uid):
        await call("profile", str(uid))
        return api.profile

    async def user_tweets_and_replies_raw(uid, limit=-1, kv=None):
        cursor = (kv or {}).get("cursor")
        try:
            await call("timeline", cursor)
            if cursor in api.pages:
                yield SimpleNamespace(json=lambda: api.pages[cursor])
        finally:
            api.closed += 1

    async def tweet_details_raw(twid, kv=None):
        await call("detail", str(twid))
        return SimpleNamespace(json=lambda: api.details.get(str(twid), {}))

    api.user_by_id = user_by_id
    api.user_tweets_and_replies_raw = user_tweets_and_replies_raw
    api.tweet_details_raw = tweet_details_raw
    return api


@pytest.fixture
def posts_service(logins, posts_api):
    def make(pool):
        posts_api.pool = pool
        return posts_api

    return Posts(logins, make)


@pytest.fixture
def jobs(collector):
    return Jobs(collector)


@pytest.fixture
def client(logins, jobs, lookup_service, posts_service):
    # 放在 with 里：整个测试共用一个事件循环，后台采集任务在请求结束后还能接着跑。
    with TestClient(create_app(logins, jobs, lookup_service, posts_service)) as c:
        yield c
