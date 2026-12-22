"""后台采集任务。拉一个大账号加上等限流可能要几个小时，不能靠一个一直挂着的 HTTP 请求
（Node 的 fetch 等响应头默认只等 5 分钟），所以 POST /follows/collect 立刻返回任务 ID，Node 轮询 GET /follows/collect/{id}。

- 任务只在内存里：worker 重启后任务就没了，Node 查到 404 会把这次采集记为失败。翻页游标会过期、列表也在变，
  拉到一半的列表本来就续不上，所以不持久化。
- 结束的任务保留 RETENTION_S，给 Node 留足时间来取结果，之后清掉（整份列表不一直占着内存）。
- 不做排队和重试：同一个账号同时只有一次（Collector.start 检查），失败了等 Node 下一次定时采集。
- 看门狗：超过 STALL_S 没有任何进展就停掉。twscrape 连不上（代理或网络不通）时会“冷却 60 秒”再试，
  永远等不到它自己放弃；正常的限流最多等 20 分钟（collect.WAIT_TIMEOUT_S），所以 45 分钟没进展一定是出了问题。
"""

import asyncio
import contextlib
import logging
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Literal

from .collect import Collector, Progress
from .errors import WorkerError
from .protocol import CollectJobDone, CollectJobFailed, CollectJobRunning, CollectResult
from .redact import redact_text
from .twlog import TWLOG

RETENTION_S = 3600
STALL_S = 45 * 60
CHECK_S = 30

log = logging.getLogger(__name__)


@dataclass
class Job:
    account_id: str
    # 发请求的采集账号：看门狗按它们找 twscrape 最后的警告。
    senders: list[str]
    started_at: datetime
    progress: Progress
    result: CollectResult | None = None
    error: str | None = None
    error_code: Literal["protected"] | None = None
    finished_at: datetime | None = None
    task: asyncio.Task | None = field(default=None, repr=False)


class Jobs:
    def __init__(self, collector: Collector, retention_s: float = RETENTION_S, stall_s: float = STALL_S, check_s: float = CHECK_S):
        self._collector = collector
        self._retention = timedelta(seconds=retention_s)
        self._stall = timedelta(seconds=stall_s)
        self._check_s = check_s
        self._jobs: dict[str, Job] = {}

    def start(self, account_id: str, via: Literal["alt", "self"]) -> str:
        self._prune()
        progress = Progress()
        started = self._collector.start(account_id, via, progress)  # 不能采时在这里就抛 WorkerError，不建任务
        job_id = uuid.uuid4().hex
        job = Job(account_id=account_id, senders=started.senders, started_at=datetime.now(UTC), progress=progress)
        job.task = asyncio.get_running_loop().create_task(self._run(job, started.run))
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
            return CollectJobFailed(status="failed", message=job.error, code=job.error_code)
        return CollectJobRunning(status="running", started_at=job.started_at, progress=job.progress.snapshot())

    async def _run(self, job: Job, run) -> None:
        try:
            job.result = await self._watch(job, asyncio.ensure_future(run))
        except WorkerError as e:
            job.error = e.message
            job.error_code = e.code
        except Exception as e:  # 意料之外的错误也要让 Node 知道，不能让任务一直显示进行中
            log.exception("采集 %s 时出错", job.account_id)
            job.error = f"采集服务内部出错：{type(e).__name__}: {e}"
        finally:
            job.finished_at = datetime.now(UTC)

    async def _watch(self, job: Job, task: asyncio.Future) -> CollectResult:
        """等采集结束；太久没进展就取消它（取消时 Collector 照常解除“正在采集”的标记）。"""
        while True:
            done, _ = await asyncio.wait({task}, timeout=self._check_s)
            if done:
                return task.result()
            idle = datetime.now(UTC) - job.progress.updated_at
            if idle > self._stall:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task
                last = next((t for s in job.senders if (t := TWLOG.last(s))), None)
                hint = f"twscrape 最后报的是：{redact_text(last)}" if last else "可能是代理或网络不通"
                raise WorkerError(504, f"{idle.total_seconds() / 60:.0f} 分钟没有任何进展，停止采集（{hint}）。")

    def _prune(self) -> None:
        cutoff = datetime.now(UTC) - self._retention
        for job_id in [k for k, j in self._jobs.items() if j.finished_at is not None and j.finished_at < cutoff]:
            del self._jobs[job_id]
