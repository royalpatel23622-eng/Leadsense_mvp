from fastapi.testclient import TestClient

from app.ai.groq import current_owner_id
from app.ai.service import AIResult
from app.database.models import Scan, Website
from app.database.session import session_scope
from app.main import create_app
from app.worker import claim_one


OWNER_A = "11111111-1111-4111-8111-111111111111"
OWNER_B = "22222222-2222-4222-8222-222222222222"
TOKEN = "test-internal-token"


def headers(owner):
    return {"Authorization": f"Bearer {TOKEN}", "X-LeadSense-User-Id": owner}


def test_internal_token_and_owner_scope_protect_scan_records(make_settings):
    app = create_app(make_settings(internal_token=TOKEN))
    with TestClient(app) as client:
        with session_scope() as db:
            site = Website(domain="owned.example", base_url="https://owned.example")
            db.add(site)
            db.flush()
            db.add(Scan(id="11111111-1111-4111-8111-111111111112", website_id=site.id, owner_id=OWNER_A,
                        url="https://owned.example", status="completed"))
        scan_url = "/api/scans/11111111-1111-4111-8111-111111111112"
        assert client.get(scan_url).status_code == 404
        assert client.get(scan_url, headers=headers(OWNER_B)).status_code == 404
        assert client.get(scan_url, headers=headers(OWNER_A)).status_code == 200
        assert client.get("/", headers=headers(OWNER_A)).status_code == 200


def test_health_is_public_but_production_api_requires_internal_token(make_settings):
    app = create_app(make_settings(internal_token="", environment="production"))
    # Exercise middleware without starting a production database connection.
    from fastapi.testclient import TestClient
    client = TestClient(app)
    assert client.get("/api/health").status_code == 200
    assert client.get("/").status_code == 404
    assert client.get("/api/ai/status").status_code == 404


def test_public_service_rejects_malformed_or_missing_owner_identity(make_settings):
    app = create_app(make_settings(internal_token=TOKEN))
    with TestClient(app) as client:
        assert client.get("/api/scans", headers={"Authorization": f"Bearer {TOKEN}", "X-LeadSense-User-Id": "a" * 36}).status_code == 404
        assert client.get("/api/scans", headers={"Authorization": f"Bearer {TOKEN}"}).status_code == 404


def test_manual_ai_rerun_uses_scan_owner_for_shared_quota(monkeypatch, make_settings):
    seen_owners = []

    async def fake_analysis(_settings, _report, _provider):
        seen_owners.append(current_owner_id.get())
        return AIResult(status="ok", provider="groq", model="test", analysis={"opportunity_insights": []})

    async def fake_features(_settings, _report, _provider):
        seen_owners.append(current_owner_id.get())
        return {"status": "ok", "provider": "groq", "model": "test", "ideas": [], "warnings": [], "error": None, "duration_ms": 0}

    monkeypatch.setattr("app.services.scan_service.run_ai_analysis", fake_analysis)
    monkeypatch.setattr("app.services.scan_service.run_ai_features", fake_features)
    app = create_app(make_settings(internal_token=TOKEN))
    scan_id = "11111111-1111-4111-8111-111111111112"
    with TestClient(app) as client:
        with session_scope() as db:
            site = Website(domain="ai-owner.example", base_url="https://ai-owner.example")
            db.add(site)
            db.flush()
            db.add(Scan(id=scan_id, website_id=site.id, owner_id=OWNER_A, url=site.base_url,
                        status="completed", report={"opportunities": [], "limitations": [], "feature_suggestions": {"rule_based": [], "ai": None}}))
        response = client.post(f"/api/scans/{scan_id}/ai", headers=headers(OWNER_A))

    assert response.status_code == 200
    assert response.json()["status"] == "ok"
    assert seen_owners == [OWNER_A, OWNER_A]


async def test_per_user_daily_scan_quota_preserves_idempotent_retries(make_settings, servers):
    app = create_app(make_settings(internal_token=TOKEN, max_scans_per_user_per_day=1))
    url = servers["minimal"].base
    with TestClient(app) as client:
        first = await app.state.scans.create_scan(url, 5, OWNER_A, "first-request")
        # A retry returns its existing scan, even after the account reaches its quota.
        retry = await app.state.scans.create_scan(url, 5, OWNER_A, "first-request")
        assert retry.id == first.id
        blocked = client.post("/api/scans", headers=headers(OWNER_A), json={"url": url, "max_pages": 5, "idempotency_key": "second-request"})
        assert blocked.status_code == 429
        assert blocked.headers["retry-after"] == "86400"
        # The quota belongs to the verified account, not the website or another account.
        allowed_for_other_user = client.post("/api/scans", headers=headers(OWNER_B), json={"url": url, "max_pages": 5, "idempotency_key": "other-user"})
        assert allowed_for_other_user.status_code == 202


def test_scan_queue_uses_database_leases_and_recovers_expired_claims(make_settings):
    from datetime import datetime, timedelta, timezone
    app = create_app(make_settings())
    with TestClient(app):
        with session_scope() as db:
            website = Website(domain="queue.example", base_url="https://queue.example")
            db.add(website)
            db.flush()
            db.add(Scan(id="33333333-3333-4333-8333-333333333333", website_id=website.id, owner_id=OWNER_A,
                        url=website.base_url, max_pages=5, status="queued"))
        first = claim_one()
        assert first and first[0] == "33333333-3333-4333-8333-333333333333" and first[1] == 5
        with session_scope() as db:
            row = db.get(Scan, first[0])
            assert row.status == "running" and row.lease_token == first[2] and row.attempts == 1
            row.lease_expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        recovered = claim_one()
        assert recovered and recovered[2] != first[2]
        with session_scope() as db:
            row = db.get(Scan, first[0])
            assert row.attempts == 2 and row.lease_token == recovered[2]
