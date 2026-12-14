"""从 twscrape 的日志里记下每个账号最后一条警告，用来把失败原因说清楚。

twscrape 遇到连不上（代理或网络不通）时不抛错：同一个账号重试两次后“冷却 60 秒”再接着试，
从外面看和被限流一样（账号被锁着）。它的警告日志里写明了原因和账号（`...; username=<主键>; ...`），
所以挂一个 loguru 接收器按账号记下最后一条。只用来写错误信息：取不到就退回笼统的说法，
升级 twscrape 时看一眼日志格式（queue_client.py 的 _format_ctx_error）有没有变。
"""

import re

from loguru import logger

from .redact import redact_text

_USERNAME = re.compile(r"username=([^;\s]+)")
_NETWORK = "cooling account"


class TwscrapeLog:
    def __init__(self) -> None:
        self._last: dict[str, str] = {}
        logger.add(self._sink, level="WARNING", format="{message}")

    def _sink(self, message) -> None:
        text = message.record["message"]
        if m := _USERNAME.search(text):
            self._last[m.group(1)] = text

    def last(self, key: str) -> str | None:
        return self._last.get(key)

    def clear(self, key: str) -> None:
        self._last.pop(key, None)

    def network_error(self, key: str) -> str | None:
        """这个账号最后一次是不是因为连不上被冷却的；是的话返回 twscrape 报的错误（已遮住密码）。"""
        text = self._last.get(key)
        if not text or _NETWORK not in text:
            return None
        return redact_text(text.split("; username=")[0])


TWLOG = TwscrapeLog()
