"""和 Node 之间的协议。以 src/server/worker/worker.ts 的 zod schema 为准，这里照着写；
两边用同一份 JSON 样例（collector/contract/）做契约测试（tests/test_contract.py 和 src/server/worker/workerContract.test.ts）。

- 字段在 JSON 里是 camelCase，这里写 snake_case。
- strict：不做类型转换（"3" 不算整数，时间戳不算时间），和 zod 一致。
- 不允许多余字段：请求由 Node 按协议组装，多出来的字段说明两边对不上；响应由这边构造，本来也不会多。
- 正则用 pydantic 默认的 Rust 引擎，`$` 只匹配字符串末尾（Python re 的 `$` 会放过末尾的换行），和 JS 一致。
"""

from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, NonNegativeInt, StringConstraints
from pydantic.alias_generators import to_camel

# 帖子 ID 和用户 ID 一样是 Snowflake，超过 2^53，全程按字符串处理。
# X 用户 ID 超过 2^53，全程按字符串处理（同 src/shared/userId.ts）。
UserId = Annotated[str, StringConstraints(pattern=r"^[1-9][0-9]{0,19}$")]
PostId = UserId
# handle 不带 @（同 src/shared/collector.ts 的 handleSchema）。
Handle = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_]{1,15}$")]
NonEmpty = Annotated[str, StringConstraints(min_length=1)]
# 代理（同 src/shared/collector.ts 的 PROXY_PATTERN）：http、https 或 socks5，可带用户名和密码，必须写端口。
ProxyUrl = Annotated[
    str,
    StringConstraints(pattern=r"^(http|https|socks5|socks5h)://(?:[^\s:@/]+(?::[^\s@/]*)?@)?(?:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*|\[[0-9A-Fa-f:.]+\]):[0-9]{1,5}$"),
]


class Model(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, validate_by_name=True, validate_by_alias=True, serialize_by_alias=True, strict=True, extra="forbid")


# ---- 响应（worker → Node）----


class Health(Model):
    twscrape_version: str


class ErrorBody(Model):
    """4xx/5xx 的响应体。message 是给用户看的中文；code 只有 Node 要特别处理的才有（protected：对方锁推，小号看不到）。"""

    message: NonEmpty
    code: Literal["protected"] | None


class Login(Model):
    """登录在 worker 里的一个采集账号。self 池里的账号只采集它自己。"""

    user_id: UserId
    username: NonEmpty
    display_name: str
    pool: Literal["alt", "self"]
    # 密码已换成 ***（logins.redact_proxy），完整的只存在 twscrape 的池里。
    proxy: str | None
    status: Literal["active", "rate_limited", "invalid"]
    limited_until: AwareDatetime | None
    last_used_at: AwareDatetime | None
    added_at: AwareDatetime


class BioLink(Model):
    """简介里的一个链接：X 把简介里的网址换成 t.co 短链，同一个响应的 entities 里给出原地址和显示文字。"""

    short_url: NonEmpty
    url: NonEmpty
    display: NonEmpty


class Profile(Model):
    """一个用户的资料（名字、头像、简介等）。列表接口顺带返回，查资料时逐个查。avatar_url 是 pbs.twimg.com 的地址，浏览器直接加载。

    - description：简介原文，里面的链接是 t.co 短链；description_links 是这些短链对应的原地址和显示文字（collect.to_profile）。
      链接的边界以 X 给的为准，前端不自己从文字里猜网址（中文标点紧跟在网址后面时猜不准）。
    - verified：认证标记，blue 蓝标、business 金标（机构）、government 灰标（政府），没有为 None。
    - banner_url：X 给的横幅地址，没带尺寸（显示时加 /1500x500）。joined_at：注册时间，X 没给时为 None。
    - 三个数字是 X 资料里显示的，不是我们存了多少。
    """

    id: UserId
    username: NonEmpty
    display_name: str
    avatar_url: str | None
    protected: bool
    description: str
    description_links: list[BioLink]
    verified: Literal["blue", "business", "government"] | None
    banner_url: str | None
    location: str
    joined_at: AwareDatetime | None
    followers_count: NonNegativeInt
    following_count: NonNegativeInt
    posts_count: NonNegativeInt


