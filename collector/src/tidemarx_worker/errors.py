"""给 Node 的错误：HTTP 状态码 + 给用户看的中文（协议见 protocol.ErrorBody）。
code 只在采集任务的失败里传给 Node（protocol.CollectJobFailed），让 Node 区分要特别处理的情况。"""

from typing import Literal


class WorkerError(Exception):
    def __init__(self, status: int, message: str, code: Literal["protected"] | None = None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.code = code
