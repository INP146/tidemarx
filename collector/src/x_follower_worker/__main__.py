"""入口：python -m x_follower_worker。

- 路径都由家目录推出：X_FOLLOWER_HOME，没设时是 ~/.x-follower（开发环境由 scripts/dev-env.sh 设成 .dev/home）。
  布局照 src/server/paths.ts，暂时两边各写一份；等 Node 带起 worker、用命令行参数把路径传进来，这里就不再自己算（见 docs/TODO.md）。
- 只监听一个 Unix socket（<家目录>/run/worker.sock），不监听任何 TCP 端口。
- 谁能连上 socket 由它所在的目录决定：uvicorn 会把 socket 文件本身设成 0666，所以目录必须只有本用户能进，
  启动前检查（prepare_socket），不满足就拒绝启动。设计见 docs/install.md“统一的命令”。
- 数据目录 <家目录>/data/worker：twscrape 的账号池（含 cookie）和 worker.db 都在这里。
- 调试：curl --unix-socket "$X_FOLLOWER_HOME/run/worker.sock" http://worker/health
"""

import os
import socket
import stat
import sys
from collections.abc import Mapping
from pathlib import Path

import uvicorn

from .app import create_app
from .collect import Collector
from .jobs import Jobs
from .lookup import Lookup
from .logins import Logins
from .users import TwscrapeUserLookup

# sockaddr_un.sun_path 的长度（含结尾的 \0）：macOS 104，Linux 108。
MAX_SOCKET_PATH = (104 if sys.platform == "darwin" else 108) - 1


class StartupError(Exception):
    """启动前的检查没通过，message 给人看。"""


def prepare_socket(path: Path) -> None:
    """检查并准备 socket 的位置：目录只有本用户能进；没有别的 worker 在用这个 socket；清掉上次留下的。"""
    if len(os.fsencode(path)) > MAX_SOCKET_PATH:
        raise StartupError(f"socket 路径太长（{len(os.fsencode(path))} 字节，最多 {MAX_SOCKET_PATH}）：{path}。换一个短一点的目录。")
    parent = path.parent
    # 只新建最后一级目录并设成 700；已经存在的目录不改权限（可能是用户指定的公共目录，改了会出事），只检查。
    parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    st = parent.stat()
    if st.st_uid != os.getuid():
        raise StartupError(f"socket 所在的目录 {parent} 不属于当前用户。")
    if st.st_mode & 0o077:
        raise StartupError(
            f"socket 所在的目录 {parent} 其他用户也能访问（权限 {stat.filemode(st.st_mode)}），本机别的用户就能调用采集服务。"
            f"给它单独一个目录，或者执行 chmod 700 {parent}。"
        )
    if os.path.lexists(path):
        if not stat.S_ISSOCK(os.lstat(path).st_mode):
            raise StartupError(f"{path} 已经存在，而且不是 socket，不覆盖它。")
        probe = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            probe.connect(str(path))
        except (ConnectionRefusedError, FileNotFoundError):
            path.unlink(missing_ok=True)  # 上次退出时没清掉的，没人在听
        else:
            raise StartupError(f"已经有一个采集服务在 {path} 上运行。")
        finally:
            probe.close()


def resolve_home(env: Mapping[str, str] = os.environ) -> Path:
    """和 src/server/paths.ts 的 resolveHome 一样：相对路径按当前目录算，没设或为空时是 ~/.x-follower。"""
    return Path(env.get("X_FOLLOWER_HOME") or Path.home() / ".x-follower").absolute()


def main() -> None:
    home = resolve_home()
    socket_path = home / "run" / "worker.sock"
    data_dir = home / "data" / "worker"
    # worker 写下的文件（账号池里有 cookie）只给本用户读写。
    os.umask(0o077)
    try:
        prepare_socket(socket_path)
    except StartupError as e:
        print(f"采集服务没有启动：{e}", file=sys.stderr)
        sys.exit(1)
    logins = Logins(data_dir, TwscrapeUserLookup(data_dir))
    uvicorn.run(create_app(logins, Jobs(Collector(logins)), Lookup(logins)), uds=str(socket_path))


if __name__ == "__main__":
    main()
