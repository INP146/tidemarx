"""采集账号：登录到 worker 里、用来发请求的 X 账号。设计见 docs/architecture.md“采集账号与分工”。

- 每个用途一个 twscrape 账号池（一个 sqlite 文件）：小号池 accounts-alt.db（查资料、采集公开账号），
  每个被追踪账号一个 self 池 accounts-self-<ID>.db（里面只有它自己）。
- twscrape 的账号以 username 为主键，但这个字段只用来区分账号和写日志，不会发给 X。
  我们填用户 ID：对方改了 handle 也不用动池子。
- handle、名字、添加时间存在 worker.db 的 logins 表（twscrape 的库里没有地方放）。
  这是 worker 自己的账号登记，不是业务数据；业务数据只在 Node 的库里。
- cookie 和代理的密码只写不读：存在 twscrape 的池里（账号的 cookies、proxy 字段），响应里的代理遮住密码。
- 代理是每个账号自己的（twscrape 的 Account.proxy），发请求、生成 x-client-transaction-id 都走它。
  环境变量 TWS_PROXY 会盖过它，所以 worker 启动时清掉（__init__.py）。
"""

import asyncio
import sqlite3
from collections import Counter
from collections.abc import Iterable
from datetime import UTC, datetime
from pathlib import Path

from twscrape import AccountsPool

from .errors import WorkerError
from .protocol import AddLoginRequest, AddAltLogin, Cookies, Login
from .redact import redact_proxy
from .users import UserLookup, XUser, set_account_proxy, twscrape_cookies

_SCHEMA = """
CREATE TABLE IF NOT EXISTS logins (
  user_id      TEXT PRIMARY KEY,
  pool         TEXT NOT NULL CHECK (pool IN ('alt', 'self')),
  username     TEXT NOT NULL,
  display_name TEXT NOT NULL,
  added_at     TEXT NOT NULL
)
"""

POOL_LABEL = {"alt": "小号", "self": "采集自己"}


