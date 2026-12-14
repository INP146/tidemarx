from importlib.metadata import version

from fastapi.testclient import TestClient

from x_follower_worker.app import create_app


def test_health_reports_the_twscrape_version():
    res = TestClient(create_app()).get("/health")
    assert res.status_code == 200
    assert res.json() == {"twscrapeVersion": version("twscrape")}
