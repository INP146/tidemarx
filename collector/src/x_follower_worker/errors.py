"""给 Node 的错误：HTTP 状态码 + 给用户看的中文（协议见 protocol.ErrorBody）。"""


class WorkerError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message
