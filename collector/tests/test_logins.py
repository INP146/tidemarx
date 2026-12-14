import asyncio
import json
from datetime import UTC, datetime, timedelta

from twscrape.utils import utc

from x_follower_worker.errors import WorkerError
from x_follower_worker.protocol import Login

from .conftest import AUTH, COOKIES, CT0


def add_lookup(client, username="spare", proxy=None):
    return client.post("/logins", json={"pool": "lookup", "cookies": COOKIES, "username": username, "proxy": proxy})


def add_self(client, user_id="100", proxy=None):
    return client.post("/logins", json={"pool": "self", "cookies": COOKIES, "userId": user_id, "proxy": proxy})


def account(logins, pool, user_id):
    return asyncio.run(logins.accounts_pool(pool, user_id).get_account(user_id))


def test_adds_a_lookup_login_by_handle(client, logins, lookup):
    res = add_lookup(client, "Spare")
    assert res.status_code == 200
    body = res.json()
    Login.model_validate_json(json.dumps(body))  # 响应符合协议
    assert body | {"addedAt": None} == {
        "userId": "900", "username": "spare", "displayName": "Spare", "pool": "lookup", "proxy": None,
        "status": "active", "limitedUntil": None, "lastUsedAt": None, "addedAt": None,
    }
    assert [c[:2] for c in lookup.calls] == [("handle", "Spare")]
    # twscrape 的池里以用户 ID 为主键，cookie 原样存下。
    acc = account(logins, "lookup", "900")
    assert acc.cookies == {"auth_token": AUTH, "ct0": CT0} and acc.active
    assert client.get("/logins").json() == [body]


def test_adds_a_self_login_as_the_account_it_collects(client, logins, lookup):
    lookup.users[1] = lookup.users[1].__class__("100", "me_renamed", "Me")
    res = add_self(client)
    assert res.status_code == 200
    assert res.json()["username"] == "me_renamed" and res.json()["pool"] == "self"
    assert [c[:2] for c in lookup.calls] == [("id", "100")]
    assert logins.pool_file("self", "100").exists()
    assert account(logins, "lookup", "100") is None  # 不会进查资料池


def test_reports_users_x_does_not_know(client):
    res = add_lookup(client, "nobody")
    assert res.status_code == 404 and "@nobody" in res.json()["message"]
    assert add_self(client, "555").status_code == 404
    assert client.get("/logins").json() == []


def test_refuses_a_cookie_x_rejects_and_keeps_nothing(client, logins, lookup):
    lookup.reject = WorkerError(400, "这份 cookie 登录不上")
    res = add_lookup(client)
    assert res.status_code == 400 and res.json() == {"message": "这份 cookie 登录不上"}
    assert client.get("/logins").json() == []
    assert account(logins, "lookup", "900") is None


def test_refuses_the_same_account_twice_even_for_another_pool(client):
    assert add_lookup(client).status_code == 200
    res = client.post("/logins", json={"pool": "self", "cookies": COOKIES, "userId": "900", "proxy": None})
    assert res.status_code == 409 and "已经添加过了" in res.json()["message"]


def test_maps_twscrape_state_to_status(client, logins):
    add_lookup(client)
    pool = logins.accounts_pool("lookup", "900")
    until = (datetime.now(UTC) + timedelta(minutes=10)).replace(microsecond=0)
    asyncio.run(pool.lock_until("900", "UserByScreenName", int(until.timestamp()), 1))
    [login] = client.get("/logins").json()
    assert login["status"] == "rate_limited"
    assert datetime.fromisoformat(login["limitedUntil"]) == until
    assert login["lastUsedAt"] is not None
    # 过期的锁不算限流。
    asyncio.run(pool.lock_until("900", "UserByScreenName", utc.ts() - 60))
    assert client.get("/logins").json()[0]["status"] == "active"
    asyncio.run(pool.mark_inactive("900", "(32) Could not authenticate you"))
    assert client.get("/logins").json()[0] | {"lastUsedAt": None} == login | {"status": "invalid", "limitedUntil": None, "lastUsedAt": None}


