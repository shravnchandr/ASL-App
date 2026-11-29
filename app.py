"""FastAPI entry point — middleware, routers, static serving, and pipeline init."""

import asyncio
import mimetypes
import os
import re
from contextlib import asynccontextmanager
from functools import lru_cache
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

from config import get_settings
from logger import app_logger
from deps import limiter
from db import init_db_with_retry, engine, retention_loop
from cache import init_redis, close_redis
from middleware import add_security_headers, analytics_tracking_middleware
from middleware import pending_analytics as _pending_analytics
from routes import translate_router, feedback_router, admin_router

# One import path for the pipeline package: routes/translate.py also imports
# python_code.asl, and a second name ("asl") would load every module twice
from python_code.asl import build_asl_graph

settings = get_settings()

# The slim image has no system MIME table that knows .md, so the phrase model's
# ATTRIBUTION.md (linked from the camera page, required by its CC BY licence) was
# served as application/octet-stream and downloaded instead of shown
mimetypes.add_type("text/plain", ".md")


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Startup: init database, Redis cache, and the ASL pipeline. Shutdown: close them."""
    app_logger.info(f"Starting {settings.app_name} in {settings.environment} mode")
    # Retried: a container started by a request may find Neon still waking up
    await init_db_with_retry()
    retention_task = asyncio.create_task(retention_loop(settings.analytics_retention_days))
    await init_redis()
    # Anonymous requests use the shared key when configured (see routes/translate.py),
    # so the pipeline's shared client is built around that key
    app.state.asl_graph = build_asl_graph(
        settings.shared_api_key or settings.google_api_key or None, settings.model_name,
        time_budget_s=settings.translate_timeout_seconds,
        fallback_models=settings.model_fallbacks,
    )
    app_logger.info(f"ASL pipeline initialized (models={[settings.model_name, *settings.model_fallbacks]})")
    yield
    retention_task.cancel()
    # Let pending analytics writes finish before the engine goes away
    if _pending_analytics:
        await asyncio.wait(list(_pending_analytics), timeout=5)
    await asyncio.gather(retention_task, return_exceptions=True)
    # Closing the client can block on its HTTP connections
    await asyncio.to_thread(app.state.asl_graph.close)
    await close_redis()
    await engine.dispose()
    app_logger.info("Shutting down application")


app = FastAPI(
    title=settings.app_name,
    description="Translate English phrases to ASL sign descriptions with feedback collection",
    version="1.0.0",
    lifespan=lifespan,
)

app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    # Let cross-origin frontends read quota/backoff info on 429s and successes
    expose_headers=[
        "Retry-After",
        "X-RateLimit-Limit",
        "X-RateLimit-Remaining",
        "X-RateLimit-Reset",
        "X-RateLimit-Scope",
    ],
)

# Registered in reverse order: add_security_headers runs first (outermost wrapper)
app.middleware("http")(analytics_tracking_middleware)
app.middleware("http")(add_security_headers)


@app.get("/health")
async def health_check():
    return {
        "status": "healthy",
        "environment": settings.environment,
        "app_name": settings.app_name,
    }


app.include_router(translate_router, prefix=settings.api_prefix)
app.include_router(feedback_router, prefix=settings.api_prefix)
app.include_router(admin_router, prefix=settings.api_prefix)


# Top-level directories whose missing paths must 404 rather than fall back to
# index.html — the service worker caches these as data, so an HTML 200 would be
# cached as JSON — plus the API and build assets, which are never SPA routes.
_NO_SPA_FALLBACK = frozenset({"sign-data", "models", "api", "assets"})


# The app page and the service worker must be re-checked on every visit: a stale
# index.html points at hashed chunks a new deploy removed. Without a header,
# browsers may cache them heuristically (they have Last-Modified)
NO_CACHE = {"Cache-Control": "no-cache"}
_ALWAYS_REVALIDATE = frozenset({"index.html", "sw.js"})


def spa_cache_headers(file_path: Path, static_root: Path) -> dict:
    """Cache-Control for a file served by the SPA routes (not /assets)."""
    rel = file_path.resolve().relative_to(static_root.resolve())
    return NO_CACHE if len(rel.parts) == 1 and rel.name in _ALWAYS_REVALIDATE else {}


# The app's pages (src/App.tsx routes) and the address each is known by. Any other
# path gets 404.html with a 404 status: answering 200 with the app shell made every
# mistyped link look like a real page ("soft 404") to search engines.
SPA_ROUTES = {
    "": "/",
    "translate": "/translate",
    "dictionary": "/dictionary",
    "signs": "/dictionary",  # an alias: the same page
    "learn": "/learn",
    "camera": "/camera",
    "onboarding": "/onboarding",
    "admin": "/admin",
}
_CANONICAL_RE = re.compile(r'(<link rel="canonical" href=")([^"]*)(")')
_OG_URL_RE = re.compile(r'(<meta property="og:url" content=")([^"]*)(")')


def app_page_html(index_html: str, route: str) -> str:
    """index.html with the canonical link and og:url pointing at this page.

    index.html carries the home page's address (the live site). Every page is the
    same file, so without this a crawler reading the HTML (not running the app) saw
    /translate, /dictionary… all claim to be the home page; Google also advises
    against changing a canonical from the value in the original HTML. Layout's
    useCanonicalUrl keeps them right during in-app navigation.
    """
    match = _CANONICAL_RE.search(index_html)
    if not match:
        return index_html
    page_url = match.group(2).rstrip("/") + route
    html = _CANONICAL_RE.sub(lambda m: m.group(1) + page_url + m.group(3), index_html, count=1)
    return _OG_URL_RE.sub(lambda m: m.group(1) + page_url + m.group(3), html, count=1)


@lru_cache(maxsize=32)
def _app_page(index_path: str, mtime_ns: int, route: str) -> str:
    return app_page_html(Path(index_path).read_text(encoding="utf-8"), route)


def spa_page_response(static_root: Path, full_path: str):
    """The page for a client-side route (its own canonical), or 404.html with a 404."""
    route = SPA_ROUTES.get(full_path.strip("/"))
    if route is None:
        not_found = static_root / "404.html"
        if not_found.is_file():
            return FileResponse(not_found, status_code=404, headers=NO_CACHE)
        raise HTTPException(status_code=404, detail="Not found")
    index = static_root / "index.html"
    html = _app_page(str(index), index.stat().st_mtime_ns, route)
    return HTMLResponse(html, headers=NO_CACHE)


class ImmutableStaticFiles(StaticFiles):
    """Vite's /assets files have content hashes in their names, so a URL never
    changes content: cache for a year without revalidating (the ONNX runtime
    .wasm alone is ~15 MB)."""

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        if response.status_code == 200:
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


def resolve_spa_path(static_root: Path, full_path: str) -> Optional[Path]:
    """Map a request path to a file to serve from static_root.

    Returns the file, index.html for client-side routes, or None for a 404.
    The path param is already percent-decoded, so "..%2f" arrives as "../" —
    resolving and checking containment keeps requests inside static_root.
    """
    root = static_root.resolve()
    file_path = (root / full_path).resolve()
    if not file_path.is_relative_to(root):
        return None
    if file_path.is_file():
        return file_path
    # Checked on the resolved path: "./sign-data/x.json" and a bare "sign-data" too
    parts = file_path.relative_to(root).parts
    if parts and parts[0] in _NO_SPA_FALLBACK:
        return None
    return root / "index.html"


if settings.environment == "production":
    static_path = os.path.join(os.path.dirname(__file__), "dist")
    if os.path.exists(static_path):
        app.mount(
            "/assets",
            ImmutableStaticFiles(directory=os.path.join(static_path, "assets")),
            name="assets",
        )

        @app.get("/")
        async def serve_frontend():
            return spa_page_response(Path(static_path), "")

        _api_prefix = settings.api_prefix.strip("/") + "/"
        _static_root = Path(static_path)

        @app.get("/{full_path:path}")
        async def serve_spa(full_path: str):
            if full_path.startswith(_api_prefix) or full_path.startswith("assets/"):
                raise HTTPException(status_code=404, detail="Not found")
            file_path = resolve_spa_path(_static_root, full_path)
            if file_path is None:
                raise HTTPException(status_code=404, detail="Not found")
            if file_path.is_file() and file_path != (_static_root / "index.html").resolve():
                return FileResponse(file_path, headers=spa_cache_headers(file_path, _static_root))
            # Not a file (or index.html asked for by name): an app page, or the 404 page
            return spa_page_response(_static_root, "" if full_path == "index.html" else full_path)


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    app_logger.exception(f"Unhandled exception: {exc}")
    return JSONResponse(status_code=500, content={"detail": "Internal server error"})


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app:app",
        host=settings.host,
        port=settings.port,
        reload=settings.debug,
        log_level=settings.log_level.lower(),
    )
