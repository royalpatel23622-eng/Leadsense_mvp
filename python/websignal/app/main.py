"""FastAPI application factory."""
from __future__ import annotations

import logging
import asyncio
import hmac
import re
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.api.routes import scans, system
from app.config import Settings, get_settings
from app.database import session
from app.services.scan_service import ScanService

BASE = Path(__file__).resolve().parent
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


def create_app(settings: Settings | None = None, ai_provider=None) -> FastAPI:
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if settings.environment == "production":
            if not settings.internal_token:
                raise RuntimeError("WEBSIGNAL_INTERNAL_TOKEN must be configured in production.")
            if not settings.database_url.startswith(("postgresql://", "postgresql+psycopg://")):
                raise RuntimeError("Set DATABASE_URL to a PostgreSQL connection string for production; local SQLite is not durable.")
            if settings.allow_private_networks:
                raise RuntimeError("ALLOW_PRIVATE_NETWORKS must remain false in production.")
            if settings.use_browser:
                raise RuntimeError("Browser analysis is disabled in production until an isolated egress proxy is configured.")
        session.configure(settings.database_url, create_schema=settings.environment != "production")
        if settings.environment != "production":
            app.state.scans.mark_interrupted()
            app.state.worker_stop = None
            app.state.worker_task = None
        else:
            from app.worker import run_worker
            app.state.worker_stop = asyncio.Event()
            app.state.worker_task = asyncio.create_task(run_worker(app, app.state.worker_stop))
        yield
        if app.state.worker_stop:
            app.state.worker_stop.set()
            await app.state.worker_task
        await app.state.scans.wait_all()

    app = FastAPI(title="WebSignal Intelligence", version="1.1.0", lifespan=lifespan)
    app.state.settings = settings
    app.state.scans = ScanService(settings, ai_provider=ai_provider)

    @app.middleware("http")
    async def internal_service_boundary(request, call_next):
        if request.url.path == "/api/health":
            return await call_next(request)
        token = settings.internal_token
        supplied = request.headers.get("authorization", "")
        expected = f"Bearer {token}"
        if token:
            if not hmac.compare_digest(supplied, expected):
                from fastapi.responses import JSONResponse
                return JSONResponse({"detail": "Not found"}, status_code=404)
            owner_id = request.headers.get("x-leadsense-user-id", "")
            if not re.fullmatch(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}", owner_id):
                from fastapi.responses import JSONResponse
                return JSONResponse({"detail": "Not found"}, status_code=404)
            request.state.owner_id = owner_id.lower()
        elif settings.environment == "production":
            from fastapi.responses import JSONResponse
            return JSONResponse({"detail": "Not found"}, status_code=404)
        else:
            # Local development is single-workspace unless a developer opts in to a test actor.
            request.state.owner_id = request.headers.get("x-leadsense-user-id", "00000000-0000-4000-8000-000000000001")
        return await call_next(request)
    app.include_router(scans.router)
    app.include_router(system.router)
    app.mount("/static", StaticFiles(directory=BASE / "static"), name="static")

    @app.get("/", include_in_schema=False)
    def index():
        return FileResponse(BASE / "templates" / "index.html", headers={"Cache-Control": "no-store"})

    return app


app = create_app()
