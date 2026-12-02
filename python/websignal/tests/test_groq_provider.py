import json

import pytest

from app.ai.groq import GroqProvider, _groq_strict_schema
from app.ai.schemas import AIAnalysis, FeatureIdeas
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
    assert request["json"]["response_format"]["json_schema"]["schema"]["required"] == ["ok"]
    assert request["json"]["max_completion_tokens"] == 3000
    assert "max_tokens" not in request["json"]


def test_groq_strict_schemas_mark_every_field_required_and_close_objects():
    for model in (AIAnalysis, FeatureIdeas):
        schema = _groq_strict_schema(model.model_json_schema())

        def check_schema(node):
            assert not {"title", "default", "maxItems", "minItems", "maxLength", "minLength"}.intersection(node)
            if node.get("type") == "object":
                properties = node.get("properties", {})
                assert set(node["required"]) == set(properties)
                assert len(node["required"]) == len(properties)
                assert node["additionalProperties"] is False
            for child in (node.get("properties") or {}).values():
                check_schema(child)
            for child in (node.get("$defs") or {}).values():
                check_schema(child)
            if isinstance(node.get("items"), dict):
                check_schema(node["items"])

        check_schema(schema)


@pytest.mark.asyncio
async def test_groq_provider_without_key_is_not_ready(make_settings):
    provider = GroqProvider(make_settings(ai_provider="groq", groq_api_key=""))
    status = await provider.status()
    assert not status.configured and not status.ready
    assert "GROQ_API_KEY" in status.message
