"""入口：python -m x_follower_worker。只监听 127.0.0.1，端口由 X_FOLLOWER_WORKER_PORT 指定（默认 8788，和 Node 的默认值一致）。"""

import os

import uvicorn

from .app import create_app


def main() -> None:
    port = int(os.environ.get("X_FOLLOWER_WORKER_PORT", "8788"))
    uvicorn.run(create_app(), host="127.0.0.1", port=port)


if __name__ == "__main__":
    main()
