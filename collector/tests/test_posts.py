"""拉帖子。页面是按 X 的响应格式编的，交给真的 parse_tweets 解析。"""

import copy
import json

import pytest
from twscrape.accounts_pool import NoAccountError
from twscrape.queue_client import ApiError
from twscrape.utils import utc

from tidemarx_worker.posts import MAX_NESTING, best_variant, is_unavailable, read_page
from tidemarx_worker.protocol import PostDetailsResult, TimelineResult

from .conftest import COOKIES, user

ME = "100"
P = 1800000000000000000


def x_user(uid):
    return {"__typename": "User", "id": uid, "rest_id": uid, "is_blue_verified": False, "legacy": {
        "screen_name": f"u{uid}", "name": f"U{uid}", "description": "", "created_at": "Thu Jan 02 00:00:00 +0000 2020", "followers_count": 1, "friends_count": 2,
        "statuses_count": 3, "favourites_count": 0, "listed_count": 0, "media_count": 0, "location": "", "profile_image_url_https": "https://pbs.twimg.com/a_normal.jpg", "entities": {"description": {"urls": []}}}}


def x_tweet(n, author=ME, text="hi", **legacy):
    pid = str(P + n)
    extra = {k: legacy.pop(k) for k in ("quoted_status_result",) if k in legacy}
    return {"__typename": "Tweet", "rest_id": pid, "core": {"user_results": {"result": x_user(author)}}, "views": {}, **extra, "legacy": {
        "id_str": pid, "user_id_str": author, "created_at": "Fri Jan 02 03:04:05 +0000 2026", "full_text": text, "lang": "zh", "conversation_id_str": pid, "entities": {"hashtags": [], "symbols": [], "user_mentions": [], "urls": []},
        "reply_count": 0, "retweet_count": 0, "favorite_count": 0, "quote_count": 0, "bookmark_count": 0, **legacy}}


def repost(n, original, author=ME):
    t = x_tweet(n, author, text="RT")
    t["legacy"]["retweeted_status_result"] = {"result": original}
    return t


def quote(n, quoted, author=ME):
    return x_tweet(n, author, quoted_status_result={"result": quoted}, quoted_status_id_str=quoted["rest_id"], is_quote_status=True)


def content(t):
    return {"itemContent": {"itemType": "TimelineTweet", "__typename": "TimelineTweet", "tweet_results": {"result": t} if t else {}}}


def entry(t, pid=None):
    return {"entryId": f"tweet-{pid or t['rest_id']}", "content": {"entryType": "TimelineTimelineItem", **content(t)}}


def module(tweets, all_ids=None):
    e = {"entryId": f"profile-conversation-{P}", "content": {"entryType": "TimelineTimelineModule", "items": [
        {"entryId": f"profile-conversation-{P}-tweet-{t['rest_id']}", "item": content(t)} for t in tweets]}}
    if all_ids:
        e["content"]["metadata"] = {"conversationMetadata": {"allTweetIds": [str(P + n) for n in all_ids]}}
    return e


def page(*entries, cursor="next", pinned=None):
    ins = [{"type": "TimelineClearCache"}]
    if pinned:
        ins.append({"type": "TimelinePinEntry", "entry": entry(pinned)})
    bottom = [{"entryId": "cursor-bottom-1", "content": {"entryType": "TimelineTimelineCursor", "cursorType": "Bottom", "value": cursor}}] if cursor else []
    ins.append({"type": "TimelineAddEntries", "entries": [*entries, *bottom]})
    return {"data": {"user": {"result": {"__typename": "User", "timeline": {"timeline": {"instructions": ins}}}}}}


def ids(xs):
    return [int(x.id) - P for x in xs]


# ---- 读页面 ----


def test_text_is_unescaped_unless_it_was_never_escaped():
    from tidemarx_worker.posts import plain_text

    assert plain_text("a &amp;&amp; b &lt;3") == "a && b <3"
    assert plain_text("&amp;lt; stays readable") == "&lt; stays readable"
    assert plain_text("long form: a & b, literally &amp;") == "long form: a & b, literally &amp;"
    [saved] = read_page(page(entry(x_tweet(9, text="Q&amp;A"))), ME).posts
    assert saved.text == "Q&A"


