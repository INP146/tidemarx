"""TwscrapeUserLookup 对 twscrape 各种结果的处理。替换掉 twscrape 发请求的方法，不连网。"""

import asyncio
from types import SimpleNamespace

import pytest
from twscrape import API
from twscrape.accounts_pool import NoAccountError
from twscrape.queue_client import ApiError
from twscrape.utils import parse_cookies

from x_follower_worker.errors import WorkerError
from x_follower_worker.protocol import Cookies
from x_follower_worker.users import TwscrapeUserLookup, twscrape_cookies
from twscrape.logger import logger

from .conftest import AUTH, CT0

COOKIES = Cookies(auth_token=AUTH, ct0=CT0)


def test_cookies_reach_twscrape_unchanged():
    assert parse_cookies(twscrape_cookies(COOKIES)) == {"auth_token": AUTH, "ct0": CT0}


def test_returns_the_user_and_uses_only_the_given_cookie(tmp_path, monkeypatch):
    seen = {}

    async def user_by_login(self, login):
        [acc] = await self.pool.get_all()
        seen["cookies"], seen["login"] = acc.cookies, login
        return SimpleNamespace(id_str="900", username="spare", displayname="Spare")

    monkeypatch.setattr(API, "user_by_login", user_by_login)
    user = asyncio.run(TwscrapeUserLookup(tmp_path).by_handle(COOKIES, "spare", None))
    assert (user.id, user.username, user.display_name) == ("900", "spare", "Spare")
    assert seen == {"cookies": {"auth_token": AUTH, "ct0": CT0}, "login": "spare"}
    assert list(tmp_path.iterdir()) == []  # 临时池用完就删


def test_returns_none_for_an_unknown_user(tmp_path, monkeypatch):
    async def user_by_id(self, uid):
        assert uid == 555
        return None

    monkeypatch.setattr(API, "user_by_id", user_by_id)
    assert asyncio.run(TwscrapeUserLookup(tmp_path).by_id(COOKIES, "555", None)) is None


def test_explains_a_rejected_cookie(tmp_path, monkeypatch):
    async def user_by_login(self, login):
        # twscrape 遇到 (32) 会把账号标成 inactive，再去找下一个账号；没有了就抛 NoAccountError。
        [acc] = await self.pool.get_all()
        await self.pool.mark_inactive(acc.username, "(32) Could not authenticate you")
        raise NoAccountError("No account available for queue UserByScreenName")

    monkeypatch.setattr(API, "user_by_login", user_by_login)
    with pytest.raises(WorkerError) as e:
        asyncio.run(TwscrapeUserLookup(tmp_path).by_handle(COOKIES, "spare", None))
    assert e.value.status == 400 and "Could not authenticate you" in e.value.message
    assert list(tmp_path.iterdir()) == []


def test_tells_a_rate_limit_apart_from_a_bad_cookie(tmp_path, monkeypatch):
    async def user_by_login(self, login):
        raise NoAccountError("No account available for queue UserByScreenName")  # 账号还是可用的，只是被锁

    monkeypatch.setattr(API, "user_by_login", user_by_login)
    with pytest.raises(WorkerError) as e:
        asyncio.run(TwscrapeUserLookup(tmp_path).by_handle(COOKIES, "spare", None))
    assert e.value.status == 429


def test_passes_x_errors_on(tmp_path, monkeypatch):
    async def user_by_login(self, login):
        raise ApiError("API error: 200 - UserByScreenName - (131) Internal error", ["(131) Internal error"])

    monkeypatch.setattr(API, "user_by_login", user_by_login)
    with pytest.raises(WorkerError) as e:
        asyncio.run(TwscrapeUserLookup(tmp_path).by_handle(COOKIES, "spare", None))
    assert e.value.status == 502 and "(131)" in e.value.message


def test_sends_the_lookup_through_the_given_proxy(tmp_path, monkeypatch):
    seen = {}

    async def user_by_id(self, uid):
        [acc] = await self.pool.get_all()
        seen["proxy"] = acc.resolve_proxy()
        return SimpleNamespace(id_str="100", username="me", displayname="Me")

    monkeypatch.setattr(API, "user_by_id", user_by_id)
    asyncio.run(TwscrapeUserLookup(tmp_path).by_id(COOKIES, "100", "socks5://me:pw@127.0.0.1:1080"))
    assert seen == {"proxy": "socks5://me:pw@127.0.0.1:1080"}


def test_tells_an_unreachable_proxy_apart_from_a_rate_limit(tmp_path, monkeypatch):
    async def user_by_id(self, uid):
        # twscrape 连不上时重试两次，然后把账号冷却 60 秒（只写一条警告），找不到下一个账号就抛 NoAccountError。
        [acc] = await self.pool.get_all()
        logger.warning(f"ConnectError: Failed to connect to proxy http://me:pw@127.0.0.1:9; username={acc.username}; queue=UserByRestId; backend=curl; proxy=True; cooling account for 60s")
        raise NoAccountError("No account available for queue UserByRestId")

    monkeypatch.setattr(API, "user_by_id", user_by_id)
    with pytest.raises(WorkerError) as e:
        asyncio.run(TwscrapeUserLookup(tmp_path).by_id(COOKIES, "100", "http://me:pw@127.0.0.1:9"))
    assert e.value.status == 502
    assert "连不上 X" in e.value.message and "Failed to connect to proxy" in e.value.message
    assert "pw" not in e.value.message and "me:***@" in e.value.message
