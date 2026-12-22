"""和 Node 的契约测试：collector/contract/ 里的每份样例，这边的 pydantic 模型和 Node 的 zod schema
（src/server/worker/workerContract.test.ts）都必须给出同样的结论。加消息时两边都要登记，漏了哪边测试就失败。"""

import json
from pathlib import Path

import pytest
from pydantic import TypeAdapter, ValidationError

from tidemarx_worker import protocol

CONTRACT_DIR = Path(__file__).parent.parent / "contract"

MODELS = {
    "health.json": protocol.Health,
    "error.json": protocol.ErrorBody,
    "login.json": protocol.Login,
    "collect-result.json": protocol.CollectResult,
    "collect-job-started.json": protocol.CollectJobStarted,
    "collect-job.json": protocol.CollectJob,
    "add-login-request.json": protocol.AddLoginRequest,
    "replace-cookies-request.json": protocol.ReplaceCookiesRequest,
    "collect-request.json": protocol.CollectRequest,
    "set-proxy-request.json": protocol.SetProxyRequest,
    "lookup-request.json": protocol.LookupRequest,
    "lookup-result.json": protocol.LookupResult,
    "user-by-handle-request.json": protocol.UserByHandleRequest,
    "user-by-handle-result.json": protocol.UserByHandleResult,
    "timeline-request.json": protocol.TimelineRequest,
    "timeline-result.json": protocol.TimelineResult,
    "post-details-request.json": protocol.PostDetailsRequest,
    "post-details-result.json": protocol.PostDetailsResult,
}
# worker 发出去的消息：读进来再输出，必须和样例一模一样，保证输出的就是样例里那种格式。
RESPONSES = {"health.json", "error.json", "login.json", "collect-result.json", "collect-job-started.json", "collect-job.json", "lookup-result.json", "user-by-handle-result.json", "timeline-result.json", "post-details-result.json"}

FILES = sorted(p.name for p in CONTRACT_DIR.glob("*.json"))


def load(name: str) -> dict:
    return json.loads((CONTRACT_DIR / name).read_text(encoding="utf-8"))


def cases(kind: str) -> list:
    """valid 里每项就是样例本身；invalid 里每项是 {why, value}，用 why 当用例名。"""
    out = []
    for name in FILES:
        for i, item in enumerate(load(name)[kind]):
            label = item["why"] if kind == "invalid" else str(i)
            out.append(pytest.param(name, item, id=f"{name}:{label}"))
    return out


def test_every_sample_file_has_a_model_and_every_model_has_samples():
    assert FILES == sorted(MODELS)


@pytest.mark.parametrize(("name", "value"), cases("valid"))
def test_accepts_valid_samples(name, value):
    adapter = TypeAdapter(MODELS[name])
    parsed = adapter.validate_json(json.dumps(value))
    if name in RESPONSES:
        assert adapter.dump_python(parsed, mode="json", by_alias=True) == value


@pytest.mark.parametrize(("name", "item"), cases("invalid"))
def test_rejects_invalid_samples(name, item):
    with pytest.raises(ValidationError):
        TypeAdapter(MODELS[name]).validate_json(json.dumps(item["value"]))