class CollectedAccount(Model):
    id: UserId
    username: NonEmpty
    display_name: str
    followers_count: NonNegativeInt
    friends_count: NonNegativeInt


class CollectResult(Model):
    """拉一次列表的结果。列表越靠前越晚关注，翻页时重复的 ID 已经去掉。"""

    taken_at: AwareDatetime
    account: CollectedAccount
    followers: list[UserId]
    following: list[UserId]
    # 两个列表里每个人（以及账号自己）的资料，每人一份。资料直接覆盖存，不参与比对。
    profiles: list[Profile]


class ReportedCounts(Model):
    """资料里显示的人数，拉完资料后才知道。"""

    followers: NonNegativeInt
    following: NonNegativeInt


class CollectProgress(Model):
    """采集进行到哪了。updated_at 是最近一次有进展的时间：很久不动，多半是在等限流。"""

    phase: Literal["profile", "followers", "following"]
    followers: NonNegativeInt
    following: NonNegativeInt
    reported: ReportedCounts | None
    updated_at: AwareDatetime


class CollectJobStarted(Model):
    """POST /follows/collect 的响应：采集在后台进行，用 job_id 查进度和结果。"""

    job_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{32}$")]


class CollectJobRunning(Model):
    status: Literal["running"]
    started_at: AwareDatetime
    progress: CollectProgress


class CollectJobDone(Model):
    status: Literal["done"]
    result: CollectResult


class CollectJobFailed(Model):
    status: Literal["failed"]
    message: NonEmpty
    # protected：对方锁推，小号看不到它的列表（Node 把这次记为跳过）；其余失败为 None。
    code: Literal["protected"] | None


# GET /follows/collect/{job_id}：按 status 区分。
CollectJob = Annotated[CollectJobRunning | CollectJobDone | CollectJobFailed, Field(discriminator="status")]


class PostMedia(Model):
    """帖子自己的一个图片、视频或 GIF。url 是要下载的那个版本的地址：视频取码率最高的，图片是原地址（下载时加 name=orig）。"""

    x_media_id: str | None
    kind: Literal["photo", "video", "gif"]
    url: NonEmpty
    alt_text: str | None
    width: NonNegativeInt | None
    height: NonNegativeInt | None


class Post(Model):
    """一条有自己内容的帖子（转发不算，它是 TimelineItem）。

    - 是不是回复、引用看 reply_to_* 和 quoted_id：一条帖子可以既是回复又带引用。
    - links：正文里 t.co 短链对应的原地址，同简介。
    - direct：直接作为条目拿到的；False 是嵌在别人的转发、引用里带出来的，可能缺字段，不覆盖直接拿到的。
    - payload：twscrape 解析后的完整数据，JSON 字符串（里面的 ID 是数字，超过 2^53，Node 直接解析会丢精度，所以原样存）。
      嵌套的被转发、被引用的帖子已经去掉，它们自己是一条 Post。
    """

    id: PostId
    author_id: UserId
    reply_to_id: PostId | None
    reply_to_user_id: UserId | None
    quoted_id: PostId | None
    text: str
    links: list[BioLink]
    posted_at: AwareDatetime
    media: list[PostMedia]
    direct: bool
    payload: NonEmpty


class TimelineItem(Model):
    """被追踪账号时间线上的一条。转发也是一条：id 是转发自己的 ID，post_id 是原帖。
    pinned：只因为置顶才出现在这一页（X 每页都带着置顶），判断增量停在哪时不能看它。"""

    id: PostId
    kind: Literal["post", "repost"]
    post_id: PostId
    at: AwareDatetime
    pinned: bool


class MissingPost(Model):
    """这一页提到、但没有拿到内容的帖子。collapsed：折叠的会话只给了 ID；parse：条目在但解析不出来；repost：转发的原帖没有内容。"""

    id: PostId
    reason: Literal["collapsed", "parse", "repost"]


class TimelinePage(Model):
    items: list[TimelineItem]
    # 时间线上自己的帖子，和它们转发、引用的原帖。
    posts: list[Post]
    # 这些帖子的作者。
    profiles: list[Profile]
    missing: list[MissingPost]


