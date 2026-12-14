"""把要显示或写进错误信息的东西里的密码遮住。代理的密码和 cookie 一样只写不读。"""

import re

_USERINFO = re.compile(r"(://[^\s:@/]+):[^\s@/]*@")


def redact_proxy(proxy: str | None) -> str | None:
    """socks5://me:secret@host:1080 → socks5://me:***@host:1080。没有密码的原样返回。"""
    return _USERINFO.sub(r"\1:***@", proxy) if proxy else None


def redact_text(text: str) -> str:
    """错误信息里如果夹带了带密码的地址，同样遮住。"""
    return _USERINFO.sub(r"\1:***@", text)
