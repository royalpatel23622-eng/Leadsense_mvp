"""Engine/session management (SQLite). `configure()` can be re-pointed at another DB (tests)."""
from __future__ import annotations

from contextlib import contextmanager
from pathlib import Path

from sqlalchemy import create_engine, event
from sqlalchemy import inspect, text
from sqlalchemy.orm import Session, sessionmaker

from app.database.models import Base

_engine = None
_Session: sessionmaker | None = None


def configure(url: str, create_schema: bool = True):
    global _engine, _Session
    if url.startswith("sqlite:///") and not url.startswith("sqlite:///:memory:"):
        Path(url.replace("sqlite:///", "", 1)).parent.mkdir(parents=True, exist_ok=True)
    kwargs = {"connect_args": {"check_same_thread": False}} if url.startswith("sqlite") else {}
    if url.startswith("postgresql://"):
        url = url.replace("postgresql://", "postgresql+psycopg://", 1)
    _engine = create_engine(url, **kwargs)
    if url.startswith("sqlite"):
        @event.listens_for(_engine, "connect")
        def _pragmas(dbapi_conn, _):  # noqa: ANN001
            cur = dbapi_conn.cursor()
            cur.execute("PRAGMA foreign_keys=ON")
            cur.execute("PRAGMA journal_mode=WAL")
            cur.execute("PRAGMA busy_timeout=5000")
            cur.close()
    _Session = sessionmaker(bind=_engine, expire_on_commit=False)
    if create_schema:
        Base.metadata.create_all(_engine)
    else:
        required = {"websignal_scans", "websignal_websites", "websignal_pages", "websignal_signals", "websignal_opportunities", "websignal_ai_analyses", "websignal_scan_logs", "websignal_schema_migrations"}
        present = set(inspect(_engine).get_table_names())
        if not required.issubset(present):
            missing = ", ".join(sorted(required - present))
            raise RuntimeError(f"WebSignal database schema is missing ({missing}). Run `python -m app.migrate` before starting the service.")
        with _engine.connect() as connection:
            version = connection.execute(text("SELECT max(version) FROM websignal_schema_migrations")).scalar()
        if version != 1:
            raise RuntimeError("WebSignal database migration version 1 is required. Run `python -m app.migrate` before starting the service.")
    return _engine


@contextmanager
def session_scope():
    if _Session is None:
        raise RuntimeError("Database not configured")
    s: Session = _Session()
    try:
        yield s
        s.commit()
    except Exception:
        s.rollback()
        raise
    finally:
        s.close()


def get_db():
    """FastAPI dependency."""
    with session_scope() as s:
        yield s
