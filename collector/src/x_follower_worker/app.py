"""HTTP 接口。协议只在 src/server/worker.ts 定义，这里照着实现；出错时返回 4xx/5xx 和 {message}（给用户看的中文）。"""

from importlib.metadata import version

from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


class Model(BaseModel):
    """协议里的字段是 camelCase，Python 这边写 snake_case。"""

    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class Health(Model):
    twscrape_version: str


def create_app() -> FastAPI:
    app = FastAPI(title="x-follower worker", docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/health", response_model=Health, response_model_by_alias=True)
    def health() -> Health:
        return Health(twscrape_version=version("twscrape"))

    return app
