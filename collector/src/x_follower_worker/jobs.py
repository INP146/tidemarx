"""后台采集任务。拉一个大账号加上等限流可能要几个小时，不能靠一个一直挂着的 HTTP 请求
（Node 的 fetch 等响应头默认只等 5 分钟），所以 POST /collect 立刻返回任务 ID，Node 轮询 GET /collect/{id}。

- 任务只在内存里：worker 重启后任务就没了，Node 查到 404 会把这次采集记为失败。翻页游标会过期、列表也在变，
  拉到一半的列表本来就续不上，所以不持久化。
- 结束的任务保留 RETENTION_S，给 Node 留足时间来取结果，之后清掉（整份列表不一直占着内存）。
- 不做排队和重试：同一个账号同时只有一次（Collector.start 检查），失败了等 Node 下一次定时采集。
"""

import asyncio
import logging
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from .collect import Collector, Progress
from .errors import WorkerError
from .protocol import CollectJobDone, CollectJobFailed, CollectJobRunning, CollectResult

RETENTION_S = 3600

log = logging.getLogger(__name__)


@dataclass
class Job:
    account_id: str
    started_at: datetime
    progress: Progress
    result: CollectResult | None = None
    error: str | None = None
    finished_at: datetime | None = None
    task: asyncio.Task | None = field(default=None, repr=False)


class Jobs:
    def __init__(self, collector: Collector, retention_s: float = RETENTION_S):
        self._collector = collector
        self._retention = timedelta(seconds=retention_s)
        self._jobs: dict[str, Job] = {}

    def start(self, account_id: str) -> str:
        self._prune()
        progress = Progress()
        run = self._collector.start(account_id, progress)  # 不能采时在这里就抛 WorkerError，不建任务
        job_id = uuid.uuid4().hex
        job = Job(account_id=account_id, started_at=datetime.now(UTC), progress=progress)
        job.task = asyncio.get_running_loop().create_task(self._run(job, run))
        self._jobs[job_id] = job
        return job_id

    def get(self, job_id: str) -> CollectJobRunning | CollectJobDone | CollectJobFailed:
        self._prune()
        job = self._jobs.get(job_id)
        if job is None:
            raise WorkerError(404, "采集服务里没有这次采集（可能重启过，或者结果已经过期）。")
        if job.result is not None:
            return CollectJobDone(status="done", result=job.result)
        if job.error is not None:
            return CollectJobFailed(status="failed", message=job.error)
        return CollectJobRunning(status="running", started_at=job.started_at, progress=job.progress.snapshot())

    async def _run(self, job: Job, run) -> None:
        try:
            job.result = await run
        except WorkerError as e:
            job.error = e.message
        except Exception as e:  # 意料之外的错误也要让 Node 知道，不能让任务一直显示进行中
            log.exception("采集 %s 时出错", job.account_id)
            job.error = f"采集服务内部出错：{type(e).__name__}: {e}"
        finally:
            job.finished_at = datetime.now(UTC)

    def _prune(self) -> None:
        cutoff = datetime.now(UTC) - self._retention
        for job_id in [k for k, j in self._jobs.items() if j.finished_at is not None and j.finished_at < cutoff]:
            del self._jobs[job_id]