def test_replaces_cookies_after_checking_them(client, logins, lookup):
    add_self(client)
    asyncio.run(logins.accounts_pool("self", "100").mark_inactive("100", "(32) Could not authenticate you"))
    new = {"authToken": "f" * 40, "ct0": "e" * 32}
    lookup.users[1] = lookup.users[1].__class__("100", "me2", "Me 2")
    res = client.put("/logins/100/cookies", json={"cookies": new})
    assert res.status_code == 200
    assert res.json()["status"] == "active" and res.json()["username"] == "me2"
    assert lookup.calls[-1][:2] == ("id", "100")
    assert account(logins, "self", "100").cookies == {"auth_token": "f" * 40, "ct0": "e" * 32}


def test_keeps_old_cookies_when_the_new_ones_fail(client, logins, lookup):
    add_self(client)
    lookup.reject = WorkerError(400, "这份 cookie 登录不上")
    assert client.put("/logins/100/cookies", json={"cookies": {"authToken": "f" * 40, "ct0": "e" * 32}}).status_code == 400
    assert account(logins, "self", "100").cookies["auth_token"] == AUTH


def test_deletes_a_login_with_its_cookies(client, logins):
    add_lookup(client)
    add_self(client)
    assert client.delete("/logins/100").status_code == 200
    assert not logins.pool_file("self", "100").exists()
    assert client.delete("/logins/900").json() == {}
    assert account(logins, "lookup", "900") is None
    assert client.get("/logins").json() == []
    assert client.delete("/logins/900").status_code == 404
    assert client.put("/logins/900/cookies", json={"cookies": COOKIES}).status_code == 404


def test_turns_bad_requests_into_a_message_without_echoing_cookies(client):
    res = client.post("/logins", json={"pool": "lookup", "cookies": {"authToken": "secret", "ct0": CT0}, "username": "spare", "proxy": None})
    assert res.status_code == 400
    assert "格式不对" in res.json()["message"] and "secret" not in res.text
    assert client.delete("/logins/abc").status_code == 400


PROXY = "socks5://me:s3cret@127.0.0.1:1080"


def test_stores_a_proxy_and_never_shows_its_password(client, logins, lookup):
    res = add_lookup(client, proxy=PROXY)
    assert res.status_code == 200
    assert res.json()["proxy"] == "socks5://me:***@127.0.0.1:1080"
    assert "s3cret" not in client.get("/logins").text
    # 验证用的那一次查询也走代理。
    assert lookup.calls[-1][3] == PROXY
    # twscrape 的账号里存完整的代理，发请求时用它。
    assert account(logins, "lookup", "900").proxy == PROXY


def test_changes_a_proxy_after_trying_it(client, logins, lookup):
    add_self(client)
    new = "http://proxy.example.com:8080"
    res = client.put("/logins/100/proxy", json={"proxy": new})
    assert res.status_code == 200 and res.json()["proxy"] == new
    assert lookup.calls[-1][:2] == ("id", "100") and lookup.calls[-1][3] == new
    assert lookup.calls[-1][2].auth_token == AUTH  # 用池里现有的 cookie 去试
    assert account(logins, "self", "100").proxy == new
    # 清掉代理。
    assert client.put("/logins/100/proxy", json={"proxy": None}).json()["proxy"] is None
    assert account(logins, "self", "100").proxy is None


def test_keeps_the_old_proxy_when_the_new_one_fails(client, logins, lookup):
    add_self(client, proxy=PROXY)
    lookup.reject = WorkerError(502, "连不上 X")
    res = client.put("/logins/100/proxy", json={"proxy": "http://127.0.0.1:9"})
    assert res.status_code == 502
    assert account(logins, "self", "100").proxy == PROXY


def test_checks_new_cookies_through_the_accounts_proxy(client, lookup):
    add_self(client, proxy=PROXY)
    client.put("/logins/100/cookies", json={"cookies": {"authToken": "f" * 40, "ct0": "e" * 32}})
    assert lookup.calls[-1][3] == PROXY


def test_rejects_malformed_proxies(client):
    assert add_lookup(client, proxy="127.0.0.1:1080").status_code == 400
    assert client.put("/logins/900/proxy", json={"proxy": "socks5://h"}).status_code == 400
