"""数据夹具的 worker 那一半（规则见 docs/data-versioning.md，网页那一半见 src/server/migrations/testing/fixture.ts）。

post-release 在 tag 上设 TIDEMARX_WRITE_FIXTURE=<夹具目录> 运行，用当时的代码写出 worker/（worker.db 和 twscrape 的账号库，
cookie 是假的）和 worker-logins.json（当时登记的采集账号）。Node 的 fixtures.test.ts 把它升级到当前版本并核对。
不设时写到临时目录里，确认生成本身是对的。
"""

import json
import os
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from tidemarx_worker.app import create_app
from tidemarx_worker.collect import Collector
from tidemarx_worker.jobs import Jobs
from tidemarx_worker.logins import Logins
from tidemarx_worker.lookup import Lookup
from tidemarx_worker.posts import Posts
from tidemarx_worker.users import XUser

from .conftest import COOKIES, FakeUserLookup

ME = "1800000000000000001"
ALT = "1800000000000000900"


def write_worker_fixture(fixture_dir: Path) -> None:
    lookup = FakeUserLookup()
    lookup.users = [XUser(ALT, "fixture_alt", "Fixture Alt"), XUser(ME, "fixture_me", "Fixture Me")]
    logins = Logins(fixture_dir / "worker", lookup)
    app = create_app(logins, Jobs(Collector(logins, lambda pool: None, wait_timeout=0)), Lookup(logins, lambda pool: None), Posts(logins))
    with TestClient(app) as client:
        for body in (
            {"pool": "alt", "cookies": COOKIES, "username": "fixture_alt", "proxy": "http://fixture:secret@127.0.0.1:8080"},
            {"pool": "self", "cookies": COOKIES, "userId": ME, "proxy": None},
        ):
            res = client.post("/logins", json=body)
            assert res.status_code == 200, res.text
    with sqlite3.connect(fixture_dir / "worker" / "worker.db") as db:
        db.row_factory = sqlite3.Row
        rows = [dict(r) for r in db.execute("SELECT * FROM logins ORDER BY user_id")]
    (fixture_dir / "worker-logins.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def test_writes_the_worker_half_of_a_fixture(tmp_path):
    write_worker_fixture(tmp_path)
    assert sorted(p.name for p in (tmp_path / "worker").iterdir() if p.suffix == ".db") == ["accounts-alt.db", f"accounts-self-{ME}.db", "worker.db"]
    logins = json.loads((tmp_path / "worker-logins.json").read_text(encoding="utf-8"))
    assert [(r["user_id"], r["pool"], r["username"]) for r in logins] == [(ME, "self", "fixture_me"), (ALT, "alt", "fixture_alt")]


@pytest.mark.skipif(not os.environ.get("TIDEMARX_WRITE_FIXTURE"), reason="只在 post-release 生成夹具时运行")
def test_writes_this_versions_fixture_when_asked():
    write_worker_fixture(Path(os.environ["TIDEMARX_WRITE_FIXTURE"]))
