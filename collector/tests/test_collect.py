import asyncio
import json
import threading
import time
from datetime import UTC, datetime

from twscrape.accounts_pool import NoAccountError
from twscrape.queue_client import ApiError
from twscrape.utils import utc

from twscrape.logger import logger

from tidemarx_worker.jobs import Jobs
from tidemarx_worker.protocol import CollectJobRunning, CollectResult

from .conftest import COOKIES


def add_self(client, user_id="100", proxy=None):
    assert client.post("/logins", json={"pool": "self", "cookies": COOKIES, "userId": user_id, "proxy": proxy}).status_code == 200


def add_alt(client, username="spare", proxy=None):
    assert client.post("/logins", json={"pool": "alt", "cookies": COOKIES, "username": username, "proxy": proxy}).status_code == 200


def start(client, account_id="100", via="self"):
    res = client.post("/follows/collect", json={"accountId": account_id, "via": via})
    assert res.status_code == 202, res.text
    return res.json()["jobId"]


def wait(client, job_id, timeout=5.0):
    """轮询到任务结束，返回最后一次的响应体。"""
    deadline = time.monotonic() + timeout
    while True:
        body = client.get(f"/follows/collect/{job_id}").json()
        if body["status"] != "running" or time.monotonic() > deadline:
            return body
        time.sleep(0.01)


def collect(client, account_id="100", via="self"):
    return wait(client, start(client, account_id, via))


def gate():
    """让假的 twscrape 停在某一步，直到测试放行（测试和事件循环不在一个线程，用 threading.Event）。"""
    ev = threading.Event()

    async def hold():
        while not ev.is_set():
            await asyncio.sleep(0.005)

    return ev, hold


def test_returns_both_lists_in_order_with_the_profile_counts(client):
    add_self(client)
    before = datetime.now(UTC)
    body = collect(client)
    assert body["status"] == "done"
    result = body["result"]
    CollectResult.model_validate_json(json.dumps(result))  # 结果符合协议
    assert result["account"] == {"id": "100", "username": "me", "displayName": "Me", "followersCount": 3, "friendsCount": 1}
    assert result["followers"] == ["13", "12", "11"] and result["following"] == ["900"]
    assert datetime.fromisoformat(result["takenAt"]) >= before


def test_reports_progress_while_running(client, list_api):
    add_self(client)
    release, hold = gate()

    async def on_call(pool, what):
        if what == "following":
            await hold()

    list_api.on_call = on_call
    job_id = start(client)
    deadline = time.monotonic() + 5
    while (body := client.get(f"/follows/collect/{job_id}").json())["progress"]["phase"] != "following" and time.monotonic() < deadline:
        time.sleep(0.01)
    CollectJobRunning.model_validate_json(json.dumps(body))
    assert body["status"] == "running"
    assert body["progress"] | {"updatedAt": None} == {
        "phase": "following", "followers": 3, "following": 0, "reported": {"followers": 3, "following": 1}, "updatedAt": None,
    }
    release.set()
    assert wait(client, job_id)["status"] == "done"


def test_drops_repeated_ids_keeping_the_first_position(client, list_api):
    add_self(client)
    list_api.followers_ids = ["13", "12", "13", "11", "12"]
    assert collect(client)["result"]["followers"] == ["13", "12", "11"]


def test_uses_only_the_accounts_own_self_pool(client, list_api):
    add_self(client)
    seen = []

    async def on_call(pool, what):
        seen.append([a.username for a in await pool.get_all()])

    list_api.on_call = on_call
    collect(client)
    assert seen == [["100"], ["100"], ["100"]]


def test_refuses_at_once_when_the_account_has_no_own_login(client):
    res = client.post("/follows/collect", json={"accountId": "100", "via": "self"})
    assert res.status_code == 409
    # 小号池里的号不能拿来走 self 采集。
    add_alt(client)
    res = client.post("/follows/collect", json={"accountId": "900", "via": "self"})
    assert res.status_code == 409 and "自己的 cookie" in res.json()["message"]


def test_refuses_a_second_collection_of_the_same_account_while_one_runs(client, list_api, logins):
    add_self(client)
    release, hold = gate()

    async def on_call(pool, what):
        await hold()

    list_api.on_call = on_call
    job_id = start(client)
    res = client.post("/follows/collect", json={"accountId": "100", "via": "self"})
    assert res.status_code == 409 and "正在采集" in res.json()["message"]
    release.set()
    assert wait(client, job_id)["status"] == "done"
    assert not logins.busy
    list_api.on_call = None
    assert collect(client)["status"] == "done"  # 结束后可以再采


def test_explains_an_expired_cookie(client, list_api):
    add_self(client)

    async def on_call(pool, what):
        if what == "followers":
            await pool.mark_inactive("100", "(32) Could not authenticate you")
            raise NoAccountError("No account available for queue Followers")

    list_api.on_call = on_call
    body = collect(client)
    assert body["status"] == "failed" and "cookie 失效了" in body["message"] and "(32)" in body["message"]
    assert client.get("/logins").json()[0]["status"] == "invalid"