class Logins:
    def __init__(self, data_dir: Path, users: UserLookup):
        data_dir.mkdir(parents=True, exist_ok=True)
        # 目录里有 cookie，只让本用户访问。
        data_dir.chmod(0o700)
        self._dir = data_dir
        self._users = users
        # 只在事件循环里用，但它不一定和创建时同一个线程（测试的 TestClient 就不是）。
        # 写操作都经过 self._write，不会有两个事务交错。
        self._db = sqlite3.connect(data_dir / "worker.db", isolation_level=None, check_same_thread=False)
        self._write = asyncio.Lock()
        # 正在发请求的采集账号（用户 ID → 有几处在用）。见 _to_login：这期间 twscrape 的“正在用”锁不能当成限流。
        # 计数而不是集合：小号池可能同时在采集和查资料，一边结束不能清掉另一边的标记。
        self.busy: Counter[str] = Counter()
        self._db.row_factory = sqlite3.Row
        self._db.execute(_SCHEMA)

    def use(self, user_ids: Iterable[str]) -> None:
        self.busy.update(user_ids)

    def release(self, user_ids: Iterable[str]) -> None:
        self.busy.subtract(user_ids)
        self.busy = +self.busy  # 去掉减到 0 的

    def pool_file(self, pool: str, user_id: str) -> Path:
        return self._dir / ("accounts-alt.db" if pool == "alt" else f"accounts-self-{user_id}.db")

    def accounts_pool(self, pool: str, user_id: str) -> AccountsPool:
        return AccountsPool(str(self.pool_file(pool, user_id)))

    async def list(self) -> list[Login]:
        rows = self._db.execute("SELECT * FROM logins ORDER BY added_at, user_id").fetchall()
        return [await self._to_login(r) for r in rows]

    async def get(self, user_id: str) -> Login:
        return await self._to_login(self._row(user_id))

    async def add(self, req: AddLoginRequest) -> Login:
        if isinstance(req, AddAltLogin):
            user = await self._users.by_handle(req.cookies, req.username, req.proxy)
            if user is None:
                raise WorkerError(404, f"X 上找不到 @{req.username}。")
        else:
            user = await self._users.by_id(req.cookies, req.user_id, req.proxy)
            if user is None:
                raise WorkerError(404, f"X 上找不到 ID 为 {req.user_id} 的账号，可能已经注销或被封。")
        async with self._write:
            existing = self._db.execute("SELECT pool FROM logins WHERE user_id = ?", (user.id,)).fetchone()
            if existing:
                raise WorkerError(409, f"@{user.username} 已经添加过了（用途：{POOL_LABEL[existing['pool']]}）。要换 cookie 请用“更新 cookie”。")
            # 先登记、再写池子、最后提交：写池子失败就不留登记；登记失败也不会在池子里留下一个没人管的账号。
            self._db.execute("BEGIN")
            try:
                self._db.execute(
                    "INSERT INTO logins (user_id, pool, username, display_name, added_at) VALUES (?, ?, ?, ?, ?)",
                    (user.id, req.pool, user.username, user.display_name, datetime.now(UTC).isoformat()),
                )
                pool = self.accounts_pool(req.pool, user.id)
                await pool.add_account_cookies(user.id, twscrape_cookies(req.cookies))
                await set_account_proxy(pool, user.id, req.proxy)
                self._db.execute("COMMIT")
            except BaseException:
                self._db.execute("ROLLBACK")
                raise
        return await self.get(user.id)

    async def replace_cookies(self, user_id: str, cookies: Cookies) -> Login:
        """cookie 失效后换一份。先用新 cookie 查一次自己，确认能用，顺便刷新 handle 和名字。
        和添加时一样，确认不了 cookie 真的属于这个号（twscrape 没有“当前登录的是谁”的查询）。"""
        row = self._row(user_id)
        user: XUser | None = await self._users.by_id(cookies, user_id, await self._proxy_of(row))
        if user is None:
            raise WorkerError(404, f"X 上找不到 @{row['username']}（ID {user_id}），可能已经注销或被封。")
        async with self._write:
            row = self._row(user_id)  # 查询期间可能被删了
            # add_account_cookies 遇到已有账号时只换 cookie，并重新设为可用、清掉错误。
            await self.accounts_pool(row["pool"], user_id).add_account_cookies(user_id, twscrape_cookies(cookies))
            self._db.execute("UPDATE logins SET username = ?, display_name = ? WHERE user_id = ?", (user.username, user.display_name, user_id))
        return await self.get(user_id)

    async def set_proxy(self, user_id: str, proxy: str | None) -> Login:
        """换代理或清掉。先用现在的 cookie 经新代理查一次自己，通了才保存：填错的代理不会悄悄让采集失败。"""
        row = self._row(user_id)
        acc = await self.accounts_pool(row["pool"], user_id).get_account(user_id)
        if acc is None:
            raise WorkerError(409, "这个采集账号在池里不见了，删掉重新添加。")
        # 池里的 cookie 是 twscrape 存的（它会换新的 ct0），不再按粘贴时的格式校验。
        cookies = Cookies.model_construct(auth_token=acc.cookies.get("auth_token", ""), ct0=acc.cookies.get("ct0", ""))
        user = await self._users.by_id(cookies, user_id, proxy)
        if user is None:
            raise WorkerError(404, f"X 上找不到 @{row['username']}（ID {user_id}），可能已经注销或被封。")
        async with self._write:
            row = self._row(user_id)
            await set_account_proxy(self.accounts_pool(row["pool"], user_id), user_id, proxy)
        return await self.get(user_id)

    async def _proxy_of(self, row: sqlite3.Row) -> str | None:
        acc = await self.accounts_pool(row["pool"], row["user_id"]).get_account(row["user_id"])
        return acc.proxy if acc else None

    async def delete(self, user_id: str) -> None:
        async with self._write:
            row = self._row(user_id)
            # 先删池子里的账号（连同 cookie），再删登记：中途失败最多留下一条显示为失效的登记，不会留下还能用的 cookie。
            if row["pool"] == "self":
                for suffix in ("", "-wal", "-shm", "-journal"):
                    Path(f"{self.pool_file('self', user_id)}{suffix}").unlink(missing_ok=True)
            else:
                await self.accounts_pool("alt", user_id).delete_accounts(user_id)
            self._db.execute("DELETE FROM logins WHERE user_id = ?", (user_id,))

    def pool_members(self, pool: str) -> "list[str]":  # 字符串注解：类里的 list 方法遮住了内置的 list
        """某个池里登记的采集账号（用户 ID）。"""
        return [r["user_id"] for r in self._db.execute("SELECT user_id FROM logins WHERE pool = ? ORDER BY added_at", (pool,))]

    def find(self, user_id: str) -> sqlite3.Row | None:
        return self._db.execute("SELECT * FROM logins WHERE user_id = ?", (user_id,)).fetchone()

    async def refresh_profile(self, user_id: str, username: str, display_name: str) -> None:
        """采集时顺带拿到了最新的 handle 和名字。"""
        async with self._write:
            self._db.execute("UPDATE logins SET username = ?, display_name = ? WHERE user_id = ?", (username, display_name, user_id))

    def _row(self, user_id: str) -> sqlite3.Row:
        row = self.find(user_id)
        if row is None:
            raise WorkerError(404, "没有这个采集账号。")
        return row

    async def _to_login(self, row: sqlite3.Row) -> Login:
        acc = await self.accounts_pool(row["pool"], row["user_id"]).get_account(row["user_id"])
        now = datetime.now(UTC)
        # twscrape 用同一个 locks 字段记两件事：限流到什么时候，和“正在用”（取账号时先锁 15 分钟，用完解开），
        # 两者从数据上分不开（没有限流头时它也按 15 分钟锁）。所以采集进行中不显示限流，其余时候未到期的锁就是限流。
        locks = [] if acc is None or self.busy[row["user_id"]] > 0 else acc.locks.values()
        limited_until = max((t for t in locks if t > now), default=None)
        if acc is None or not acc.active:
            status = "invalid"
        elif limited_until is not None:
            status = "rate_limited"
        else:
            status = "active"
        return Login(
            user_id=row["user_id"],
            username=row["username"],
            display_name=row["display_name"],
            pool=row["pool"],
            proxy=redact_proxy(acc.proxy) if acc else None,
            status=status,
            limited_until=limited_until if status == "rate_limited" else None,
            last_used_at=acc.last_used if acc else None,
            added_at=datetime.fromisoformat(row["added_at"]),
        )
