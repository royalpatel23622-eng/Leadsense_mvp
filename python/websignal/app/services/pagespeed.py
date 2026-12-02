"""Optional PageSpeed Insights lab data. This never blocks deterministic scans."""
from __future__ import annotations

import asyncio
import hashlib
import time
from dataclasses import dataclass
from urllib.parse import urlsplit

import httpx

API_URL = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed"
CACHE_TTL_SECONDS = 60 * 60
CACHE_MAX_ITEMS = 128
_cache: dict[str, tuple[float, dict]] = {}
_cache_lock = asyncio.Lock()


@dataclass(frozen=True)
class PageSpeedConfig:
    api_key: str = ""
    timeout_seconds: float = 25.0


def _cache_key(url: str) -> str:
    return hashlib.sha256(url.encode("utf-8")).hexdigest()


def _extract(payload: dict, strategy: str) -> dict:
    lighthouse = payload.get("lighthouseResult") or {}
    categories = lighthouse.get("categories") or {}
    audits = lighthouse.get("audits") or {}
    metric_ids = ("first-contentful-paint", "largest-contentful-paint", "cumulative-layout-shift", "total-blocking-time", "speed-index")
    metrics = {name: audits[name].get("displayValue") for name in metric_ids if isinstance(audits.get(name), dict) and audits[name].get("displayValue") is not None}
    scores = {name: round(float(category["score"]) * 100) for name, category in categories.items() if name in {"performance", "accessibility", "seo"} and isinstance(category, dict) and isinstance(category.get("score"), (int, float))}
    return {
        "strategy": strategy,
        "status": "available",
        "source": "PageSpeed Insights Lighthouse lab analysis",
        "requestedUrl": lighthouse.get("requestedUrl"),
        "finalUrl": lighthouse.get("finalDisplayedUrl"),
        "lighthouseVersion": lighthouse.get("lighthouseVersion"),
        "fetchTime": lighthouse.get("fetchTime"),
        "scores": scores,
        "labMetrics": metrics,
        "fieldData": None,
    }


async def fetch_pagespeed(url: str, strategy: str, config: PageSpeedConfig, *, client_factory=httpx.AsyncClient) -> dict:
    """Fetch one landing-page lab run. No key means no external request is made."""
    if strategy not in {"mobile", "desktop"}:
        return {"strategy": strategy, "status": "unavailable", "message": "Choose mobile or desktop analysis."}
    if not config.api_key.strip():
        return {"strategy": strategy, "status": "not_configured", "message": "PageSpeed Insights is optional and is not configured."}
    try:
        parsed = urlsplit(url)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
            return {"strategy": strategy, "status": "unavailable", "message": "PageSpeed Insights needs a validated public website URL."}
        # Include the provider-key identity without retaining or revealing the secret itself.
        cache_key = _cache_key(f"{strategy}\n{url}\n{config.api_key.strip()}")
        now = time.monotonic()
        async with _cache_lock:
            cached = _cache.get(cache_key)
            if cached and now - cached[0] < CACHE_TTL_SECONDS:
                return {**cached[1], "cached": True}
            if cached:
                _cache.pop(cache_key, None)

        timeout = max(1.0, min(float(config.timeout_seconds), 30.0))
        async with client_factory(timeout=httpx.Timeout(timeout), follow_redirects=False) as client:
            response = await client.get(API_URL, params={
                "url": url,
                "key": config.api_key.strip(),
                "strategy": strategy,
                "category": ["performance", "accessibility", "seo"],
            })
        if response.status_code == 429:
            return {"strategy": strategy, "status": "rate_limited", "message": "PageSpeed Insights is temporarily rate limited. The rest of the report is ready."}
        if response.status_code >= 500:
            return {"strategy": strategy, "status": "unavailable", "message": "PageSpeed Insights is temporarily unavailable. The rest of the report is ready."}
        if response.status_code >= 400:
            return {"strategy": strategy, "status": "unavailable", "message": "PageSpeed Insights could not analyse this page. Check the URL and API configuration."}
        payload = response.json()
        if not isinstance(payload, dict) or not isinstance(payload.get("lighthouseResult"), dict):
            return {"strategy": strategy, "status": "unavailable", "message": "PageSpeed Insights returned an incomplete lab report."}
        result = _extract(payload, strategy)
        result["cached"] = False
        async with _cache_lock:
            if len(_cache) >= CACHE_MAX_ITEMS:
                oldest = min(_cache, key=lambda key: _cache[key][0])
                _cache.pop(oldest, None)
            _cache[cache_key] = (time.monotonic(), result)
        return result
    except (httpx.TimeoutException, TimeoutError):
        return {"strategy": strategy, "status": "timeout", "message": "PageSpeed Insights took too long. The rest of the report is ready."}
    except (httpx.HTTPError, ValueError, TypeError):
        return {"strategy": strategy, "status": "unavailable", "message": "PageSpeed Insights data could not be read. The rest of the report is ready."}


async def fetch_pagespeed_pair(url: str, config: PageSpeedConfig) -> dict:
    """Fetch only the main page in mobile and desktop lab modes."""
    mobile, desktop = await asyncio.gather(
        fetch_pagespeed(url, "mobile", config),
        fetch_pagespeed(url, "desktop", config),
    )
    return {
        "source": "PageSpeed Insights Lighthouse lab analysis",
        "pageUrl": url,
        "retrievedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "mobile": mobile,
        "desktop": desktop,
        "fieldData": None,
        "notice": "These are Lighthouse lab results for the main page. They are separate from real-user field measurements; no field-data value is inferred.",
    }