def test_reads_own_posts_reposts_and_the_originals_they_carry():
    p = read_page(page(entry(x_tweet(9)), entry(repost(8, x_tweet(1, "200")), None), entry(quote(7, x_tweet(2, "300")))), ME)
    assert [(int(i.id) - P, i.kind, int(i.post_id) - P) for i in p.items] == [(9, "post", 9), (8, "repost", 1), (7, "post", 7)]
    assert {int(x.id) - P: (x.author_id, x.direct) for x in p.posts} == {9: (ME, True), 1: ("200", False), 7: (ME, True), 2: ("300", False)}
    assert next(x for x in p.posts if x.id == str(P + 7)).quoted_id == str(P + 2)
    assert sorted(u.id for u in p.profiles) == ["100", "200", "300"]
    assert p.missing == []


def test_leaves_out_other_peoples_replies_in_a_conversation():
    p = read_page(page(module([x_tweet(3, "200"), x_tweet(4, in_reply_to_status_id_str=str(P + 3), in_reply_to_user_id_str="200", in_reply_to_screen_name="u200")])), ME)
    assert ids(p.items) == ids(p.posts) == [4]
    assert (p.posts[0].reply_to_id, p.posts[0].reply_to_user_id) == (str(P + 3), "200")


def test_reports_posts_a_collapsed_conversation_only_names():
    p = read_page(page(module([x_tweet(3), x_tweet(6)], all_ids=[3, 4, 5, 6])), ME)
    assert ids(p.items) == [3, 6]
    assert [(int(m.id) - P, m.reason) for m in p.missing] == [(4, "collapsed"), (5, "collapsed")]


def test_lists_an_own_collapsed_post_whose_content_came_with_a_repost_or_quote():
    page_ = page(entry(repost(9, x_tweet(4))), entry(quote(8, x_tweet(5))), entry(repost(7, x_tweet(2, "200"))), module([x_tweet(3), x_tweet(6)], all_ids=[2, 3, 4, 5, 6]))
    p = read_page(page_, ME)
    assert sorted((int(i.id) - P, i.kind) for i in p.items) == [(3, "post"), (4, "post"), (5, "post"), (6, "post"), (7, "repost"), (8, "post"), (9, "repost")]
    assert p.missing == []


def test_keeps_an_own_post_that_is_also_reposted_on_the_same_page():
    # twscrape 的 parse_tweets 只把它附在转发里给出。
    own = x_tweet(3)
    p = read_page(page(entry(repost(8, own)), entry(copy.deepcopy(own))), ME)
    assert [(int(i.id) - P, i.kind) for i in p.items] == [(8, "repost"), (3, "post")]
    assert [x.direct for x in p.posts] == [True]
    assert p.missing == []


def test_reports_posts_it_cannot_parse_but_only_own_ones():
    broken = x_tweet(3)
    del broken["legacy"]["created_at"]
    other = x_tweet(4, "200")
    del other["legacy"]["created_at"]
    p = read_page(page(entry(x_tweet(9)), entry(broken), entry(other), entry(None, pid=P + 5)), ME)
    assert ids(p.items) == [9]
    assert [(int(m.id) - P, m.reason) for m in p.missing] == [(3, "parse"), (5, "parse")]


def test_reports_a_repost_whose_original_has_no_content():
    t = x_tweet(8, text="RT")
    t["legacy"]["retweeted_status_id_str"] = str(P + 1)
    p = read_page(page(entry(t)), ME)
    assert [(i.kind, int(i.post_id) - P) for i in p.items] == [("repost", 1)]
    assert [(int(m.id) - P, m.reason) for m in p.missing] == [(1, "repost")]


def test_marks_the_pinned_post_unless_it_is_also_a_regular_entry():
    p = read_page(page(entry(x_tweet(9)), pinned=x_tweet(20)), ME)
    assert {int(i.id) - P: i.pinned for i in p.items} == {9: False, 20: True}
    p = read_page(page(entry(x_tweet(20)), pinned=x_tweet(20)), ME)
    assert {int(i.id) - P: i.pinned for i in p.items} == {20: False}


