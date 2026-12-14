"""入口：python -m x_follower_worker。

- 只监听 127.0.0.1，端口由 X_FOLLOWER_WORKER_PORT 指定（默认 8788，和 Node 的默认值一致）。
- 数据目录由 X_FOLLOWER_WORKER_DATA 指定（默认仓库里的 data/worker，已被 git 忽略）：
  twscrape 的账号池（含 cookie）和 worker.db 都在这里。
"""

import os
from pathlib import Path

import uvicorn

from .app import create_app
from .collect import Collector
from .jobs import Jobs
from .lookup import Lookup
from .logins import Logins
from .users import TwscrapeUserLookup

REPO_ROOT = Path(__file__).resolve().parents[3]


def main() -> None:
    port = int(os.environ.get("X_FOLLOWER_WORKER_PORT", "8788"))
    data_dir = Path(os.environ.get("X_FOLLOWER_WORKER_DATA", REPO_ROOT / "data" / "worker"))
    logins = Logins(data_dir, TwscrapeUserLookup(data_dir))
    uvicorn.run(create_app(logins, Jobs(Collector(logins)), Lookup(logins)), host="127.0.0.1", port=port)


if __name__ == "__main__":
    main()
