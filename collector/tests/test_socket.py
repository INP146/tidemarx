"""worker 的入口：命令行参数，只听 Unix socket：启动前的检查（prepare_socket），以及经 socket 真的能请求到。设计见 __main__.py。"""

import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import httpx
import pytest
import uvicorn

from tidemarx_worker.__main__ import MAX_SOCKET_PATH, StartupError, parse_args, prepare_socket
from tidemarx_worker.app import create_app


@pytest.fixture
def short_dir():
    """socket 路径有长度上限，pytest 的 tmp_path 在 macOS 上太深，所以放在 /tmp 下。"""
    d = Path(tempfile.mkdtemp(prefix="xfw-", dir="/tmp"))
    yield d
    shutil.rmtree(d, ignore_errors=True)


def test_paths_come_from_the_command_line():
    args = parse_args(["--socket", "run/worker.sock", "--data", "/srv/xf/data/worker"])
    assert args.socket == Path.cwd() / "run/worker.sock"
    assert args.data == Path("/srv/xf/data/worker")


def test_both_paths_are_required(capsys):
    with pytest.raises(SystemExit):
        parse_args(["--socket", "/tmp/x.sock"])


def test_creates_a_private_directory(short_dir):
    path = short_dir / "run" / "worker.sock"
    old = os.umask(0o022)
    try:
        prepare_socket(path)
    finally:
        os.umask(old)
    assert (path.parent.stat().st_mode & 0o777) == 0o700


def test_refuses_a_directory_others_can_enter(short_dir):
    shared = short_dir / "shared"
    shared.mkdir()
    shared.chmod(0o755)
    with pytest.raises(StartupError, match="其他用户也能访问"):
        prepare_socket(shared / "worker.sock")
    assert (shared.stat().st_mode & 0o777) == 0o755  # 不替用户改已有目录的权限


def test_refuses_a_path_too_long_for_a_socket(short_dir):
    with pytest.raises(StartupError, match="太长"):
        prepare_socket(short_dir / ("x" * MAX_SOCKET_PATH) / "worker.sock")


def test_clears_a_socket_left_by_a_previous_run(short_dir):
    short_dir.chmod(0o700)
    path = short_dir / "worker.sock"
    stale = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    stale.bind(str(path))
    stale.close()  # 文件还在，但没人在听
    prepare_socket(path)
    assert not path.exists()


def test_refuses_when_another_worker_is_listening(short_dir):
    short_dir.chmod(0o700)
    path = short_dir / "worker.sock"
    live = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    live.bind(str(path))
    live.listen()
    try:
        with pytest.raises(StartupError, match="已经有一个采集服务"):
            prepare_socket(path)
        assert path.exists()
    finally:
        live.close()


def test_does_not_overwrite_a_regular_file(short_dir):
    short_dir.chmod(0o700)
    path = short_dir / "worker.sock"
    path.write_text("not a socket")
    with pytest.raises(StartupError, match="不是 socket"):
        prepare_socket(path)
    assert path.read_text() == "not a socket"


def test_serves_requests_over_the_socket(short_dir, logins, jobs, lookup_service, posts_service):
    path = short_dir / "run" / "worker.sock"
    prepare_socket(path)
    server = uvicorn.Server(uvicorn.Config(create_app(logins, jobs, lookup_service, posts_service), uds=str(path), log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    try:
        for _ in range(100):
            if server.started:
                break
            time.sleep(0.05)
        assert server.started
        with httpx.Client(transport=httpx.HTTPTransport(uds=str(path)), base_url="http://worker") as client:
            res = client.get("/health")
        assert res.status_code == 200
        assert "twscrapeVersion" in res.json()
    finally:
        server.should_exit = True
        thread.join(timeout=5)


def test_exits_when_node_goes_away(short_dir):
    """Node 退出（包括被 kill -9）时管道断开，worker 自己退出并清掉 socket，不留下没人管的进程。"""
    path = short_dir / "run" / "worker.sock"
    proc = subprocess.Popen(
        [sys.executable, "-I", "-m", "tidemarx_worker", "--socket", str(path), "--data", str(short_dir / "data")],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        for _ in range(200):
            if path.exists():
                break
            time.sleep(0.05)
        assert path.exists()
        proc.stdin.close()
        # uvicorn 正常收尾后会把收到的 SIGTERM 重新抛给自己，所以退出状态是“被 SIGTERM 结束”。
        assert proc.wait(timeout=10) == -signal.SIGTERM
        assert not path.exists()
    finally:
        if proc.poll() is None:
            proc.kill()