def test_ignores_ads():
    ad = entry(x_tweet(5))
    ad["content"]["itemContent"]["promotedMetadata"] = {}
    assert read_page(page(ad), ME).items == []


def test_survives_posts_that_quote_each_other():
    a, b = x_tweet(1), x_tweet(2)
    a["quoted_status_result"], a["legacy"]["quoted_status_id_str"] = {"result": copy.deepcopy(b)}, b["rest_id"]
    b["quoted_status_result"], b["legacy"]["quoted_status_id_str"] = {"result": x_tweet(1)}, a["rest_id"]
    p = read_page(page(entry(a), entry(b), entry(x_tweet(9))), ME)
    assert 9 in ids(p.items)
    assert {*ids(p.items), *(int(m.id) - P for m in p.missing)} == {1, 2, 9}
    assert MAX_NESTING > 1


def test_media_belongs_to_the_post_that_has_it():
    quoted = x_tweet(2, "300")
    quoted["legacy"]["extended_entities"] = {"media": [{"id_str": "71", "type": "photo", "media_url_https": "https://pbs.twimg.com/media/q.jpg", "url": "https://t.co/q", "original_info": {"width": 4, "height": 3}}]}
    p = read_page(page(entry(quote(7, quoted))), ME)
    assert {int(x.id) - P: [m.url for m in x.media] for x in p.posts} == {7: [], 2: ["https://pbs.twimg.com/media/q.jpg"]}
    own = json.loads(next(x for x in p.posts if x.author_id == ME).payload)
    assert own["quotedTweet"] is None and own["quotedTweetIdStr"] == str(P + 2)


def test_picks_the_best_video_that_has_an_address():
    class V:
        def __init__(self, bitrate, url, kind="video/mp4"):
            self.bitrate, self.url, self.contentType = bitrate, url, kind

    assert best_variant([V(100, "low"), V(900, ""), V(500, "high"), V(None, "odd"), V(999, "hls", "application/x-mpegURL")]) == "high"
    assert best_variant([V(0, "zero")]) == "zero"
    assert best_variant([V(900, None)]) is None


# ---- 什么算看不到 ----


def detail(*entries, terminated=False, errors=None):
    ins = [{"type": "TimelineAddEntries", "entries": list(entries)}]
    if terminated:
        ins += [{"type": "TimelineTerminateTimeline", "direction": d} for d in ("Top", "Bottom")]
    out = {"data": {"threaded_conversation_with_injections_v2": {"instructions": ins}}}
    return out | ({"errors": errors} if errors else {})


def tombstone(n):
    e = entry(None, pid=P + n)
    e["content"]["itemContent"]["tweet_results"] = {"result": {"__typename": "TweetTombstone"}}
    return e


@pytest.mark.parametrize(("payload", "gone"), [
    ({"errors": [{"code": 144, "message": "_Missing: No status found with that ID."}], "data": {}}, True),
    (detail(tombstone(1)), True),
    (detail(tombstone(2), entry(None, pid=P + 1)), False),  # 看不到的是别的回复
    (detail(entry(None, pid=P + 1), terminated=True), True),
    (detail(entry(None, pid=P + 1)), False),  # 会话没有完整结束
    (detail(entry(x_tweet(1)), errors=[{"code": 144, "message": ""}]), False),  # 内容在，错误说的是别的
    (detail(entry(None, pid=P + 1), terminated=True, errors=[{"code": 131, "message": "Internal error"}]), False),
    ({}, False),
])
def test_only_counts_clear_evidence_as_unavailable(payload, gone):
    assert is_unavailable(payload, str(P + 1)) is gone


# ---- 接口 ----


def add_alt(client):
    assert client.post("/logins", json={"pool": "alt", "cookies": COOKIES, "username": "spare", "proxy": None}).status_code == 200


def timeline(client, cursor=None, via="alt"):
    return client.post("/posts/timeline", json={"accountId": ME, "via": via, "cursor": cursor})


