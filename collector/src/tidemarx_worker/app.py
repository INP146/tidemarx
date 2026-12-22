"""HTTP 接口。协议以 src/server/worker/worker.ts 为准，模型在 protocol.py；出错时返回 4xx/5xx 和 {message}（给用户看的中文）。"""

from importlib.metadata import version
from typing import Annotated, Literal

from fastapi import Body, FastAPI, Path, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from .errors import WorkerError
from .jobs import Jobs
from .lookup import Lookup
from .logins import Logins
from .posts import Posts
from .protocol import (
    AddLoginRequest,
    CollectJob,
    CollectJobStarted,
    CollectRequest,
    ErrorBody,
    Health,
    Login,
    LookupRequest,
    LookupResult,
    PostDetailsRequest,
    PostDetailsResult,
    ReplaceCookiesRequest,
    SetProxyRequest,
    TimelineRequest,
    TimelineResult,
    UserByHandleRequest,
    UserByHandleResult,
)

UserIdPath = Annotated[str, Path(pattern=r"^[1-9][0-9]{0,19}$")]
JobIdPath = Annotated[str, Path(pattern=r"^[0-9a-f]{32}$")]


def _error(status: int, message: str, code: Literal["protected"] | None = None) -> JSONResponse:
    return JSONResponse(ErrorBody(message=message, code=code).model_dump(mode="json"), status_code=status)


def create_app(logins: Logins, jobs: Jobs, lookup: Lookup, posts: Posts) -> FastAPI:
    app = FastAPI(title="tidemarx worker", docs_url=None, redoc_url=None, openapi_url=None)

    @app.exception_handler(WorkerError)
    async def worker_error(_: Request, e: WorkerError) -> JSONResponse:
        return _error(e.status, e.message, e.code)

    @app.exception_handler(RequestValidationError)
    async def bad_request(_: Request, e: RequestValidationError) -> JSONResponse:
        # 请求由 Node 按协议组装并校验过，走到这里说明两边的协议对不上。不回显输入（里面可能有 cookie）。
        where = "; ".join(".".join(str(p) for p in err["loc"]) + f"：{err['msg']}" for err in e.errors())
        return _error(400, f"采集服务收到的请求格式不对（{where}）。")

    @app.get("/health")
    def health() -> Health:
        return Health(twscrape_version=version("twscrape"))

    @app.get("/logins")
    async def list_logins() -> list[Login]:
        return await logins.list()

    @app.post("/logins")
    async def add_login(req: Annotated[AddLoginRequest, Body()]) -> Login:
        return await logins.add(req)

    @app.put("/logins/{user_id}/cookies")
    async def replace_cookies(user_id: UserIdPath, req: ReplaceCookiesRequest) -> Login:
        return await logins.replace_cookies(user_id, req.cookies)

    @app.put("/logins/{user_id}/proxy")
    async def set_proxy(user_id: UserIdPath, req: SetProxyRequest) -> Login:
        return await logins.set_proxy(user_id, req.proxy)

    @app.delete("/logins/{user_id}")
    async def delete_login(user_id: UserIdPath) -> dict:
        await logins.delete(user_id)
        return {}

    @app.post("/users/lookup")
    async def lookup_users(req: LookupRequest) -> LookupResult:
        # 一批最多 10 个、逐个查，所有账号都被限流时立刻返回（没查的在 deferred 里），不会挂很久。
        return await lookup.lookup(req.ids)

    @app.post("/users/by-handle")
    async def user_by_handle(req: UserByHandleRequest) -> UserByHandleResult:
        return await lookup.by_handle(req.username)

    @app.post("/follows/collect", status_code=202)
    async def start_collect(req: CollectRequest) -> CollectJobStarted:
        # 在后台拉，立刻返回任务 ID（见 jobs.py）；不能采（没有登录、正在采）时当场返回错误。
        return CollectJobStarted(job_id=jobs.start(req.account_id, req.via))

    @app.get("/follows/collect/{job_id}")
    async def get_collect(job_id: JobIdPath) -> CollectJob:
        return jobs.get(job_id)

    # 帖子一次只拉一页、限流时立刻返回，不会挂很久，所以不用后台任务（见 posts.py）。
    @app.post("/posts/timeline")
    async def timeline(req: TimelineRequest) -> TimelineResult:
        return await posts.timeline(req.account_id, req.via, req.cursor)

    @app.post("/posts/details")
    async def post_details(req: PostDetailsRequest) -> PostDetailsResult:
        return await posts.details(req.account_id, req.via, req.ids)

    return app
