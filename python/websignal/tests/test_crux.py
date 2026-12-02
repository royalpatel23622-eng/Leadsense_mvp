from __future__ import annotations

import pytest

from app.services import crux
from app.services.crux import CruxConfig, fetch_crux, fetch_crux_pair


class FakeResponse:
    def __init__(self, payload=None, status_code=200):
        self.payload = payload or {}
        self.status_code = status_code

    def json(self):
        return self.payload


class FakeClient:
    def __init__(self, response):
        self.response = response

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        return None

    async def post(self, url, *, params, json):
        self.url, self.params, self.body = url, params, json
        return self.response


def forbidden_client(**_):
    raise AssertionError("A disabled optional integration must not make a request")


@pytest.mark.asyncio
async def test_crux_is_off_by_default_and_keeps_field_data_separate():
    result = await fetch_crux_pair("https://public.example/", CruxConfig())
    assert result["phone"]["status"] == "disabled"
    assert result["desktop"]["status"] == "disabled"
    assert result["source"] == "Chrome UX Report field data"


@pytest.mark.asyncio
async def test_crux_extracts_real_user_percentiles_and_collection_period():
    fake = FakeClient(FakeResponse({"record": {
        "metrics": {
            "largest_contentful_paint": {"percentiles": {"p75": 2500}, "histogram": [{"start": 0, "end": 2500, "density": 0.75}]},
            "interaction_to_next_paint": {"percentiles": {"p75": 180}},
        },
        "collectionPeriod": {"firstDate": {"year": 2026, "month": 11, "day": 3}, "lastDate": {"year": 2026, "month": 11, "day": 30}},
    }}))
    result = await fetch_crux("https://public.example/page", "PHONE", CruxConfig(True, "test-key"), client_factory=lambda **_: fake)
    assert result["status"] == "available"
    assert result["metrics"]["largest_contentful_paint"]["percentiles"]["p75"] == 2500
    assert result["collectionPeriod"]["firstDate"]["month"] == 11
    assert fake.url == crux.API_URL
    assert fake.params == {"key": "test-key"}
    assert fake.body["formFactor"] == "PHONE"


@pytest.mark.asyncio
async def test_crux_missing_data_and_provider_failures_are_not_lab_results():
    absent = await fetch_crux("https://public.example/", "DESKTOP", CruxConfig(True, "test-key"), client_factory=lambda **_: FakeClient(FakeResponse(status_code=404)))
    throttled = await fetch_crux("https://public.example/", "DESKTOP", CruxConfig(True, "test-key"), client_factory=lambda **_: FakeClient(FakeResponse(status_code=429)))
    assert absent["status"] == "not_available"
    assert throttled["status"] == "rate_limited"
    assert "scores" not in absent
    assert "labMetrics" not in absent


@pytest.mark.asyncio
async def test_crux_rejects_insecure_urls_before_provider_request():
    result = await fetch_crux("http://public.example/", "PHONE", CruxConfig(True, "test-key"), client_factory=forbidden_client)
    assert result["status"] == "unavailable"