def test_gives_up_on_a_rate_limit_that_does_not_clear(client, list_api):
    add_self(client)

    async def on_call(pool, what):
        if what == "following":
            await pool.lock_until("100", "Following", utc.ts() + 3600)
            raise NoAccountError("No account available for queue Following")

    list_api.on_call = on_call
    body = collect(client)
    assert body["status"] == "failed" and "限流" in body["message"]
    # 采集结束后，这把锁就是限流。
    assert client.get("/logins").json()[0]["status"] == "rate_limited"


def test_does_not_show_its_own_lock_as_a_rate_limit_while_collecting(client, list_api, logins):
    add_self(client)
    during = {}

    async def on_call(pool, what):
        if what == "followers":
            # twscrape 取账号时先锁 15 分钟。
            await pool.lock_until("100", "Followers", utc.ts() + 900)
            [login] = await logins.list()
            during["status"] = login.status

    list_api.on_call = on_call
    assert collect(client)["status"] == "done"
    assert during == {"status": "active"}


def test_passes_x_errors_on_and_reports_missing_accounts(client, list_api):
    add_self(client)

    async def on_call(pool, what):
        raise ApiError("API error: 200 - Followers - (131) Internal error", ["(131) Internal error"])

    list_api.on_call = on_call
    body = collect(client)
    assert body["status"] == "failed" and "(131)" in body["message"]
    list_api.on_call = None
    list_api.profile = None
    body = collect(client)
    assert body["status"] == "failed" and "找不到" in body["message"]


def test_reports_unexpected_errors_instead_of_running_forever(client, list_api, logins):
    add_self(client)

    async def on_call(pool, what):
        raise RuntimeError("boom")

    list_api.on_call = on_call
    body = collect(client)
    assert body["status"] == "failed" and "boom" in body["message"]
    assert not logins.busy


def test_refreshes_the_logins_handle_from_the_profile(client, list_api):
    add_self(client)
    list_api.profile.username = "me_new"
    collect(client)
    assert client.get("/logins").json()[0]["username"] == "me_new"


def test_forgets_finished_jobs_after_a_while(client, jobs):
    add_self(client)
    job_id = start(client)
    assert wait(client, job_id)["status"] == "done"
    jobs._retention = jobs._retention * 0  # 立刻过期
    res = client.get(f"/follows/collect/{job_id}")
    assert res.status_code == 404 and "重启" in res.json()["message"]
    assert client.get("/follows/collect/" + "0" * 32).status_code == 404
    assert client.get("/follows/collect/not-a-job").status_code == 400


def test_names_an_unreachable_proxy_when_it_gives_up(client, list_api):
    add_self(client)

    async def on_call(pool, what):
        if what == "followers":
            logger.warning("ConnectError: Failed to connect to proxy; username=100; queue=Followers; backend=curl; proxy=True; cooling account for 60s")
            await pool.lock_until("100", "Followers", utc.ts() + 60)
            raise NoAccountError("No account available for queue Followers")

    list_api.on_call = on_call
    body = collect(client)
    assert body["status"] == "failed" and "连不上 X" in body["message"] and "Failed to connect to proxy" in body["message"]


def test_stops_a_collection_that_makes_no_progress(logins, collector, list_api, lookup_service, posts_service):
    """twscrape 连不上时会一直冷却、重试，看门狗把它停掉，并报出它最后的警告。"""
    from fastapi.testclient import TestClient

    from tidemarx_worker.app import create_app

    jobs = Jobs(collector, stall_s=0.1, check_s=0.02)

    async def on_call(pool, what):
        if what == "followers":
            logger.warning("ConnectError: Failed to connect to proxy; username=100; queue=Followers; backend=curl; proxy=True; cooling account for 60s")
            await asyncio.sleep(3600)

    list_api.on_call = on_call
    with TestClient(create_app(logins, jobs, lookup_service, posts_service)) as client:
        add_self(client)
        body = collect(client)
    assert body["status"] == "failed"
    assert "没有任何进展" in body["message"] and "Failed to connect to proxy" in body["message"]
    assert not logins.busy


def test_hands_over_everyones_profile_once(client, list_api):
    add_self(client)
    list_api.followers_ids = ["13", "900", "13"]
    list_api.following_ids = ["900"]
    profiles = collect(client)["result"]["profiles"]
    assert [p["id"] for p in profiles] == ["100", "13", "900"]
    assert profiles[1] == {"id": "13", "username": "u13", "displayName": "U13", "avatarUrl": "https://pbs.twimg.com/profile_images/13_normal.jpg", "protected": False, "description": "", "descriptionLinks": [], "verified": None, "bannerUrl": None, "location": "", "joinedAt": "2020-01-02T00:00:00Z", "followersCount": 0, "followingCount": 0, "postsCount": 0}


