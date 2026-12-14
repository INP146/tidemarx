import x_follower_worker  # noqa: F401  先导入，保证环境变量在 twscrape 之前设好
from twscrape import telemetry


def test_twscrape_telemetry_is_off():
    assert telemetry._is_disabled()
    telemetry.capture("gql_request", {"operation": "test"})
    assert telemetry.snapshot() == []


def test_per_login_proxies_are_not_overridden_by_tws_proxy(monkeypatch):
    import importlib
    import os

    monkeypatch.setenv("TWS_PROXY", "http://127.0.0.1:9")
    importlib.reload(x_follower_worker)
    assert "TWS_PROXY" not in os.environ
