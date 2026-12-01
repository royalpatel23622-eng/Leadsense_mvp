"""PostgreSQL-backed scan queue with row locks and expiring worker leases."""
from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import or_, select

from app.database.models import Scan
from app.database.session import session_scope

logger = logging.getLogger("websignal.worker")
MAX_ATTEMPTS = 3
LEASE_SECONDS = 90


def _now():
    return datetime.now(timezone.utc)


def claim_one() -> tuple[str, int, str] | None:
    """Atomically claim a queued scan or recover a job whose worker lease expired."""
    with session_scope() as db:
        row = db.scalar(
            select(Scan)
            .where(
                Scan.cancel_requested.is_(False),
                or_(
                    Scan.status == "queued",
                    (Scan.status == "running") & (or_(Scan.lease_expires_at.is_(None), Scan.lease_expires_at < _now())),
                ),
            )
            .order_by(Scan.created_at)
            .with_for_update(skip_locked=True)
            .limit(1)
        )
        if row is None:
            return None
        if row.attempts >= MAX_ATTEMPTS:
            row.status, row.stage, row.progress = "failed", "failed", 100
            row.finished_at = _now()
            row.error, row.status_message = "Scan stopped after repeated worker interruptions.", "Scan could not finish"
            row.lease_token = row.lease_expires_at = None
            return None
        token = str(uuid.uuid4())
        row.status, row.stage = "running", "starting"
        row.progress, row.started_at = 2, _now()
        row.lease_token, row.lease_expires_at = token, _now() + timedelta(seconds=LEASE_SECONDS)
        row.attempts += 1
        return row.id, row.max_pages, token


async def _heartbeat(scan_id: str, token: str, task: asyncio.Task, stop: asyncio.Event) -> None:
    while not stop.is_set() and not task.done():
        try:
            await asyncio.wait_for(stop.wait(), timeout=20)
            break
        except asyncio.TimeoutError:
            pass
        with session_scope() as db:
            row = db.get(Scan, scan_id)
            if row is None or row.lease_token != token:
                task.cancel()
                return
            if row.cancel_requested:
                task.cancel()
                return
            row.lease_expires_at = _now() + timedelta(seconds=LEASE_SECONDS)


async def run_worker(app, stop: asyncio.Event) -> None:
    """Consume durable work; PostgreSQL SKIP LOCKED allows safe multi-instance scaling."""
    active: dict[str, tuple[asyncio.Task, asyncio.Task]] = {}
    service = app.state.scans
    try:
        while not stop.is_set():
            for scan_id, (task, heartbeat) in list(active.items()):
                if task.done():
                    await asyncio.gather(task, heartbeat, return_exceptions=True)
                    active.pop(scan_id, None)
            if len(active) < app.state.settings.max_concurrent_scans:
                claimed = claim_one()
                if claimed:
                    scan_id, max_pages, token = claimed
                    task = service.start(scan_id, max_pages)
                    heartbeat = asyncio.create_task(_heartbeat(scan_id, token, task, stop))
                    active[scan_id] = (task, heartbeat)
                    continue
            try:
                await asyncio.wait_for(stop.wait(), timeout=0.75)
            except asyncio.TimeoutError:
                continue
    finally:
        if active:
            await asyncio.gather(*(task for task, _ in active.values()), return_exceptions=True)
            await asyncio.gather(*(heartbeat for _, heartbeat in active.values()), return_exceptions=True)
