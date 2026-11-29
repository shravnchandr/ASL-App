"""Cloud Run + Neon hardening: Postgres connection options, startup retry, and
analytics written before the response."""

import asyncio

import pytest
from sqlalchemy.ext.asyncio import create_async_engine

from db.engine import init_db_with_retry, postgres_engine_options

DIRECT = "postgresql+asyncpg://u:p@ep-cool-name-123456.us-east-2.aws.neon.tech/neondb?ssl=require"
POOLER = "postgresql+asyncpg://u:p@ep-cool-name-123456-pooler.us-east-2.aws.neon.tech/neondb?ssl=require"


def _asyncpg_kwargs(url: str, options: dict) -> dict:
    """What SQLAlchemy would hand to asyncpg.connect() (no connection is made)."""
    engine = create_async_engine(url, **options)
    _, kwargs = engine.dialect.create_connect_args(engine.url)
    return {**kwargs, **options["connect_args"]}


class TestPostgresOptions:
    def test_direct_host_has_timeouts_and_keeps_statement_caching(self):
        url, options = postgres_engine_options(DIRECT)
        assert url == DIRECT
        assert options["connect_args"] == {"timeout": 15, "command_timeout": 20}
        assert options["pool_timeout"] == 10 and options["pool_pre_ping"] and options["pool_recycle"] == 300
        kwargs = _asyncpg_kwargs(url, options)
        assert kwargs["ssl"] == "require"
        assert "statement_cache_size" not in kwargs

    def test_pooler_host_turns_statement_caching_off(self, caplog):
        url, options = postgres_engine_options(POOLER)
        assert "prepared_statement_cache_size=0" in url
        args = options["connect_args"]
        assert args["statement_cache_size"] == 0
        # Unique names: PgBouncer may hand the next transaction another server connection
        assert args["prepared_statement_name_func"]() != args["prepared_statement_name_func"]()
        kwargs = _asyncpg_kwargs(url, options)
        assert kwargs["prepared_statement_cache_size"] == 0
        assert kwargs["timeout"] == 15 and kwargs["command_timeout"] == 20


class TestStartupRetry:
    def test_retries_a_waking_database_then_succeeds(self):
        calls, waits = [], []

        async def flaky():
            calls.append(1)
            if len(calls) < 3:
                raise ConnectionResetError("connection reset by peer")
            return "ready"

        async def sleep(s):
            waits.append(s)

        assert asyncio.run(init_db_with_retry(init=flaky, sleep=sleep)) == "ready"
        assert len(calls) == 3
        assert waits == [1.0, 2.0]

    def test_gives_up_after_the_last_attempt(self):
        async def down():
            raise OSError("no route to host")

        async def sleep(_):
            pass

        with pytest.raises(OSError):
            asyncio.run(init_db_with_retry(init=down, sleep=sleep))


class TestAnalyticsBeforeResponse:
    def test_a_fast_write_is_done_before_the_handler_returns(self):
        from routes import translate

        done = []

        async def write():
            await asyncio.sleep(0.01)
            done.append(True)

        async def run():
            await translate._record_now(write, "Test")
            return list(done)

        assert asyncio.run(run()) == [True]

    def test_a_slow_write_never_holds_the_translation(self, monkeypatch):
        from routes import translate
        from middleware import pending_analytics

        monkeypatch.setattr(translate, "ANALYTICS_WAIT_S", 0.05)
        finished = []

        async def slow():
            await asyncio.sleep(0.3)
            finished.append(True)

        async def run():
            loop = asyncio.get_running_loop()
            start = loop.time()
            await translate._record_now(slow, "Test")
            waited = loop.time() - start
            still_pending = len(pending_analytics)
            await asyncio.gather(*pending_analytics)  # what shutdown waits for
            return waited, still_pending

        waited, still_pending = asyncio.run(run())
        assert waited < 0.25
        assert still_pending == 1
        assert finished == [True]  # completed in the background, not cancelled


class TestCacheHeaders:
    def _dist(self, tmp_path):
        (tmp_path / "assets").mkdir()
        (tmp_path / "assets" / "index-abc123.js").write_text("console.log(1)")
        (tmp_path / "index.html").write_text("<!doctype html>")
        (tmp_path / "sw.js").write_text("self.x = 1")
        (tmp_path / "sign-data").mkdir()
        (tmp_path / "sign-data" / "index.html").write_text("not the app page")
        return tmp_path

    def test_app_page_and_service_worker_are_always_revalidated(self, tmp_path):
        from app import spa_cache_headers

        dist = self._dist(tmp_path)
        assert spa_cache_headers(dist / "index.html", dist) == {"Cache-Control": "no-cache"}
        assert spa_cache_headers(dist / "sw.js", dist) == {"Cache-Control": "no-cache"}
        # Only the top-level files: other files keep the default
        assert spa_cache_headers(dist / "sign-data" / "index.html", dist) == {}

    def test_hashed_assets_are_cached_for_a_year(self, tmp_path):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from app import ImmutableStaticFiles

        dist = self._dist(tmp_path)
        app = FastAPI()
        app.mount("/assets", ImmutableStaticFiles(directory=dist / "assets"), name="assets")
        client = TestClient(app)
        ok = client.get("/assets/index-abc123.js")
        assert ok.status_code == 200
        assert ok.headers["cache-control"] == "public, max-age=31536000, immutable"
        missing = client.get("/assets/index-old.js")
        assert missing.status_code == 404
        assert "immutable" not in missing.headers.get("cache-control", "")

    def test_markdown_is_shown_as_text_not_downloaded(self, tmp_path):
        import app  # noqa: F401  (registers the type)
        import mimetypes
        from fastapi import FastAPI
        from fastapi.responses import FileResponse
        from fastapi.testclient import TestClient

        assert mimetypes.guess_type("ATTRIBUTION.md")[0] == "text/plain"
        (tmp_path / "ATTRIBUTION.md").write_text("# Credits")
        web = FastAPI()
        web.get("/a")(lambda: FileResponse(tmp_path / "ATTRIBUTION.md"))
        assert TestClient(web).get("/a").headers["content-type"] == "text/plain; charset=utf-8"
