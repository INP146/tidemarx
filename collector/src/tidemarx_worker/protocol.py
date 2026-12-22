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

# X 用户 ID 超过 2^53，全程按字符串处理（同 src/shared/userId.ts）。
UserId = Annotated[str, StringConstraints(pattern=r"^[1-9][0-9]{0,19}$")]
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
    """4xx/5xx 的响应体。message 是给用户看的中文。"""

    message: NonEmpty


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
