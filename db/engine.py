"""
Database engine, session factory, and core utilities.
"""

import asyncio
import hashlib
import hmac
import uuid
from sqlalchemy import event, inspect, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine, async_sessionmaker
from sqlalchemy.orm import declarative_base

from config import get_settings
from logger import app_logger

settings = get_settings()

# SQLite with aiosqlite uses StaticPool and does not accept pool_size/max_overflow/
# pool_timeout. Only connect_args is valid: timeout sets how long SQLite waits
# (in seconds) when the DB is locked before raising OperationalError.
_is_sqlite = "sqlite" in settings.database_url


def postgres_engine_options(database_url: str) -> tuple[str, dict]:
    """The URL and engine options for hosted PostgreSQL (Neon).

    * Idle connections are closed by the host (Neon's free plan suspends after
      ~5 min), so pooled connections are checked before use and replaced after 5 min.
    * asyncpg has no query timeout by default: a query on a connection Neon dropped
      without closing would hang until Cloud Run kills the request at 60 s, holding
      a pool slot. connect 15 s (a suspended compute wakes in a few seconds),
      queries 20 s, and a 10 s wait for a free pooled connection.
    * Neon's `-pooler` host is PgBouncer in transaction mode, where asyncpg's
      cached prepared statements can collide between clients. The direct host is
      the supported setup (README); with a pooler URL the caches are turned off and
      statements get unique names, and a warning says to use the direct host.
    """
    connect_args: dict = {"timeout": 15, "command_timeout": 20}
    url = make_url(database_url)
    if "-pooler" in (url.host or ""):
        app_logger.warning(
            "DATABASE_URL uses Neon's -pooler host; use the direct host. "
            "Prepared-statement caching is off for this connection"
        )
        url = url.update_query_dict({"prepared_statement_cache_size": "0"})
        connect_args.update(
            statement_cache_size=0,
            prepared_statement_name_func=lambda: f"__asyncpg_{uuid.uuid4()}__",
        )
    return url.render_as_string(hide_password=False), dict(
        pool_size=5, max_overflow=10, pool_timeout=10, pool_pre_ping=True, pool_recycle=300,
        connect_args=connect_args,
    )


if _is_sqlite:
    _url, _engine_kwargs = settings.database_url, dict(connect_args={"timeout": 10})
else:
    _url, _engine_kwargs = postgres_engine_options(settings.database_url)

engine = create_async_engine(
    _url,
    echo=settings.debug,
    future=True,
    **_engine_kwargs,
)

if _is_sqlite:
    @event.listens_for(engine.sync_engine, "connect")
    def _sqlite_pragmas(dbapi_connection, _record) -> None:
        # synchronous is per connection (journal_mode=WAL persists in the file),
        # so it is set on every pooled connection, not just the startup one
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.close()


AsyncSessionLocal = async_sessionmaker(
    engine,
    class_=AsyncSession,
    expire_on_commit=False,
)

Base = declarative_base()


# Columns added to existing tables after their first release: (table, column, DDL type).
# Must be nullable (or have a server default) so ALTER TABLE succeeds on populated tables.
_ADDED_COLUMNS: tuple[tuple[str, str, str], ...] = (
    ("analytics", "key_type", "VARCHAR(20)"),
)


def _missing_columns(sync_conn) -> list[tuple[str, str, str]]:
    inspector = inspect(sync_conn)
    existing = {
        table: {c["name"] for c in inspector.get_columns(table)}
        for table in {t for t, _, _ in _ADDED_COLUMNS}
        if inspector.has_table(table)
    }
    return [(t, c, ddl) for t, c, ddl in _ADDED_COLUMNS if t in existing and c not in existing[t]]


async def init_db():
    """Initialize database tables. Models are imported here to ensure they are
    registered with Base before create_all runs."""
    from . import models  # noqa: F401 — registers Feedback and Analytics with Base

    async with engine.begin() as conn:
        if _is_sqlite:
            # WAL: concurrent readers + one writer, and it persists in the DB file.
            # synchronous=NORMAL (safe with WAL) is set per connection above.
            await conn.execute(text("PRAGMA journal_mode=WAL"))
        await conn.run_sync(Base.metadata.create_all)
        # create_all adds missing tables but not columns to existing ones. Inspect
        # first instead of attempting the ALTER and swallowing the error: on
        # PostgreSQL a failed statement aborts the whole startup transaction.
        missing = await conn.run_sync(_missing_columns)
        for table, column, ddl_type in missing:
            await conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {ddl_type}"))
            app_logger.info(f"Migration: added {table}.{column}")
    if settings.environment == "production" and _is_sqlite:
        app_logger.warning(
            "DATABASE_URL is SQLite: feedback, analytics and daily quotas are lost whenever "
            "the container filesystem resets (every deploy, on hosts without a persistent disk)"
        )
    if settings.environment == "production" and not settings.ip_hash_salt:
        app_logger.warning("IP_HASH_SALT is not set — stored IP hashes are reversible")
    app_logger.info("Database initialized successfully")


async def init_db_with_retry(attempts: int = 3, first_delay: float = 1.0, init=None, sleep=asyncio.sleep):
    """init_db, retried: with Cloud Run scaled to zero, a container can start while
    Neon is still waking up, and a reset first handshake would otherwise fail the
    whole startup. Waits 1 s, then 2 s; the last failure is raised."""
    init = init or init_db
    for attempt in range(1, attempts + 1):
        try:
            return await init()
        except Exception as e:
            if attempt == attempts:
                raise
            delay = first_delay * 2 ** (attempt - 1)
            app_logger.warning(f"Database not ready ({type(e).__name__}: {e}); retrying in {delay:.0f}s")
            await sleep(delay)


async def get_db():
    """FastAPI dependency: yields an async database session."""
    async with AsyncSessionLocal() as session:
        try:
            yield session
        finally:
            await session.close()


def hash_ip(ip: str) -> str:
    """Hash an IP address for privacy-preserving storage.

    With IP_HASH_SALT set this is HMAC-SHA256 keyed by the salt, which can't be
    reversed by enumerating the IPv4 space. Without it, falls back to plain SHA-256
    (reversible — set the salt in production).
    """
    if settings.ip_hash_salt:
        return hmac.new(settings.ip_hash_salt.encode(), ip.encode(), hashlib.sha256).hexdigest()
    return hashlib.sha256(ip.encode()).hexdigest()
