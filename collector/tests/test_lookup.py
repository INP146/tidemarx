from twscrape.accounts_pool import NoAccountError
from twscrape.queue_client import ApiError

from tidemarx_worker.protocol import LookupResult

from .conftest import COOKIES, user


def add_lookup(client, username="spare"):
    assert client.post("/logins", json={"pool": "alt", "cookies": COOKIES, "username": username, "proxy": None}).status_code == 200


def lookup(client, ids):
    res = client.post("/users/lookup", json={"ids": ids})
    assert res.status_code == 200, res.text
    LookupResult.model_validate_json(res.text)
    return res.json()


def test_looks_users_up_one_by_one_through_the_lookup_pool(client, lookup_api):
    add_lookup(client)
    lookup_api.known = {"11": user("11", protected=True), "12": user("12")}
    seen_pools = []

    async def on_call(pool, uid):
        seen_pools.append([a.username for a in await pool.get_all()])

    lookup_api.on_call = on_call
    body = lookup(client, ["11", "404", "12"])
    assert [u["id"] for u in body["users"]] == ["11", "12"] and body["users"][0]["protected"] is True
    assert body["missing"] == ["404"] and body["deferred"] == [] and body["deferredReason"] is None
    assert lookup_api.calls == ["11", "404", "12"]
    assert seen_pools == [["900"]] * 3  # 只用小号池


def test_defers_everything_without_a_lookup_login(client, lookup_api):
    add_self = client.post("/logins", json={"pool": "self", "cookies": COOKIES, "userId": "100", "proxy": None})
    assert add_self.status_code == 200
    body = lookup(client, ["11", "12"])
    assert body["deferred"] == ["11", "12"] and "小号" in body["deferredReason"]
    assert lookup_api.calls == []  # self 账号不会被拿来查资料


def test_stops_and_defers_the_rest_when_every_account_is_limited(client, lookup_api):
    add_lookup(client)
    lookup_api.known = {"11": user("11")}

    async def on_call(pool, uid):
        if uid == "12":
            raise NoAccountError("No account available for queue UserByRestId")

    lookup_api.on_call = on_call
    body = lookup(client, ["11", "12", "13"])
    assert [u["id"] for u in body["users"]] == ["11"]
    assert body["deferred"] == ["12", "13"] and "限流" in body["deferredReason"]
    assert lookup_api.calls == ["11", "12"]


def test_defers_the_rest_on_an_x_error(client, lookup_api):
    add_lookup(client)

    async def on_call(pool, uid):
        raise ApiError("API error: 200 - UserByRestId - (131) Internal error", ["(131) Internal error"])

    lookup_api.on_call = on_call
    body = lookup(client, ["11", "12"])
    assert body["deferred"] == ["11", "12"] and "(131)" in body["deferredReason"]


def test_does_not_show_lookup_accounts_as_limited_while_looking_up(client, lookup_api, logins):
    from twscrape.utils import utc

    add_lookup(client)
    during = {}

    async def on_call(pool, uid):
        await pool.lock_until("900", "UserByRestId", utc.ts() + 900)
        during["status"] = (await logins.list())[0].status

    lookup_api.on_call = on_call
    lookup(client, ["11"])
    assert during == {"status": "active"}
    assert not logins.busy


def test_limits_the_batch_size(client):
    assert client.post("/users/lookup", json={"ids": [str(i) for i in range(1, 12)]}).status_code == 400
    assert client.post("/users/lookup", json={"ids": []}).status_code == 400


# ---- 按 handle 查（添加被追踪的账号） ----


def test_finds_a_user_by_handle_through_the_alt_pool(client, lookup_api, logins):
    add_lookup(client)
    lookup_api.known = {"1800000000000000001": user("1800000000000000001", username="Someone", displayname="Someone", followersCount=311, friendsCount=102)}
    seen_pools = []

    async def on_call(pool, handle):
        seen_pools.append([a.username for a in await pool.get_all()])

    lookup_api.on_call = on_call
    res = client.post("/users/by-handle", json={"username": "someone"})
    assert res.status_code == 200
    body = res.json()
    assert body["profile"]["id"] == "1800000000000000001" and body["profile"]["username"] == "Someone"
    assert (body["followersCount"], body["friendsCount"]) == (311, 102)
    assert seen_pools == [["900"]]
    assert not logins.busy


def test_reports_an_unknown_handle_and_a_missing_alt_pool(client, lookup_api):
    res = client.post("/users/by-handle", json={"username": "someone"})
    assert res.status_code == 409 and "还没有小号" in res.json()["message"]
    add_lookup(client)
    res = client.post("/users/by-handle", json={"username": "nobody"})
    assert res.status_code == 404 and "@nobody" in res.json()["message"]
    assert client.post("/users/by-handle", json={"username": "@nobody"}).status_code == 400


def test_does_not_wait_when_every_alt_login_is_limited(client, lookup_api):
    add_lookup(client)

    async def on_call(pool, handle):
        raise NoAccountError("No account available for queue UserByScreenName")

    lookup_api.on_call = on_call
    res = client.post("/users/by-handle", json={"username": "someone"})
    assert res.status_code == 429 and "限流" in res.json()["message"]
