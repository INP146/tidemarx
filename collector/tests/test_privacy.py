import x_follower_worker  # noqa: F401  先导入，保证环境变量在 twscrape 之前设好
from twscrape import telemetry


def test_twscrape_telemetry_is_off():
    assert telemetry._is_disabled()
    telemetry.capture("gql_request", {"operation": "test"})
    assert telemetry.snapshot() == []
