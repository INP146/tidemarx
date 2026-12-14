from importlib.metadata import version


def test_health_reports_the_twscrape_version(client):
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json() == {"twscrapeVersion": version("twscrape")}
