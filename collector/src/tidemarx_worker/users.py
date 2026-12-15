"""用一份 cookie 查一个 X 用户：添加采集账号、更新 cookie 时用来确认 cookie 能用，并查出 ID、handle、名字。

请求都经过 twscrape，不自己拼（见 AGENTS.md“设计原则”）。每次查询建一个只有这份 cookie 的临时池，
保证请求一定是用这份 cookie 发的，失败了也不会弄脏正式的池。
"""

import base64
import json
import tempfile
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from twscrape import API, AccountsPool
from twscrape.accounts_pool import NoAccountError
from twscrape.queue_client import AbortReqError

from .errors import WorkerError
from .protocol import Cookies
from .redact import redact_proxy
from .twlog import TWLOG


@dataclass(frozen=True)
class XUser:
    id: str
    username: str
    display_name: str


class UserLookup(Protocol):
    """查不到返回 None；cookie 不能用、被限流、连不上、X 出错时抛 WorkerError。测试里换成假的。
    proxy 不为空时请求走这个代理（添加、更新时的这一次查询也是，不会先从本机 IP 发出去）。"""

    async def by_handle(self, cookies: Cookies, handle: str, proxy: str | None) -> XUser | None: ...

    async def by_id(self, cookies: Cookies, user_id: str, proxy: str | None) -> XUser | None: ...


def twscrape_cookies(cookies: Cookies) -> str:
    """交给 twscrape 的 cookie 字符串。它的 parse_cookies 会先试着按 base64 解码，
    普通的 `a=b; c=d` 有可能被解成乱码，所以直接给 base64(JSON)，解析结果是确定的。"""
    return base64.b64encode(json.dumps({"auth_token": cookies.auth_token, "ct0": cookies.ct0}).encode()).decode()


async def set_account_proxy(pool: AccountsPool, key: str, proxy: str | None) -> None:
    """给池里的一个账号设代理。twscrape 的 add_account_cookies 不收代理，所以读出来改了再存回去。"""
    acc = await pool.get_account(key)
    if acc is None:
        raise WorkerError(500, "采集服务内部出错：刚写入的账号不见了。")
    acc.proxy = proxy
    await pool.save(acc)


class TwscrapeUserLookup:
    def __init__(self, scratch_dir: Path):
        self._scratch_dir = scratch_dir

    async def by_handle(self, cookies: Cookies, handle: str, proxy: str | None) -> XUser | None:
        return await self._lookup(cookies, proxy, lambda api: api.user_by_login(handle))

    async def by_id(self, cookies: Cookies, user_id: str, proxy: str | None) -> XUser | None:
        return await self._lookup(cookies, proxy, lambda api: api.user_by_id(int(user_id)))

    async def _lookup(self, cookies: Cookies, proxy: str | None, call) -> XUser | None:
        with tempfile.TemporaryDirectory(dir=self._scratch_dir) as tmp:
            # raise_when_no_account + wait_timeout=0：cookie 失效时 twscrape 把账号标成 inactive，
            # 默认会返回 None（和“查无此人”分不清），这样改成抛 NoAccountError，再看账号状态说清原因。
            pool = AccountsPool(str(Path(tmp) / "accounts.db"), raise_when_no_account=True, wait_timeout=0)
            # 每次一个新名字：twscrape 按名字缓存 x-client-transaction-id 的生成器，不能和别的 cookie 共用。
            key = f"pending-{uuid.uuid4().hex}"
            await pool.add_account_cookies(key, twscrape_cookies(cookies))
            await set_account_proxy(pool, key, proxy)
            api = API(pool)
            try:
                user = await call(api)
            except NoAccountError:
                acc = await pool.get_account(key)
                if acc is not None and not acc.active:
                    reason = f"（X 说：{acc.error_msg}）" if acc.error_msg else ""
                    raise WorkerError(400, f"这份 cookie 登录不上，可能已经失效或者账号被限制{reason}。") from None
                if error := TWLOG.network_error(key):
                    via = f"代理 {redact_proxy(proxy)}" if proxy else "本机网络"
                    raise WorkerError(502, f"连不上 X（经由{via}）：{error}") from None
                raise WorkerError(429, "这份 cookie 暂时被 X 限流了，过一会儿再试。") from None
            except AbortReqError as e:
                raise WorkerError(502, f"X 返回了错误：{e}") from None
            finally:
                TWLOG.clear(key)
        if user is None:
            return None
        return XUser(id=user.id_str, username=user.username, display_name=user.displayname)
