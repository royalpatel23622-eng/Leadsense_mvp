"""Apply the baseline WebSignal schema explicitly before production startup.

Run from python/websignal with `python -m app.migrate`. Production web startup
only checks the version marker and never creates or mutates tables.
"""
from sqlalchemy import Column, Integer, MetaData, Table, select, text

from app.config import get_settings
from app.database import session
from app.database.models import Base

VERSION = 1
TABLES = (
    "websignal_websites", "websignal_scans", "websignal_pages", "websignal_signals",
    "websignal_opportunities", "websignal_ai_analyses", "websignal_scan_logs",
    "websignal_schema_migrations",
)


def migrate() -> None:
    engine = session.configure(get_settings().database_url, create_schema=True)
    metadata = MetaData()
    marker = Table("websignal_schema_migrations", metadata,
                   Column("version", Integer, primary_key=True))
    metadata.create_all(engine, tables=[marker])
    with engine.begin() as connection:
        existing = connection.execute(select(marker.c.version).where(marker.c.version == VERSION)).first()
        if existing:
            return
        Base.metadata.create_all(engine)
        connection.execute(marker.insert().values(version=VERSION))
        if engine.dialect.name == "postgresql":
            # Supabase exposes the public schema through PostgREST. Keep these
            # service-only records unreachable to browser API roles even if a
            # project has permissive default table grants.
            roles = {row[0] for row in connection.execute(text("SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')"))}
            if roles:
                for name in TABLES:
                    connection.execute(text(f'ALTER TABLE "{name}" ENABLE ROW LEVEL SECURITY'))
                    for role in roles:
                        connection.execute(text(f'REVOKE ALL ON TABLE "{name}" FROM "{role}"'))
    print(f"Applied WebSignal schema version {VERSION}.")


if __name__ == "__main__":
    migrate()
