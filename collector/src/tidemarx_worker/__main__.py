"""入口：python -m tidemarx_worker --socket <路径> --data <目录>。

- 由 Node 启动和监视（src/server/worker/workerProcess.ts），不单独运行。命令行参数是两者之间的内部约定：
  路径由 Node 按家目录算好传进来（src/server/paths.ts），这里不自己推布局。
- 只监听一个 Unix socket（--socket），不监听任何 TCP 端口。
- 谁能连上 socket 由它所在的目录决定：uvicorn 会把 socket 文件本身设成 0666，所以目录必须只有本用户能进，
  启动前检查（prepare_socket），不满足就拒绝启动。设计见 docs/install.md“统一的命令”。
- 数据目录（--data）：twscrape 的账号池（含 cookie）和 worker.db 都在这里。
- 标准输入是和 Node 之间的管道：读到结尾（Node 退出了，包括被 kill -9）就自己退出，不留下没人管的 worker。
- 调试：curl --unix-socket "$TIDEMARX_HOME/run/worker.sock" http://worker/health
"""

import argparse
import os
import signal
import socket
import stat
import sys
import threading
from pathlib import Path

import uvicorn

from .app import create_app
from .collect import Collector
from .jobs import Jobs
from .lookup import Lookup
from .posts import Posts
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


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="tidemarx_worker", description="tidemarx 的采集服务，由 Node 启动。")
    parser.add_argument("--socket", required=True, type=Path, help="监听的 Unix socket")
    parser.add_argument("--data", required=True, type=Path, help="数据目录（账号池、worker.db）")
    args = parser.parse_args(argv)
    args.socket = args.socket.absolute()
    args.data = args.data.absolute()
    return args


def exit_when_stdin_closes() -> None:
    """后台线程读标准输入，读到结尾就给自己发 SIGTERM，走 uvicorn 正常的退出流程（停止接受请求、删掉 socket 文件）。"""

    def watch() -> None:
        while sys.stdin.buffer.read(4096):
            pass
        os.kill(os.getpid(), signal.SIGTERM)

    threading.Thread(target=watch, name="stdin-watch", daemon=True).start()


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    # worker 写下的文件（账号池里有 cookie）只给本用户读写。
    os.umask(0o077)
    try:
        prepare_socket(args.socket)
    except StartupError as e:
        print(f"采集服务没有启动：{e}", file=sys.stderr)
        sys.exit(1)
    exit_when_stdin_closes()
    logins = Logins(args.data, TwscrapeUserLookup(args.data))
    # 退出时进行中的请求最多等 3 秒：Node 等 worker 退出有上限（workerProcess.ts），开发时 tsx watch 重启也在等。
    uvicorn.run(
        create_app(logins, Jobs(Collector(logins)), Lookup(logins), Posts(logins)),
        uds=str(args.socket),
        timeout_graceful_shutdown=3,
    )


if __name__ == "__main__":
    main()
