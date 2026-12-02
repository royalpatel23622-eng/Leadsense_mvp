"""Groq provider using its OpenAI-compatible API and strict JSON-schema output."""
from __future__ import annotations

import asyncio
import json
import contextvars
import time
import logging

import httpx

from app.ai.base import AIUnavailable, AIProvider, ProviderStatus
from app.config import Settings

logger = logging.getLogger("websignal.ai.groq")
current_owner_id: contextvars.ContextVar[str | None] = contextvars.ContextVar("websignal_owner_id", default=None)


def _groq_strict_schema(schema: dict) -> dict:
    """Convert a Pydantic JSON schema to Groq's strict Structured Outputs subset."""
    omitted = {"title", "default", "maxItems", "minItems", "maxLength", "minLength"}

    def clean(value):
        if isinstance(value, list):
            return [clean(item) for item in value]
        if not isinstance(value, dict):
            return value
        result = {}
        for key, item in value.items():
            if key in omitted:
                continue
            if key in {"properties", "$defs"} and isinstance(item, dict):
                result[key] = {name: clean(definition) for name, definition in item.items()}
            else:
                result[key] = clean(item)
        if value.get("type") == "object":
            result["required"] = list((value.get("properties") or {}).keys())
            result["additionalProperties"] = False
        return result

    return clean(schema)


class GroqProvider(AIProvider):
    name = "groq"
    endpoint = "https://api.groq.com/openai/v1"

    def __init__(self, settings: Settings):
        self.s = settings
        self.model = settings.groq_model
        self.api_key = settings.groq_api_key

    def _headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json"}

    async def status(self) -> ProviderStatus:
        st = ProviderStatus(provider=self.name, configured=bool(self.api_key), model=self.model)
        if not self.api_key:
            st.message = "GROQ_API_KEY is not set."
            st.setup_instructions = ["Set GROQ_API_KEY in the server environment. Never put it in browser code."]
            return st
        try:
            async with httpx.AsyncClient(timeout=8, trust_env=False) as client:
                response = await client.get(f"{self.endpoint}/models", headers=self._headers())
            if response.status_code in (401, 403):
                st.message = "Groq rejected the server API key. Check the server environment."
                return st
            response.raise_for_status()
            models = [str(item.get("id", "")) for item in response.json().get("data", []) if item.get("id")]
            st.reachable = True
            st.available_models = models
            st.model_available = self.model in models
            st.message = "Ready" if st.model_available else "Groq is reachable, but the selected model was not listed."
        except (httpx.HTTPError, ValueError, TypeError):
            st.message = "Could not check Groq right now."
        return st

    async def generate_json(self, system: str, user: str, schema: dict, repair_note: str | None = None) -> str:
        if not self.api_key:
            raise AIUnavailable("Groq is not configured on the server.")
        owner_id = current_owner_id.get()
        quota = await self._reserve(owner_id)
        started = time.monotonic()
        messages = [{"role": "system", "content": system}, {"role": "user", "content": user}]
        if repair_note:
            messages.append({"role": "user", "content": repair_note})
        body = {
            "model": self.model,
            "messages": messages,
            "temperature": 0,
            "max_completion_tokens": 3000,
            "response_format": {"type": "json_schema", "json_schema": {
                "name": "websignal_result", "strict": True, "schema": _groq_strict_schema(schema),
            }},
        }
        timeout = httpx.Timeout(self.s.ai_timeout_seconds, connect=8.0)
        try:
            async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
                response = None
                for attempt in range(2):
                    response = await client.post(f"{self.endpoint}/chat/completions", headers=self._headers(), json=body)
                    if response.status_code != 429 or attempt:
                        break
                    delay = response.headers.get("retry-after", "1")
                    try:
                        await asyncio.sleep(min(3.0, max(0.0, float(delay))))
                    except ValueError:
                        await asyncio.sleep(1)
            if response is None:
                raise AIUnavailable("Groq did not return a response.")
            if response.status_code in (401, 403):
                raise AIUnavailable("Groq rejected the server API key.")
            if response.status_code == 429:
                raise AIUnavailable("Groq rate limit reached. Try again later.")
            if response.status_code >= 500:
                raise AIUnavailable("Groq is temporarily unavailable.")
            if response.status_code >= 400:
                raise AIUnavailable(f"Groq could not process this request (HTTP {response.status_code}).")
            data = response.json()
            choice = (data.get("choices") or [{}])[0]
            message = choice.get("message") or {}
            content = message.get("content")
            if message.get("refusal") or not isinstance(content, str):
                raise AIUnavailable("Groq did not return structured analysis.")
            # Fail closed on malformed output; the orchestration layer may perform one repair pass.
            json.loads(content)
            usage = data.get("usage") or {}
            if quota:
                await self._record(owner_id, usage, int((time.monotonic() - started) * 1000))
            return content
        except AIUnavailable:
            if quota:
                await self._record(owner_id, {}, int((time.monotonic() - started) * 1000))
            raise
        except httpx.TimeoutException as exc:
            if quota:
                await self._record(owner_id, {}, int((time.monotonic() - started) * 1000))
            raise AIUnavailable("Groq timed out.") from exc
        except httpx.HTTPError as exc:
            if quota:
                await self._record(owner_id, {}, int((time.monotonic() - started) * 1000))
            raise AIUnavailable("Could not reach Groq.") from exc
        except (ValueError, KeyError, IndexError, TypeError) as exc:
            if quota:
                await self._record(owner_id, {}, int((time.monotonic() - started) * 1000))
            raise AIUnavailable("Groq returned an invalid response.") from exc

    async def _reserve(self, owner_id: str | None) -> bool:
        if not owner_id or not self.s.quota_service_url:
            if self.s.environment == "production":
                raise AIUnavailable("Shared AI usage limits are not configured.")
            return False
        try:
            async with httpx.AsyncClient(timeout=8, trust_env=False) as client:
                response = await client.post(f"{self.s.quota_service_url}/api/internal/websignal/ai-usage",
                    headers={"Authorization": f"Bearer {self.s.internal_token}", "Content-Type": "application/json"},
                    json={"action": "reserve", "userId": owner_id})
            if response.status_code == 429:
                raise AIUnavailable("The shared daily AI limit has been reached. Try again tomorrow.")
            if response.status_code >= 400:
                raise AIUnavailable("Shared AI usage limits are unavailable; no AI request was sent.")
            return True
        except httpx.HTTPError as exc:
            raise AIUnavailable("Shared AI usage limits are unavailable; no AI request was sent.") from exc

    async def _record(self, owner_id: str | None, usage: dict, latency_ms: int) -> None:
        if not owner_id or not self.s.quota_service_url:
            return
        metrics = {"inputTokens": usage.get("prompt_tokens", 0), "outputTokens": usage.get("completion_tokens", 0)}
        try:
            async with httpx.AsyncClient(timeout=8, trust_env=False) as client:
                response = await client.post(f"{self.s.quota_service_url}/api/internal/websignal/ai-usage",
                    headers={"Authorization": f"Bearer {self.s.internal_token}", "Content-Type": "application/json"},
                    json={"action": "record", "userId": owner_id, "usage": metrics, "latencyMs": latency_ms})
            if response.status_code >= 400:
                logger.warning("Could not record Groq usage metrics (HTTP %s)", response.status_code)
        except httpx.HTTPError:
            logger.warning("Could not reach shared usage metrics endpoint")
