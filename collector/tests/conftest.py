import pytest
from fastapi.testclient import TestClient

from x_follower_worker.app import create_app
from x_follower_worker.errors import WorkerError
from x_follower_worker.logins import Logins
from x_follower_worker.protocol import Cookies
from x_follower_worker.users import XUser

AUTH = "0123456789abcdef0123456789abcdef01234567"
CT0 = "0123456789abcdef0123456789abcdef"
COOKIES = {"authToken": AUTH, "ct0": CT0}


class FakeUserLookup:
    """X 上的用户在 users 里；reject 设为一个 WorkerError 时，下一次查询抛它（模拟 cookie 失效、限流）。"""

    def __init__(self):
        self.users = [XUser("900", "spare", "Spare"), XUser("100", "me", "Me")]
        self.reject: WorkerError | None = None
        self.calls: list[tuple[str, str, Cookies]] = []

    def _check(self):
        if self.reject:
            e, self.reject = self.reject, None
            raise e

    async def by_handle(self, cookies, handle):
        self.calls.append(("handle", handle, cookies))
        self._check()
        return next((u for u in self.users if u.username.lower() == handle.lower()), None)

    async def by_id(self, cookies, user_id):
        self.calls.append(("id", user_id, cookies))
        self._check()
        return next((u for u in self.users if u.id == user_id), None)


@pytest.fixture
def lookup():
    return FakeUserLookup()


@pytest.fixture
def logins(tmp_path, lookup):
    return Logins(tmp_path / "worker", lookup)


@pytest.fixture
def client(logins):
    return TestClient(create_app(logins))
