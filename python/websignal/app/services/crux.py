"""Optional CrUX field-data API client, kept separate from Lighthouse lab data."""
from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass
from urllib.parse import urlsplit

import httpx

API_URL = "https://chromeuxreport.googleapis.com/v1/records:queryRecord"
METRICS = ("largest_contentful_paint", "interaction_to_next_paint", "cumulative_layout_shift", "first_contentful_paint")


@dataclass(frozen=True)
class CruxConfig:
    enabled: bool = False
    api_key: str = ""
    timeout_seconds: float = 12.0


def _extract(payload: dict, device: str) -> dict:
    record = payload.get("record") or {}
    metrics = {}
    for name, item in (record.get("metrics") or {}).items():
        if not isinstance(item, dict):
            continue
        metrics[name] = {
            "percentiles": item.get("percentiles") or {},
            "histogram": item.get("histogram") or [],
        }
    period = record.get("collectionPeriod") or {}
    return {
        "device": device,
        "status": "available" if metrics else "not_available",
        "source": "Chrome UX Report field data",
        "formFactor": device,
        "collectionPeriod": period,
        "metrics": metrics,
        "message": None if metrics else "No field data is available for this page and device group.",
    }


async def fetch_crux(url: str, device: str, config: CruxConfig, *, client_factory=httpx.AsyncClient) -> dict:
    if device not in {"PHONE", "DESKTOP"}:
        return {"device": device, "status": "unavailable", "message": "Choose phone or desktop field data."}
    if not config.enabled:
        return {"device": device, "status": "disabled", "message": "Real-user field data is disabled."}
    if not config.api_key.strip():
        return {"device": device, "status": "not_configured", "message": "The CrUX API key is not configured."}
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        return {"device": device, "status": "unavailable", "message": "CrUX needs a validated public HTTPS page URL."}
    try:
        timeout = max(1.0, min(float(config.timeout_seconds), 20.0))
        async with client_factory(timeout=httpx.Timeout(timeout), follow_redirects=False) as client:
            response = await client.post(API_URL, params={"key": config.api_key.strip()}, json={
                "url": url,
                "formFactor": device,
                "metrics": list(METRICS),
            })
        if response.status_code == 404:
            return {"device": device, "status": "not_available", "message": "Google has no field-data record for this page and device group."}
        if response.status_code == 429:
            return {"device": device, "status": "rate_limited", "message": "CrUX is temporarily rate limited."}
        if response.status_code >= 400:
            return {"device": device, "status": "unavailable", "message": "CrUX field data could not be retrieved."}
        payload = response.json()
        if not isinstance(payload, dict):
            return {"device": device, "status": "unavailable", "message": "CrUX returned an unreadable response."}
        return _extract(payload, device)
    except (httpx.TimeoutException, TimeoutError):
        return {"device": device, "status": "timeout", "message": "CrUX took too long to respond."}
    except (httpx.HTTPError, ValueError, TypeError):
        return {"device": device, "status": "unavailable", "message": "CrUX field data could not be read."}


async def fetch_crux_pair(url: str, config: CruxConfig) -> dict:
    phone, desktop = await asyncio.gather(
        fetch_crux(url, "PHONE", config),
        fetch_crux(url, "DESKTOP", config),
    )
    return {
        "source": "Chrome UX Report field data",
        "pageUrl": url,
        "retrievedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "phone": phone,
        "desktop": desktop,
        "notice": "Field data describes eligible real-user experiences over Google's reported collection period. It is separate from Lighthouse lab measurements.",
    }