def details(client, *ns):
    res = client.post("/posts/details", json={"accountId": ME, "via": "alt", "ids": [str(P + n) for n in ns]})
    assert res.status_code == 200, res.text
    PostDetailsResult.model_validate_json(res.text)
    return res.json()


def test_pulls_one_page_at_a_time(client, posts_api, logins):
    add_alt(client)
    posts_api.pages = {None: page(entry(x_tweet(9)), cursor="c1"), "c1": page(entry(x_tweet(8)), cursor=None)}
    res = timeline(client)
    first = TimelineResult.model_validate_json(res.text)
    assert (ids(first.page.items), first.cursor, first.retry_at) == ([9], "c1", None)
    second = TimelineResult.model_validate_json(timeline(client, "c1").text)
    assert (ids(second.page.items), second.cursor) == ([8], None)
    assert posts_api.calls == [("profile", ME), ("timeline", None), ("timeline", "c1")]
    assert posts_api.closed == 2 and not logins.busy  # 生成器都关掉了，小号没有一直锁着


def test_ends_when_there_is_nothing_more(client, posts_api):
    add_alt(client)
    assert timeline(client, "gone").json() == {"page": None, "cursor": None, "retryAt": None}


def test_refuses_to_treat_a_repeated_page_as_the_end(client, posts_api):
    add_alt(client)
    posts_api.pages = {"c1": page(entry(x_tweet(9)), cursor="c1")}
    assert timeline(client, "c1").status_code == 502


def test_says_so_when_the_account_is_protected(client, posts_api):
    add_alt(client)
    posts_api.profile = user(ME, protected=True)
    res = timeline(client)
    assert (res.status_code, res.json()["code"]) == (409, "protected")
    assert posts_api.calls == [("profile", ME)]


def test_reports_when_to_retry_while_every_login_is_limited(client, posts_api):
    add_alt(client)
    until = utc.ts() + 600

    async def limited(pool, what, key):
        if what != "profile":
            await pool.lock_until("900", "UserTweetsAndReplies" if what == "timeline" else "TweetDetail", until)
            raise NoAccountError("no account")

    posts_api.on_call = limited
    body = timeline(client, "c1").json()
    assert body["page"] is None and body["cursor"] is None
    assert abs(__import__("datetime").datetime.fromisoformat(body["retryAt"]).timestamp() - until) < 2
    out = details(client, 1, 2)
    assert out["deferred"] == [str(P + 1), str(P + 2)] and out["retryAt"] is not None


def test_reports_dead_cookies_and_x_errors(client, posts_api):
    add_alt(client)

    async def dead(pool, what, key):
        await pool.mark_inactive("900", "gone")
        raise NoAccountError("no account")

    posts_api.on_call = dead
    res = timeline(client, "c1")
    assert res.status_code == 409 and "失效" in res.json()["message"]

    async def broken(pool, what, key):
        raise ApiError("API error: 200 - (131) Internal error", ["(131) Internal error"])

    posts_api.on_call = broken
    res = timeline(client, "c1")
    assert res.status_code == 502 and "(131)" in res.json()["message"]


def test_needs_a_login(client, posts_api):
    assert timeline(client).status_code == 409
    assert timeline(client, via="self").status_code == 409
    assert posts_api.calls == []


def test_looks_posts_up_and_keeps_each_failure_to_itself(client, posts_api):
    add_alt(client)
    posts_api.details = {str(P + 1): detail(entry(quote(1, x_tweet(50, "300")))), str(P + 2): detail(tombstone(2)), str(P + 3): {}, str(P + 5): detail(entry(x_tweet(5, "200")))}

    async def on_call(pool, what, key):
        if key == str(P + 4):
            raise ApiError("API error", ["(131)"])

    posts_api.on_call = on_call
    out = details(client, 1, 2, 3, 4, 5)
    assert {int(p["id"]) - P: p["direct"] for p in out["posts"]} == {1: True, 50: False, 5: True}
    assert out["unavailable"] == [str(P + 2)]
    assert [int(f["id"]) - P for f in out["failed"]] == [3, 4]
    assert out["deferred"] == []
