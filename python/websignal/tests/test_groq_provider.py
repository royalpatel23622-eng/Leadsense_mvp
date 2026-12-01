import json

import pytest

from app.ai.groq import GroqProvider
from app.ai.service import get_provider


class FakeResponse:
    status_code = 200
    headers = {}

    def __init__(self, data):
        self.data = data

    def raise_for_status(self):
        return None

    def json(self):
        return self.data


class FakeClient:
    def __init__(self, **kwargs):
        self.kwargs = kwargs
        self.post_args = None

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return None

    async def get(self, url, **kwargs):
        return FakeResponse({"data": [{"id": "model-test"}]})

    async def post(self, url, **kwargs):
        self.post_args = (url, kwargs)
        return FakeResponse({"choices": [{"message": {"content": '{"ok":true}'}}]})


@pytest.mark.asyncio
async def test_groq_provider_uses_server_key_and_strict_json_schema(monkeypatch, make_settings):
    clients = []

    def fake_client(**kwargs):
        client = FakeClient(**kwargs)
        clients.append(client)
        return client

    monkeypatch.setattr("app.ai.groq.httpx.AsyncClient", fake_client)
    settings = make_settings(ai_provider="groq", groq_api_key="server-secret", groq_model="model-test")
    provider = get_provider(settings)
    assert isinstance(provider, GroqProvider)
    assert (await provider.status()).ready
    output = await provider.generate_json("system", "user", {"type": "object", "properties": {"ok": {"type": "boolean"}}})
    assert json.loads(output) == {"ok": True}
    url, request = clients[-1].post_args
    assert url.endswith("/chat/completions")
    assert request["headers"]["Authorization"] == "Bearer server-secret"
    assert request["json"]["response_format"]["json_schema"]["strict"] is True


@pytest.mark.asyncio
async def test_groq_provider_without_key_is_not_ready(make_settings):
    provider = GroqProvider(make_settings(ai_provider="groq", groq_api_key=""))
    status = await provider.status()
    assert not status.configured and not status.ready
    assert "GROQ_API_KEY" in status.message
