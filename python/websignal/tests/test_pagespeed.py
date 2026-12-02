from __future__ import annotations

import pytest

from app.services import pagespeed
from app.services.pagespeed import PageSpeedConfig, fetch_pagespeed


def unexpected_provider_call(**_):
    raise AssertionError("the cached request should not call the provider")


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

    async def get(self, url, *, params):
        self.url = url
        self.params = params
        return self.response


@pytest.mark.asyncio
async def test_pagespeed_without_key_is_optional_and_makes_no_request():
    result = await fetch_pagespeed("https://public.example/", "mobile", PageSpeedConfig(), client_factory=unexpected_provider_call)
    assert result["status"] == "not_configured"


@pytest.mark.asyncio
async def test_pagespeed_returns_only_lighthouse_lab_data_and_short_caches_success():
    pagespeed._cache.clear()
    fake = FakeClient(FakeResponse({"lighthouseResult": {
        "requestedUrl": "https://public.example/", "finalDisplayedUrl": "https://public.example/",
        "lighthouseVersion": "12.0", "fetchTime": "2026-12-02T10:00:00Z",
        "categories": {"performance": {"score": .83}, "accessibility": {"score": .9}, "seo": {"score": .99}},
        "audits": {"largest-contentful-paint": {"displayValue": "2.1 s"}, "cumulative-layout-shift": {"displayValue": "0.02"}},
    }}))
    result = await fetch_pagespeed("https://public.example/", "mobile", PageSpeedConfig("test-key"), client_factory=lambda **_: fake)
    assert result["scores"] == {"performance": 83, "accessibility": 90, "seo": 99}
    assert result["labMetrics"] == {"largest-contentful-paint": "2.1 s", "cumulative-layout-shift": "0.02"}
    assert result["fieldData"] is None
    assert fake.params["strategy"] == "mobile"
    cached = await fetch_pagespeed("https://public.example/", "mobile", PageSpeedConfig("test-key"), client_factory=unexpected_provider_call)
    assert cached["cached"] is True


@pytest.mark.asyncio
async def test_pagespeed_provider_errors_are_reported_without_throwing():
    throttled = await fetch_pagespeed("https://public.example/", "desktop", PageSpeedConfig("test-key"), client_factory=lambda **_: FakeClient(FakeResponse(status_code=429)))
    unavailable = await fetch_pagespeed("https://public.example/", "desktop", PageSpeedConfig("test-key"), client_factory=lambda **_: FakeClient(FakeResponse(status_code=503)))
    assert throttled["status"] == "rate_limited"
    assert unavailable["status"] == "unavailable"
