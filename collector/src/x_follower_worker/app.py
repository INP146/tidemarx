"""HTTP 接口。协议以 src/server/worker.ts 为准，模型在 protocol.py；出错时返回 4xx/5xx 和 {message}（给用户看的中文）。"""

from importlib.metadata import version

from fastapi import FastAPI

from .protocol import Health


def create_app() -> FastAPI:
    app = FastAPI(title="x-follower worker", docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/health", response_model=Health, response_model_by_alias=True)
    def health() -> Health:
        return Health(twscrape_version=version("twscrape"))

    return app