def test_profile_expands_bio_links_and_reads_the_badge():
    from types import SimpleNamespace

    from tidemarx_worker.collect import to_profile

    from .conftest import user

    link = SimpleNamespace(url="https://example.com/book", text="example.com/book", tcourl="https://t.co/abc")
    website = SimpleNamespace(url="https://example.com", text="example.com", tcourl="https://t.co/site")
    p = to_profile(user("13", rawDescription="新书 https://t.co/abc。@someone", descriptionLinks=[link, website, link], blue=True))
    assert p.description == "新书 https://t.co/abc。@someone"
    assert [l.model_dump() for l in p.description_links] == [{"shortUrl": "https://t.co/abc", "url": "https://example.com/book", "display": "example.com/book"}]
    assert p.verified == "blue"
    assert to_profile(user("13", blue=True, blueType="Business")).verified == "business"
    assert to_profile(user("13", blueType="Government")).verified == "government"
    assert to_profile(user("13")).verified is None


def test_profile_carries_what_the_person_page_shows():
    from datetime import UTC, datetime

    from tidemarx_worker.collect import to_profile

    from .conftest import user

    banner = "https://pbs.twimg.com/profile_banners/13/1700000000"
    p = to_profile(user("13", profileBannerUrl=banner, location="Tokyo", followersCount=5, friendsCount=6, statusesCount=7))
    assert (p.banner_url, p.location, p.followers_count, p.following_count, p.posts_count) == (banner, "Tokyo", 5, 6, 7)
    assert p.joined_at == datetime(2020, 1, 2, tzinfo=UTC)
    # 空的横幅地址当作没有；twscrape 用 1970 年表示不知道注册时间；负数不让采集失败。
    p = to_profile(user("13", profileBannerUrl="", location=None, created=datetime(1970, 1, 1, tzinfo=UTC), statusesCount=-1))
    assert (p.banner_url, p.location, p.joined_at, p.posts_count) == (None, "", None, 0)


# ---- 小号池 ----


def test_collects_a_public_account_through_the_alt_pool(client, list_api):
    add_alt(client)
    seen = []

    async def on_call(pool, what):
        seen.append([a.username for a in await pool.get_all()])

    list_api.on_call = on_call
    body = collect(client, via="alt")
    assert body["status"] == "done"
    assert body["result"]["account"]["id"] == "100" and body["result"]["followers"] == ["13", "12", "11"]
    assert seen == [["900"], ["900"], ["900"]]  # 只用小号池，被追踪的账号自己不发请求
    assert [l["username"] for l in client.get("/logins").json()] == ["spare"]  # 不拿对方的 handle 去改小号的登记


def test_skips_a_protected_account_on_the_alt_pool(client, list_api):
    add_alt(client)
    list_api.profile.protected = True
    calls = []

    async def on_call(pool, what):
        calls.append(what)

    list_api.on_call = on_call
    body = collect(client, via="alt")
    assert body == {"status": "failed", "message": "@me 是锁推账号，小号看不到它的列表。", "code": "protected"}
    assert calls == ["profile"]  # 不去翻一份看不到的列表


def test_collects_a_protected_account_with_its_own_login(client, list_api):
    add_self(client)
    list_api.profile.protected = True
    assert collect(client)["status"] == "done"


def test_other_failures_carry_no_code(client, list_api):
    add_alt(client)
    list_api.profile = None
    body = collect(client, via="alt")
    assert body["status"] == "failed" and body["code"] is None and "找不到" in body["message"]


def test_refuses_alt_collection_without_alt_logins(client):
    add_self(client)
    res = client.post("/follows/collect", json={"accountId": "100", "via": "alt"})
    assert res.status_code == 409 and "还没有小号" in res.json()["message"]


def test_runs_one_alt_collection_at_a_time(client, list_api, logins):
    add_alt(client)
    release, hold = gate()

    async def on_call(pool, what):
        await hold()

    list_api.on_call = on_call
    job_id = start(client, "100", "alt")
    res = client.post("/follows/collect", json={"accountId": "200", "via": "alt"})
    assert res.status_code == 409 and "小号池正在采集" in res.json()["message"]
    release.set()
    assert wait(client, job_id)["status"] == "done"
    assert not logins.busy
    list_api.on_call = None
    assert collect(client, "100", "alt")["status"] == "done"  # 结束后可以再采


def test_explains_when_every_alt_cookie_has_expired(client, list_api):
    add_alt(client)

    async def on_call(pool, what):
        if what == "followers":
            await pool.mark_inactive("900", "(32) Could not authenticate you")
            raise NoAccountError("No account available for queue Followers")

    list_api.on_call = on_call
    body = collect(client, via="alt")
    assert body["status"] == "failed" and "小号的 cookie 都失效了" in body["message"] and "(32)" in body["message"]


def test_reports_an_alt_rate_limit(client, list_api):
    add_alt(client)

    async def on_call(pool, what):
        if what == "following":
            await pool.lock_until("900", "Following", utc.ts() + 3600)
            raise NoAccountError("No account available for queue Following")

    list_api.on_call = on_call
    body = collect(client, via="alt")
    assert body["status"] == "failed" and body["message"].startswith("小号被 X 限流")


def test_keeps_alt_logins_marked_busy_until_both_lookup_and_collection_end(logins):
    logins.use(["900"])  # 采集
    logins.use(["900"])  # 查资料
    logins.release(["900"])
    assert logins.busy["900"] == 1
    logins.release(["900"])
    assert not logins.busy