class TimelineResult(Model):
    """POST /posts/timeline 的响应。

    - page：拉到的一页；没有新的内容了，或者小号都被限流时为 None。
    - cursor：下一页从哪开始；None 是翻到头了，或者没拉成（看 retry_at）。
    - retry_at：没拉成，小号都在限流中，最早什么时候能再试。
    """

    page: TimelinePage | None
    cursor: NonEmpty | None
    retry_at: AwareDatetime | None


class FailedPost(Model):
    id: PostId
    message: NonEmpty


class PostDetailsResult(Model):
    """POST /posts/details 的响应。

    - posts：查到的，和它们引用的帖子（direct 为 False 的是引用的）。
    - unavailable：X 明确说看不到（删了、作者锁推等）；别的查不到都算 failed，不当作删了。
    - deferred：小号都被限流，这次没查，最早 retry_at 再试。
    """

    posts: list[Post]
    profiles: list[Profile]
    unavailable: list[PostId]
    failed: list[FailedPost]
    deferred: list[PostId]
    retry_at: AwareDatetime | None


# ---- 请求（Node → worker）----


class Cookies(Model):
    """twscrape 用 cookie 登录只需要这两项（同 src/shared/collector.ts 的 xCookiesSchema）。"""

    auth_token: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{40}$")]
    ct0: Annotated[str, StringConstraints(pattern=r"^[0-9a-fA-F]{32,}$")]


class AddAltLogin(Model):
    """小号池：cookie 属于谁由用户填的 handle 说明，worker 用 user_by_login 查出 ID。"""

    pool: Literal["alt"]
    cookies: Cookies
    username: Handle
    proxy: ProxyUrl | None


class AddSelfLogin(Model):
    """self 池：就是被追踪的这个账号，worker 用 user_by_id 查出现在的 handle。"""

    pool: Literal["self"]
    cookies: Cookies
    user_id: UserId
    proxy: ProxyUrl | None


# POST /logins：按 pool 区分。FastAPI 可以直接拿它当请求体，测试里用 TypeAdapter 校验。
AddLoginRequest = Annotated[AddAltLogin | AddSelfLogin, Field(discriminator="pool")]


class ReplaceCookiesRequest(Model):
    cookies: Cookies


class SetProxyRequest(Model):
    """换代理或清掉（None）。"""

    proxy: ProxyUrl | None


class LookupRequest(Model):
    """POST /users/lookup：逐个查这些人的资料（twscrape 没有批量接口），用小号池。"""

    ids: Annotated[list[UserId], Field(min_length=1, max_length=10)]


class LookupResult(Model):
    """查到的（users）、X 上没有的（missing：注销、被封、不存在）、这次没查成的（deferred，原因在 deferred_reason）。
    三组合起来正好是请求里的 ids。"""

    users: list[Profile]
    missing: list[UserId]
    deferred: list[UserId]
    deferred_reason: str | None


class CollectRequest(Model):
    """POST /follows/collect：拉 account_id 的列表。via 是用哪个池发请求：alt 小号池（只能拉公开账号），self 这个账号自己的登录。"""

    account_id: UserId
    via: Literal["alt", "self"]


class UserByHandleRequest(Model):
    """POST /users/by-handle：用小号池按 handle 查一个人（添加被追踪的账号前给用户确认）。"""

    username: Handle


class UserByHandleResult(Model):
    profile: Profile
    followers_count: NonNegativeInt
    friends_count: NonNegativeInt


class TimelineRequest(Model):
    """POST /posts/timeline：拉 account_id 时间线的一页（帖子、回复、转发）。cursor 是上一页给的，None 从最新的开始。"""

    account_id: UserId
    via: Literal["alt", "self"]
    cursor: NonEmpty | None


class PostDetailsRequest(Model):
    """POST /posts/details：逐个查这些帖子。via 为 self 时用 account_id 自己的登录。"""

    account_id: UserId
    via: Literal["alt", "self"]
    ids: Annotated[list[PostId], Field(min_length=1, max_length=10)]
