# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

ASL Dictionary is a full-stack web application that translates English phrases into detailed American Sign Language (ASL) descriptions using Google Gemini AI. The app uses a React TypeScript frontend with a custom calm design system and a FastAPI Python backend with a direct google-genai SDK pipeline for AI workflow orchestration. It also has a learning module with animated signs and two in-browser camera modes: fingerspelling recognition (Letters) and an experimental sign recognition model with a 250-sign vocabulary (Signs).

## Development Commands

### Python Dependencies

`pyproject.toml` is the single source of truth; `uv.lock` pins the full tree. `requirements.txt` (runtime, used by the Docker image) and `requirements-dev.txt` (runtime + test tools, used by CI) are **generated** from the lock: never edit them by hand. After changing dependencies:

```bash
uv lock
uv export --no-dev --no-emit-project --format requirements-txt > requirements.txt
uv export --no-emit-project --format requirements-txt > requirements-dev.txt
```

CI runs `uv lock --check` and diffs both exports, failing on drift. Optional sets: `uv sync --extra semantic` (sentence-transformers for `ENABLE_SEMANTIC_LOOKUP`), `uv sync --group training` (torch, scikit-learn, pandas for `alphabet_translate/` and `python_code/convert_*.py`). Landmark extraction keeps its own Python 3.11 venv (see "Extraction Environment Setup").

### Local Development (Requires TWO terminals)

**Terminal 1 - Backend (FastAPI):**
```bash
python app.py
# Runs on http://localhost:8000
```

**Terminal 2 - Frontend (React + Vite):**
```bash
npm run dev
# Runs on http://localhost:5173 with HMR
```

Access the app at http://localhost:5173 (frontend proxies API calls to backend).

### Building and Deployment

```bash
# Frontend build (TypeScript + Vite)
npm run build
# Output: dist/ directory with optimized production build

# Frontend linting
npm run lint

# Production test (serves both frontend and backend from one process)
ENVIRONMENT=production python app.py
# Access at http://localhost:8000
```

### Docker

```bash
# Development with docker-compose (both services). SQLite lives in the asl-data
# volume (a directory, for WAL's -wal/-shm files); the frontend container has its
# own node_modules volume (the host's has macOS binaries)
docker-compose up

# Production build
docker build -t asl-dictionary .
docker run -p 8000:8000 -e GOOGLE_API_KEY=your_key asl-dictionary
```

### Deployment

The app is **live on Google Cloud Run** at https://asl-app-673053352013.us-central1.run.app (project `asl-app-926344`, service `asl-app`, region `us-central1`, since 29 November 2026), with **Neon Postgres** (AWS `us-east-2`, direct host), both on free tiers until there are real users; the setup steps are in README.md ("Hosting on Cloud Run"). **Every push to `main` deploys automatically** once "Tests and Linting" passes (`.github/workflows/deploy.yml`, set up and first run on 29 November 2026: revision `asl-app-00004-s7l`); `scripts/deploy-cloudrun.sh` remains for deploying by hand. Releases are GitHub releases (`v1.0.0` = the first public deploy): tag when a set of merged PRs is worth announcing (minor for features, patch for fixes), with `gh release create vX.Y.Z --target <deployed commit> --generate-notes`; a release deploys nothing.

- `scripts/deploy-cloudrun.sh` (`PROJECT_ID=... scripts/deploy-cloudrun.sh`): `gcloud run deploy --source .` (Cloud Build builds the Dockerfile; `.gcloudignore` keeps everything git ignores out of the upload, plus `docs/`, `tests/`, `exports/`, root screenshots and test fixtures, which the image never uses), scale to zero, **`--max-instances 1`** (rate limits, admin lockout and the translation cache are per-container memory), secrets `google-api-key`, `database-url`, `admin-password`, `ip-hash-salt` from Secret Manager, and `TRUSTED_PROXY_NETWORKS` with `169.254.0.0/16` and `fe80::/10` added for Cloud Run's front end. Confirmed on the first deploy: requests arrive from `169.254.169.126` and there is no "Ignoring X-Forwarded-For from untrusted peer" warning (if it ever appears, all visitors share one quota). With `IMAGE=<registry path>@sha256:…` it deploys that image instead of building (`--image`); the settings are otherwise the same. A source deploy builds as `BUILD_SERVICE_ACCOUNT` (default `cloud-build@PROJECT_ID.iam.gserviceaccount.com`: Artifact Registry Writer on `cloud-run-source-deploy`, Storage Object Viewer on the `run-sources-…` bucket, Logs Writer), not the default compute account the app runs as, which holds only `secretmanager.secretAccessor`. New organizations don't give the default account roles automatically, so without the build account the build fails with "does not have storage.objects.get access" After a source deploy it runs `scripts/set-registry-cleanup.sh cloud-run-source-deploy` (keep the 2 newest images, delete older ones after a day): the free storage is 0.5 GB and an image is ~0.13 GB compressed. The policy has not run on a live project yet
- `.github/workflows/monitor.yml` (monitoring, free; set up 30 November 2026): every 30 minutes (`7,37 * * * *`) it checks `/health` (retried for a cold start) and the home page, then `gcloud logging read` for `severity>=ERROR` on the asl-app service since the **previous run started** (from the Actions API; at most 6 h back), so a late run leaves no gap and an error is reported once. Cloud Run logs every 5xx request at ERROR, so "busy" 503s count. A failed run is the alert (GitHub emails whoever last changed the schedule). It signs in as `github-monitor@asl-app-926344.iam.gserviceaccount.com` (`roles/logging.viewer` only) through the same provider as deploys, and skips itself until the variable `GCP_MONITOR_SERVICE_ACCOUNT` exists. Chosen over Cloud Monitoring because alerting policies are billed per condition since 2026, against the free-tier rule; uptime checks alone are free but can't email. `/health` touches no database and is not recorded as analytics, so frequent checks don't wake Neon
- `.github/workflows/deploy.yml` (GitHub deploys, optional): on `workflow_run` of "Tests and Linting" **succeeding on a push** to `main` (or by hand), builds the image on an x86-64 runner, pushes `REGION-docker.pkg.dev/PROJECT/asl-app/asl-app:<commit>`, deploys it by digest through `scripts/deploy-cloudrun.sh` (`IMAGE=…`), then checks `/health`. Signs in with Workload Identity Federation (no key in GitHub); the provider only accepts this repository's `refs/heads/main`. Skips itself until the repository variables `GCP_PROJECT_ID`, `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_DEPLOY_SERVICE_ACCOUNT` (and optionally `GCP_REGION`) exist. They must be **repository** variables, not `production` environment ones: the job-level `if:` is evaluated before the job enters its environment; the one-time setup is in README.md ("Deploy from GitHub"). Runs in the `production` environment (add a required reviewer there to approve deploys) and one at a time (`concurrency`, never cancelling a deploy in flight). **Only main's newest commit deploys**: before building, and again before deploying, the job compares its commit with `git ls-remote origin refs/heads/main` and skips (with a summary line) if main has moved on, because two pushes can finish their tests in either order. If the newer commit's tests fail, nothing deploys. Linted with actionlint + shellcheck. Set up on 29 November 2026 (`github-deploy@asl-app-926344.iam.gserviceaccount.com`; pool `github`, provider `asl-app`; images in the `asl-app` repository, kept to two); its first run (workflow_dispatch on main) built, pushed, deployed `asl-app-00004-s7l` by digest and passed the `/health` check
- The Dockerfile's runtime stage installs only `curl` (`--no-install-recommends`, for the health check) and sets `PIP_ONLY_BINARY=:all:`: every runtime package has a prebuilt Linux wheel for Python 3.11 (checked with `pip download --only-binary=:all: --platform manylinux…_x86_64`), so the build fails rather than needing a compiler. Re-check if a dependency is added. The non-root `appuser` owns only `logs/` and `data/`; the code stays root-owned and read-only to it (a `chown -R /app` would duplicate every file into a new ~85 MB layer). For that reason the image sets `DATABASE_URL=sqlite+aiosqlite:////app/data/asl_feedback.db`: the config default (`./asl_feedback.db`, in `/app`) can't be created there, so a bare `docker run` exited at startup. Cloud Run and docker-compose set their own The image is ~530 MB unpacked, ~130 MB compressed (what Artifact Registry stores). `mimetypes.add_type("text/plain", ".md")` in `app.py`: the slim image has no MIME table that knows `.md`, so the phrase model's ATTRIBUTION.md was served as a download
- Analytics on Cloud Run: CPU is throttled once a response is sent, so `/translate` writes its analytics event **before** responding (`_record_now`: waits up to `ANALYTICS_WAIT_S`, 1.5 s, then lets a slow write finish in the background, where shutdown waits for it; a write never fails or holds a translation longer). Page views stay best-effort after the response: they run on the first HTML load, and waiting for a waking Neon would hold the page
- The image listens on `$PORT` (Cloud Run sets it; 8000 otherwise)
- Don't use SQLite on Cloud Run: containers are replaced freely, so the daily quota would reset. `scripts/check_database.py` runs every query the app makes against `DATABASE_URL` and removes its rows; run it against a new database before deploying. It passed against the live Neon database on 29 November 2026

## Architecture Overview

### Request Flow

1. **User Input** → Frontend (React) → `src/services/api/` → axios request
2. **Backend API** → FastAPI (`app.py`) → Rate limiting check → Route handler in `routes/`
3. **AI Processing** → direct google-genai pipeline (`python_code/asl/pipeline.py`)
4. **One Gemini call** → applies the ASL grammar rules (Time-Topic-Comment order, negation and wh-words last, …) to produce the gloss sequence, and describes every sign: a plain-English `simple_description` shown upfront, plus detailed fields (hand shape, location, movement, facial expressions) shown in "More details". Server-side steps then align, verify and fingerspell
5. **Response** → FastAPI → Frontend → Display in SignCard components

### Backend Architecture (Python/FastAPI)

**Entry Point:** `app.py` (~127 lines — slim orchestrator only)
- FastAPI setup, lifespan (database + Redis + pipeline init), middleware registration, router includes, static file serving, uvicorn entry point
- **CRITICAL**: Production mode serves static files from `dist/` directory
  - `/assets/*` mounted BEFORE catch-all route to prevent interception
  - Catch-all `/{full_path:path}` returns `index.html` for SPA routing

**Shared Dependencies:** `deps.py`
- Single `Limiter` instance imported by both `app.py` and all route modules (avoids duplication)
- `get_real_ip()` takes the client IP from the **right** end of `X-Forwarded-For` (every copy of the header, joined in order: a proxy may add its own header rather than extend the client's) (`TRUSTED_PROXY_HOPS` entries from the end, default 1 for a single load balancer). The leftmost entries are client-supplied and spoofable — never use them for rate limiting or quotas. The header is only honoured when the socket peer is in `TRUSTED_PROXY_NETWORKS` (private ranges by default); otherwise, or when the chain is shorter than the hop count or unparseable, the peer address is used. A one-time warning is logged when an untrusted peer sends the header — if that appears behind a real proxy, add the load balancer's range.

**Middleware:** `middleware.py`
- `add_security_headers` — CSP (production only; also `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`, `form-action 'self'`), HSTS (production only), `Referrer-Policy: strict-origin-when-cross-origin`, `X-XSS-Protection: 0`, X-Frame-Options, X-Content-Type-Options. The CSP allows Google Fonts (`fonts.googleapis.com` in `style-src`, `fonts.gstatic.com` in `font-src`); without them production falls back to system fonts. **CSP must include `cdn.jsdelivr.net` in `script-src`, `connect-src`, and `worker-src` for MediaPipe WASM to load, plus `'wasm-unsafe-eval'` in `script-src` and `blob:` in `worker-src`.** Missing any of these directives silently breaks the camera page in production.
- `analytics_tracking_middleware` — records **successful GET navigations only** (no `/api`, `/assets`, `/sign-data`, `/models`, or file paths like `sw.js`) to the Analytics table in the background (best effort on purpose, see "Analytics on Cloud Run"); drops events when 50 writes are already pending (`pending_analytics`, shared with `/translate` and awaited at shutdown). `retention_loop` (started in `app.py` lifespan) deletes analytics older than `ANALYTICS_RETENTION_DAYS` (90) and quota rows older than yesterday
- Both are registered in `app.py` via `app.middleware("http")(fn)`

**Routes:** `routes/` package
- `routes/models.py` — Pydantic request/response models (TranslateRequest, SignResponse, FeedbackRequest, …)
- `routes/translate.py` — `POST /translate` (pipeline invocation, caching, daily quota for server-funded requests), `GET /rate-limit`
- `routes/feedback.py` — `POST /feedback`, `POST /feedback/general`, `GET /feedback/stats`
- `routes/admin.py` — `GET/DELETE /admin/feedback`, `GET /admin/stats`, `GET /admin/analytics/*`
- Included in `app.py` via `app.include_router(router, prefix=settings.api_prefix)`

**Configuration:** `config.py`
- Pydantic BaseSettings for environment-based config
- CORS origins list (add production domain here!)
- Database URL, API keys, logging config
- Cached with `@lru_cache()` for performance

**Database:** `db/` package
- `db/engine.py` — async engine, `AsyncSessionLocal`, `Base`, `init_db`, `get_db`, `hash_ip`
- `db/models.py` — `Feedback` and `Analytics` ORM models
- `db/crud/feedback.py` — `create_feedback`, `get_feedback_stats`, `get_paginated_feedback`, `get_recent_feedback`
- `db/crud/analytics.py` — `create_analytics_event`, `get_unique_users_count`, `check_shared_key_rate_limit`, and all aggregation queries
- IP addresses are hashed for privacy via `hash_ip()` — HMAC-SHA256 keyed by `IP_HASH_SALT` (plain SHA-256 if unset, which is reversible; a warning is logged in production). Two feedback types: "translation" and "general"
- SQLite by default (`PRAGMA synchronous=NORMAL` is set on every pooled connection by a connect hook; WAL is set once and persists). SQLite file: `asl_feedback.db` — on a host without a persistent disk, data resets on each deploy (a warning is logged in production)
- Queries are written to work on both SQLite and PostgreSQL (`func.date()`, `extract`, `ON CONFLICT ... RETURNING`); timestamps are naive UTC (asyncpg rejects aware datetimes for these columns)
- PostgreSQL (`postgres_engine_options` in `db/engine.py`): `pool_pre_ping` and a 300 s `pool_recycle` (Neon's free plan suspends after ~5 min idle and drops connections, which a warm container would otherwise hit); asyncpg `timeout` 15 s to connect and `command_timeout` 20 s per query (its default is no limit, so a dropped connection hung a request until Cloud Run's 60 s); `pool_timeout` 10 s. A Neon `-pooler` URL (PgBouncer in transaction mode) logs a warning and turns asyncpg's prepared-statement caches off with unique statement names; use the direct host. Startup runs `init_db_with_retry` (3 tries, 1 s then 2 s apart): a container started by a request may find Neon still waking. Covered by `tests/test_cloud_run.py`. `create_analytics_event` cuts strings to their column lengths (PostgreSQL rejects longer values; SQLite doesn't check)
- To use PostgreSQL: set `DATABASE_URL` to the host's URL. `Settings.fix_postgres_url` turns `postgres://`/`postgresql://` into `postgresql+asyncpg://` and, because SQLAlchemy passes query parameters to `asyncpg.connect()` as keywords, rewrites `sslmode` to asyncpg's `ssl` and drops `channel_binding` (Neon's strings have both; unconverted, startup fails). Covered by `tests/test_config.py`. With Neon use the direct host, not `-pooler`

**AI Workflow:** `python_code/asl/` package
- `asl/schemas.py` — Pydantic models: `TranslationSchema` (the response schema: `asl_gloss_order`, `signs`, `note`; no provenance field), `GeneratedSignSchema`, `DescriptionSchema` (adds server-set `kb_verified`), `SentenceDescriptionSchema`, `GrammarPlanSchema` (the gloss order in the result state) and `ASLState`
- `asl/knowledge_base.py` — KB loading, exact lookup, optional semantic lookup, `_build_reference_context`, `_extract_fs_glosses`
- `asl/pipeline.py` — `ASLPipeline` with `.invoke()`, `build_asl_graph()` factory. Uses `google-genai` directly (no LangChain/LangGraph) for ~120MB RAM savings on small (512MB) hosts. **One Gemini call per translation** (until November 2026 it was two: a Grammar Agent, then a Translation Agent). `scripts/eval_pipeline.py` measured the single call as accurate as two (31/31 phrases, every check) at half the requests and two to three times faster, which doubles how many translations the free tier serves. Key internals:
  - **`_SYSTEM_PROMPT`**: the 11 grammar rules, gloss conventions and examples, then "YOUR ANSWER": one sign per gloss with word = the gloss, bare glosses are words (the pronoun I points at the chest; letters only with `fs-`), `fs-` glosses fingerspelled, and `simple_description` **always the model's own plain-English rewrite with no handshape letter codes, also for verified signs** (in testing, a prompt that said "copy the verified description exactly" got technical text such as "Flat B handshape" pasted into 9 of 31 beginner descriptions). `_build_reference_context(english)` appends verified descriptions for library signs the input may use. The phrase itself goes in the **user turn** (`English: '…'`), never into the instructions
  - **`_run_translation(english, …)`**: the call (`response_schema=TranslationSchema`, temperature 0), then `_align_signs` and `_postprocess_signs` (below). `_postprocess_signs` also applies the sentence's facial grammar (`_apply_question_markers`). For a single question ending in "?", `_question_kind` decides wh or yes/no from how the English question, or one of its comma-separated clauses, begins (after lead-ins such as "so" or "hello"), never from a wh-word anywhere in the gloss: "Have you decided where to go?" is yes/no. A sign that already **states** the right brows, and not the opposite, is kept. "States" is read clause by clause, and a negated or conditional clause ("never furrow…", "raised if yes/no…") doesn't count. Any other sign's expression becomes the marker (furrowed brows, or raised brows with the head forward) plus its own clauses that don't mention the brows. So "Neutral expression", a contradicting cue and a conditional one are dropped, and mouth, head and mood clauses are kept (FOOD: "…; may show a slight hungry or interested look"). The sign gets `face_from_sentence=True`, and a verified card's badge then says the expression is set for the question, not taken from the reference. Signs are described one at a time, which is why the model, and a verified sign's own entry (72 of 100 start "Neutral"), often left the other signs of "What is your name?" neutral. The prompt states the rule too (also for IF clauses and negation, which are not enforced). Several sentences are left to the model, as the glosses can't be split back into sentences reliably A gloss with no sign triggers **one** corrective call naming the glosses; if one is still missing, the request fails (refunded, never cached). Returns the gloss, the signs, usage, the model that answered, and whether a corrective call was needed
  - **Models and fallback**: `ASLPipeline(model_name, fallback_models=…)` from `Settings.model_name` / `Settings.model_fallbacks` (`MODEL_NAME`, `MODEL_FALLBACKS` as JSON): **`gemini-3.1-flash-lite`, then `gemini-3.5-flash-lite`**. Each Gemini model has its **own free-tier quota** (reported about 15 requests a minute and 500 a day for Flash-Lite; AI Studio's Rate Limit page has the live numbers), so a fallback adds capacity. `_generate_with_fallback`: a 429 (quota) skips to the next model at once; a 5xx or timeout gets one retry, then the next model; the last model keeps the full retry policy. Other errors (400) are never sent to another model. Why these models (November 2026): new keys can no longer use `gemini-2.5-flash`; the full Flash models (3.5–3.8) were overloaded, timing out or out of free quota; both Flash-Lite models passed every check, and 3.1 answered in about 2.4 s on every run while 3.5 ranged from 1.6 s to 9 s under load. Re-run `scripts/eval_pipeline.py` before changing them
  - **Retry logic**: `_gemini_with_retry(fn, *args, _deadline=None, _attempts=3, _retry_quota=True, **kwargs)`: transient errors (`_is_transient`: any `genai.errors.ServerError` (5xx), a 429 `ClientError`, any `httpx.TransportError` such as a timeout, or the old message phrases as a fallback) are retried with jittered exponential backoff (~1–2 s, ~2–4 s); `_retry_quota=False` raises a 429 at once (`_is_quota_exhausted`). Other errors are re-raised immediately. `_deadline` is the request's budget: `ASLPipeline(time_budget_s=TRANSLATE_TIMEOUT_SECONDS)` sets it per `invoke`, and no call starts or retry waits past it, also across fallback models, so a request the route has abandoned (its thread can't be cancelled) stops instead of holding a worker slot
  - **Empty answers**: `_response_json()` turns a blocked or empty response (`response.text` is None) into a `ValueError` naming the finish reason; JSON fences are stripped case-insensitively
  - **Token tracking**: `_usage_counts()` extracts prompt/cached/thinking/output counts; a corrective call's tokens are added (`_merge_usage`). `_PipelineStats` accumulates lifetime totals, fallback answers and corrective calls under `_stats_lock`; `get_stats()` returns a consistent snapshot. A translation uses about 2,250 input and 450 output tokens, no thinking tokens
  - **No explicit context cache** (removed November 2026, was off by default): it is billed hourly, each container start made a new one, and it doesn't combine with per-request instructions
  - **Thread-safe key passing**: `invoke(state, api_key=None)` accepts the key directly; `_make_client(api_key)` uses it per-call. No `os.environ` mutation — concurrent requests with different keys cannot interfere
- `asl/cli.py` — interactive CLI for local testing (`python -m python_code.asl.cli`)
- `scripts/eval_pipeline.py` — runs the production pipeline on 31 phrases against real models and checks every grammar rule, numbers, fingerspelling, verified grounding and description quality automatically (`GOOGLE_API_KEY=… uv run python scripts/eval_pipeline.py [model …]`). Uses ~31 requests of a model's daily quota, so not in CI. Run it before changing the model, the fallbacks or the prompt
- The grammar rules in `_SYSTEM_PROMPT`: TTC structure, function-word omission, negation placement, topicalization, wh-question formation, yes/no questions, conditionals, verb directionality, aspect, classifiers, and **numbers** (years split as 2-digit chunks e.g. `2030 → 20 30`; phone/zip/serial numbers fingerspelled digit-by-digit; quantities and ages use number signs; money uses number + DOLLAR/CENT; never `fs-` on years or plain quantities). The model also identifies proper nouns (`fs-` glosses)
- `ASLPipeline` is built at startup (cheap: no network call) and stored in `app.state.asl_graph`. Shutdown waits up to 5 s for pending analytics writes before disposing the engine
- Invoked via `_run_pipeline()` in `routes/translate.py`: `asyncio.to_thread(asl_graph.invoke, ...)` behind a semaphore (`MAX_CONCURRENT_TRANSLATIONS`, 4) with a total budget (`TRANSLATE_TIMEOUT_SECONDS`, 55 → 503). Identical concurrent server-key requests share one run (custom-key requests never do). At most `MAX_QUEUED_TRANSLATIONS` (16) distinct jobs may wait for a slot (else immediate 503); a job whose callers have all timed out is cancelled before it starts, so abandoned (refunded) requests never reach Gemini. When every model is out of quota the error contains "429" and the route answers 503 "busy" (refunded)
- The pipeline reuses one `genai.Client` for the server key (closed on shutdown); custom-key clients are created per request and closed. Each HTTP call has a 25s timeout
- **Modifying the prompt**: edit `_SYSTEM_PROMPT` (rules and answer format) in `asl/pipeline.py`, and `_build_reference_context` in `asl/knowledge_base.py` (the verified block). Then run `scripts/eval_pipeline.py`; changing pipeline files also changes `pipeline_revision()`, so cached answers from the old prompt are not served

**Sign Knowledge Base:** `python_code/sign_knowledge_base.json`
- Verified hand shape, location, movement, and non-manual marker descriptions for all 100 signs (A-Z, 0-9, 12 months, 52 common signs)
- Sourced from Lifeprint/ASLU (Bill Vicars) and Gallaudet conventions
- Loaded once at module startup into `SIGN_KNOWLEDGE_BASE` dict
- `_build_reference_context(english)` finds library signs the input may use, before any gloss exists: each English word, adjacent pairs joined like a compound (`thank you → THANK-YOU`) and digits (`3 → three`), and appends their verified descriptions to the system prompt (copy the technical fields; the beginner text stays the model's own)
  - **Exact lookup first**: case-insensitive, handles hyphenated compounds (`THANK-YOU → thank_you`) and digit glosses (`3 → three`, 1–10)
  - **Alphabet guard**: Single-letter KB keys (a-z) are collected into `_ALPHABET_KEYS` and **only match `fs-` prefixed glosses** (fingerspelling). A bare "I" (pronoun) or "A" (article) is never looked up (single letters are skipped in `_build_reference_context` and refused by `_exact_kb_entry`), so the model describes the word sign, not the alphabet handshape
  - **Context-awareness**: the prompt states that bare glosses are words, not letters, with the pronoun I as the example (index finger to the chest, not the pinky-up I handshape)
  - **Semantic fallback** (opt-in): if exact match fails, `_semantic_lookup()` uses cosine similarity against embeddings of the KB's word keys (single letters are left out of the index, since a match to one is always discarded) via `all-MiniLM-L6-v2` to suggest synonyms (e.g. `MOM → mother` 0.90, `AUTOMOBILE → car` 0.86; `GLAD → happy` scores 0.57, just under the threshold). Threshold: 0.60. Similarity also pairs opposites and relatives (FATHER ~ mother, NO ~ yes), so semantic matches go in a separate **"POSSIBLY RELATED SIGNS (hints only)"** prompt section, never under "VERIFIED SIGN DESCRIPTIONS"; the threshold has not been re-measured.
  - **Disabled by default** — loading `sentence-transformers` + `numpy` uses ~200MB of RAM, which exceeds a 512MB host. Enable with `ENABLE_SEMANTIC_LOOKUP=true` on plans with >700MB available. Both packages live in the `semantic` extra in `pyproject.toml` (not in the default image): add them with `uv sync --extra semantic` locally, or export with `--extra semantic` for a deploy that enables it.
  - When enabled, `numpy` is imported lazily (inside the `if ENABLE_SEMANTIC_LOOKUP` block), not at module level. Embeddings are computed once at startup from `SIGN_KNOWLEDGE_BASE` keys and held in a numpy array (`_KB_EMBEDDINGS`) — no vector database needed
- Signs not in the knowledge base are described by the model
- **`kb_verified` is server-computed only.** Gemini receives `TranslationSchema` (no provenance field). `_postprocess_signs()` sets `kb_verified=True` only for **exact** KB matches and overwrites `hand_shape`/`location`/`movement`/`non_manual_markers` with the KB entry; `simple_description` stays model-written. Semantic matches are prompt hints only and are never marked verified. The same step rejects an empty sign list and makes spelling fields consistent: a verified sign is never fingerspelled, and a model-flagged proper noun is spelled from its own word. Before it, `_align_signs()` puts the signs in gloss order (one per gloss; extras dropped, a repeated gloss reuses its sign) and returns **(gloss, sign) pairs**: `_postprocess_signs` decides fingerspelling and KB verification from each sign's own gloss, never from the word the model wrote (so `MAY fs-MAY` keeps the verified month, and `#YES` finds `yes` when the model wrote `YES`). `_fs_characters` folds accents (`JOSÉ → J O S E`); an `fs-` gloss with nothing spellable (another script) is shown as a word, not as empty letters; a gloss with no sign triggers **one** corrective model call, and if it is still missing the request fails (refunded, never cached)

**Logging:** `logger.py` — loguru. `diagnose` (local variable values in tracebacks) must stay off for **every** sink in production, whatever `LOG_FORMAT` is; `tests/test_logging.py` checks this with a synthetic secret. `LOG_FORMAT=json` (set by the deploy script) writes one object per line in Cloud Logging's structured format (`_cloud_logging_sink`: top-level `severity`, `message`, `time`, `logging.googleapis.com/sourceLocation`, with any traceback appended to the message without local values). loguru's own `serialize=True` nests the level under `record.level`, so on the first deploy every entry showed no severity and `severity>=ERROR` filters missed errors. The pipeline's `print()` progress lines stay plain text (severity DEFAULT). Logs go to stdout only unless `LOG_TO_FILE=true` (daily files under `logs/`): Cloud Run collects stdout and its filesystem is in memory

**Caching:** `cache.py`
- Dual-layer caching: Redis (when available) + in-memory LRU fallback
- `_MemoryCache` class: OrderedDict-based LRU with TTL expiry, max 256 entries
- Always writes to memory cache; also writes to Redis if connected
- Reads try memory first, then Redis (with deadline + backoff, see "Caching notes")
- Works without Redis configured
- Cache keys keep the query's case ("May" vs "may") and include `pipeline_revision()`: a hash of the model name, `python_code/asl/*.py` and the knowledge base, so entries from an older pipeline are never served
- `init_redis()` imports `redis.asyncio` lazily — no import error if redis package isn't installed

**Daily free-translation quota:**
- Any request **without** `X-Custom-API-Key` runs on a server-funded key (`SHARED_API_KEY` if set, else `GOOGLE_API_KEY`) and reserves one slot of `SHARED_KEY_DAILY_LIMIT` per hashed IP per UTC day (`try_consume_shared_key_quota`, atomic). Failed or cancelled translations are refunded (`asyncio.CancelledError`, from a client disconnect, is a `BaseException` and has its own refund. A disconnect cancels the request's AnyIO scope (`BaseHTTPMiddleware`), which re-cancels every later await, so `asyncio.shield` is not enough: the refund runs under `anyio.CancelScope(shield=True)` on a **fresh** session, because `get_db` is closing the request's one; `test_disconnect_during_translation_is_refunded` cancels through a real AnyIO scope; `release_shared_key_quota(ip_hash, date)` with the **reservation's** date, so a request straddling UTC midnight never decrements the new day), so only successes count. Cache hits are free
- A daily-limit 429 carries `Retry-After` (seconds to UTC midnight) and `X-RateLimit-Scope: daily`; the frontend shows "Daily limit reached" with an h/m countdown. `RateLimitBanner` refetches `/rate-limit` after every translation via `refreshKey`

**Caching notes:** Redis is optional and never blocks: reads hit memory first; every Redis command has a 0.5s deadline; any failure skips Redis for 30s, then it reconnects lazily. The Redis URL is only ever logged redacted (`_redact_url`).

**Custom API Keys:**
- Users can provide their own Google Gemini API key
- Sent via `X-Custom-API-Key` header from frontend, **on the translate request only** (`customApiKeyHeaders()` in `api/client.ts`) — never set it as an axios default, or it rides along on feedback/admin/status calls. The key modal copy must say the key is sent to the backend
- Passed directly to `ASLPipeline.invoke(state, api_key=...)` — no `os.environ` mutation
- `_make_client(api_key)` uses the provided key; `ASLPipeline(default_api_key)` holds the server key (passed from `settings.google_api_key` in `app.py`, env var fallback for the CLI)
- **Read secrets from `get_settings()`, not `os.environ`** — pydantic-settings loads `.env` into `Settings` but does not export it to `os.environ`

### Frontend Architecture (React/TypeScript)

**Entry Point:** `src/main.tsx` → `src/App.tsx`

**State Management:**
- `src/contexts/AppContext.tsx`: Global app state (search history, custom API key)
- `src/contexts/ThemeContext.tsx`: Theme state (light/dark/high-contrast) and text size, both saved (`asl_theme`, `asl_text_size`). An inline script in `index.html` applies them before the first paint (no light flash for dark-theme users); keep its storage keys and theme names in step with this file
- Local storage for persistence via `src/utils/storage.ts`

**Key Components:**
- `src/components/SearchBar.tsx`: Main search input with URL query param support
- `src/components/SignCard.tsx`: Text-only sign card — word name + "HOW TO DO IT" plain-English description always visible; expandable "More details" shows hand shape tiles, practice links, fingerspell guide, and external links. No per-card animation (animation handled by SentenceAnimator). Its library preview load uses an effect-local cancellation flag, so a late answer for a previous sign never replaces the current one. Hero strip shows a **"Verified"** badge (green, `sign-card__badge--verified`) when `kb_verified=true`, or an **"AI generated"** badge (muted outline, `sign-card__badge--ai`) when `kb_verified` is falsy and the sign is not fingerspelled; fingerspelled signs show neither
- `src/components/SentenceAnimator.tsx`: Loaded animations are kept with the word list they belong to: a new list shows "Loading animations…" and an idle player (never the old list's state, or a false "No sign animations available"), then starts at its first sign with an animation. Plays sign animations in sequence in a sticky right column alongside the sign cards. Always shown for any result (not just multi-sign). **Synced with the sign cards**: every `AnimationStep` carries `signIndex` (its card; a fingerspelled word's letters share one); a card whose sign loaded an animation (reported by `onPlayableSignsChange`, with the list it belongs to) gets a play button on its preview that calls the player's `playSign(index)` handle (and scrolls the player into view on a phone), and `onActiveSignChange` highlights the card being played (`sign-card--active`, `aria-current="step"`). Speed (0.5×/0.75×/1×), Loop and Mirror toggles under the controls (`usePlayerPrefs`). Covered by `SentenceAnimator.sync.test.tsx`. Word chips show progress, skips single-letter non-fingerspelled words. Input is `buildAnimationSteps(result.signs)` (`src/utils/animationSteps.ts`, memoized in DictionaryPage): glosses map to library files via `toSignKey()` (`THANK-YOU → thank_you`, `3 → three`), and fingerspelled words expand to one step per letter/digit
- `src/components/DictionaryPage.tsx`: AI translation page at `/translate`. Landing state shows onboarding callout, quick-try chips, learn progress card, category cards. During a translation, shows `TranslateLoadingView` — a full-screen pipeline progress card (4 steps with shimmer skeleton sign cards and CSS `@keyframes tlShimmer` animation) that replaces the old simple spinner. Results use a two-column grid: sign cards on the left, SentenceAnimator sticky on the right; grammar notes + follow-up suggestions + feedback widget are full-width below the grid. Results cache to `sessionStorage` (`src/utils/resultCache.ts`; `asl_result:v3:<query, whitespace-normalized, case kept>`, `{savedAt, response}`, 1h TTL, shape-validated, all access in try/catch) — checked on every `handleSearch` call before hitting the API. `?q=` is followed on mount **and** on later URL changes (Back/Forward, links) via `lastQueryRef`; share links point at `/translate?q=` (old `/?q=` links redirect). Save PDF builds the document from the typed `TranslateResponse` (`src/utils/pdf.ts`, jsPDF loaded on demand), never from page markup. Results header includes an **AI disclaimer**. The **GlossBar** shows two rows: "English: [original query]" and "ASL order: [gloss tokens]". The results footer includes a **"Practice these signs"** button. The results header has **Edit phrase** (back to the composer with the query in it, cursor at the end) and **New search** (empty composer). Feedback and PDF failures show a toast, never `alert()`. **Error handling**: errors are prefixed by type (`ai_busy:`, `rate_limit:N:`, `network:`, `server:`) so the error card can show a context-aware title, the right hint, and the right actions — auto-retry for transient errors, a live countdown for rate limits (parsed from `Retry-After` header), a "Report this error" button for unexpected failures (calls `submitGeneralFeedback` with the error pre-filled). A **Cancel** button aborts the in-flight request via `AbortController` and clears `?q=` (a reload must not restart it). Every new search, and the bare page, stop the previous search's hint timers and the rate-limit countdown interval (which otherwise re-rendered the page every second for up to a day); a superseded response is never shown; cache hits are added to history; "Try Again" retries any error (server errors included) unless a rate-limit countdown is running. Progressive loading hints appear at 4s/8s/14s to reassure users during backend retries.
- `src/components/SignBrowserPage.tsx`: Sign dictionary browser at `/dictionary` (alias `/signs`). Features: A–Z sidebar jump nav, search bar, category filter tabs (All, A–Z, Numbers, Months, Common, Greetings, Family, Verified only — last three are derived filters, not metadata categories). Cards are grouped by first letter, each with an IntersectionObserver lazy-load for sign data + `SignAnimator`. Only one card plays at a time (`playingSign` state). The "Verified only" filter shows signs where `source !== 'ai_generated'`; Greetings and Family are derived from hardcoded `GREETINGS_SIGNS` / `FAMILY_SIGNS` sets matching Level 3 & 4 sign lists.
- `src/components/FeedbackWidget.tsx`: Rating system (thumbs up/down)
- `src/components/features/`: Feature-specific components (ApiKeyModal, ThemeSwitcher, etc.)

**API Layer:** `src/services/api/` package
- `api/client.ts` — shared axios instance (60s timeout), `setCustomApiKey()`, `customApiKeyHeaders()`, `errorDetail()` (a readable message from FastAPI's `detail`, which is a list for 422s; used by feedback and admin calls). A translate request that hits the 60 s timeout is a `server:` error ("took too long"), not `network:`
- `api/translate.ts` — `translateToASL(text, signal?)`, `getRateLimitStatus`. Errors are thrown with a type prefix: `ai_busy:`, `rate_limit:N:` (N = Retry-After seconds), `network:`, `server:`. Non-string FastAPI `detail` values (e.g. 422 validation arrays) are coerced to a generic message rather than `[object Object]`.
- `api/feedback.ts` — `submitFeedback`, `submitGeneralFeedback`
- `api/admin.ts` — `getAdminFeedback`, `deleteAdminFeedback`, `getAdminStats`, `getAnalyticsOverview`
- `api/index.ts` — barrel re-export
- All API calls go to `/api/*` prefix; dev mode proxied to localhost:8000 via Vite config

**Utilities:**
- `src/utils/storage.ts`: LocalStorage wrapper with SM-2 spaced repetition (search history, favorites, theme, API key, learning progress with `easeFactor`, `interval`, `repetitions`, `nextReview`, and `getSignsDueForReview()`). Also persists active session state via `ActiveSessionData` interface and `saveActiveSession` / `getActiveSession` / `clearActiveSession` — used for mid-session resume. `getActiveSession()` validates structural integrity and sign-name format before returning data.
- `src/utils/signOfTheDay.ts`: Deterministic daily sign picker using date hash
- `src/utils/animationSteps.ts`: the one mapping from a translated sign to the sign library — `buildAnimationSteps`, `signLibraryKey` (card thumbnail and practice links), `practiceKeys` ("Practice these signs"). A bare single-letter gloss that is not fingerspelled (pronoun "I") has **no** library entry (`hasLibraryEntry`)
- `src/utils/accessibility.ts`: Screen reader announcements (one persistent live region per priority, cleared before each message so repeats are spoken) and `trapFocus(container, initialFocus?)` (looks up enabled, visible focusables on every Tab; returns focus to the opener on cleanup)
- `src/hooks/usePlayerPrefs.ts`: one saved playback setting for every sign player (`asl_player_prefs`: `speed` 0.5/0.75/1, `loop`, `mirrored`), shared live through `useSyncExternalStore`. Used by the sentence player, the dictionary grid (one page-wide Speed/Mirror control, not per card), Learn exercises (`PlaybackControls` speeds are `PLAYER_SPEEDS` plus a Mirror toggle; "Replay slowly" changes the speed for that exercise only) and card previews. `SignAnimator`'s `mirrored` (default true) draws the signer as in a mirror, so the learner copies with the same hand; false is the view facing the signer
- `src/hooks/useModal.ts`: shared modal behaviour for `FeedbackModal`, `GeneralFeedbackModal`, `ApiKeyModal`: focus trap, Escape, no page scroll; `onClose` is read through a ref (parents pass inline arrows, which used to re-run the trap and steal focus on every parent render); `canClose: false` (while submitting) ignores Escape, backdrop and close buttons
- `src/utils/print.ts`: Print-optimized layouts. `src/styles/print.css` releases the one-viewport shell (`html, body, #root, .layout, .layout__main` are fixed-height with `overflow: hidden` on screen), or printing stops after page 1
- `src/utils/pdf.ts`: "Save PDF". `splitTextToSize` measures in the **current** font, so the font is set before every measurement; long sign titles are shortened (`fitText`) so they don't run into the provenance label. `src/utils/__tests__/pdf.test.ts` checks every printed line against the margin
- `src/utils/share.ts`: Web Share API integration. `shareContent` returns `'shared' | 'copied' | 'cancelled' | 'failed'` (a refused share falls back to copying) and `outcomeMessage` picks the toast: nothing after the share sheet or a dismissal, "Link copied" after a copy
- `src/utils/toast.ts` + `src/components/Toaster.tsx`: non-blocking messages (`showToast(text, kind)`) instead of `alert()`; announced through the shared live region, above modals (z-index 1100). `src/utils/practice.ts`: `practiceUrl(words)` hands sign keys to Learn and returns `/learn?practice=1` (used by "Practice these signs", a sign card's "Practice this sign" and Sign of the Day)

**Styling:**
- Custom "Calm" design system — warm off-white paper, cool slate ink, ocean accent (inspired by Apple Translate / Linear / Notion). Uses `--md-sys-*` CSS custom property naming but does **not** import the Material 3 library.
- CSS custom properties for theming (light/dark/high-contrast)
- All styles are component-scoped CSS files

### Production Serving

**CRITICAL UNDERSTANDING:** In production (`ENVIRONMENT=production`):

1. Vite builds frontend to `dist/` directory
2. FastAPI mounts `dist/assets/` as static files at `/assets`
3. FastAPI serves `dist/index.html` for root route `/`
4. **Catch-all route** `/{full_path:path}` handles SPA client-side routing
   - Explicitly checks for `api/` and `assets/` prefixes to avoid interception
   - Path resolution is in `resolve_spa_path()`: the resolved path must stay inside `dist/` (the path param is percent-decoded, so `..%2f` arrives as `../`). Covered by `tests/test_security.py`
   - Missing files under `sign-data/`, `models/`, `api/` and `assets/` return 404, not `index.html` (the service worker would cache HTML as data). Checked on the **resolved** path's first part, so `./sign-data/x.json` or a bare `sign-data` can't slip through
   - The app's pages (`SPA_ROUTES`: `/`, `/translate`, `/dictionary`, `/signs` as an alias of `/dictionary`, `/learn`, `/camera`, `/onboarding`, `/admin`; `tests/test_security.py` checks the list against `src/App.tsx`) get `index.html` with **their own** canonical link and `og:url` (`app_page_html`, cached per file version), so a crawler reading the HTML sees the right page before React runs. **Any other path is `404.html` with a 404 status** (`public/404.html`: self-contained, Calm colours, the saved theme, links to the main pages, `noindex`), not a 200 app shell. The service worker caches only successful pages as `/`, so the 404 page never becomes the offline shell; offline, an unknown path still gets the cached app and its NotFoundPage. Add a new route to `SPA_ROUTES` as well as `App.tsx`
   - Cache-Control: `no-cache` on `index.html` (also for SPA routes) and `sw.js`, so a deploy's new chunk names are always picked up; `public, max-age=31536000, immutable` on `/assets/*` (`ImmutableStaticFiles`; Vite hashes those names; 200s only); other files keep the default

**Route Priority:**
1. API routes (`/api/*`, `/health`)
2. Static assets (`/assets/*`) - mounted as StaticFiles
3. Root route (`/`)
4. Catch-all (`/{full_path:path}`) - SPA fallback

### Environment Variables

Required in `.env` file:
```bash
GOOGLE_API_KEY=your_key_here          # REQUIRED: Google Gemini API key
ENVIRONMENT=development                # or "production"
PORT=8000
RATE_LIMIT=10/minute                  # 100/minute in production
DATABASE_URL=sqlite+aiosqlite:///./asl_feedback.db
ADMIN_PASSWORD=your_secure_password   # For admin dashboard access
IP_HASH_SALT=random_secret            # Salt for IP hashing (any long random string)
TRUSTED_PROXY_HOPS=1                  # Proxies appending to X-Forwarded-For (0 = ignore header)
TRUSTED_PROXY_NETWORKS='["10.0.0.0/8","172.16.0.0/12","192.168.0.0/16","127.0.0.0/8","::1/128","fc00::/7"]'  # peers allowed to set X-Forwarded-For (default shown)
SHARED_KEY_DAILY_LIMIT=10             # Free translations per IP per UTC day without a user key
MODEL_NAME=gemini-3.1-flash-lite      # the pipeline's model (new Gemini keys can't use gemini-2.5-flash)
MODEL_FALLBACKS='["gemini-3.5-flash-lite"]'  # tried in order when the model is out of quota or busy; [] for none
MAX_CONCURRENT_TRANSLATIONS=4
TRANSLATE_TIMEOUT_SECONDS=55
ANALYTICS_RETENTION_DAYS=90
LOG_TO_FILE=false                     # also write daily log files under logs/ (off: stdout only)
```

Frontend env (optional):
```bash
VITE_API_URL=                         # Empty for same-origin (production)
```

### Database Schema

**Feedback table:**
```sql
- id: Primary key
- query: English phrase (nullable for general feedback)
- rating: "up" or "down" (nullable for general feedback)
- feedback_text: User comments
- ip_hash: SHA-256 hashed IP for privacy
- timestamp: UTC datetime
- feedback_type: "translation" or "general"
- category: "bug", "feature", "general", "ui_ux" (for general feedback)
- email: Optional email for follow-up
```

## Important Implementation Details

### Request Validation

- `TranslateRequest`, `FeedbackRequest` and `GeneralFeedbackRequest` strip surrounding whitespace before length checks (`str_strip_whitespace`): a translation of spaces is a 422, not a Gemini call that uses a quota slot. The general feedback `email` must look like an address. `X-Custom-API-Key` is stripped
- `/feedback/stats` and `/rate-limit` are rate-limited like the other public endpoints
- Admin timestamps are sent with `+00:00` (stored naive UTC), so browsers don't read them as local time
- `get_real_ip()` treats IPv4-mapped IPv6 (`::ffff:10.0.0.1`) as plain IPv4, for both the trusted-network check and the identity

### Adding New API Endpoints

1. Add Pydantic request/response models in `routes/models.py`
2. Create route handler in the appropriate `routes/` module (`translate.py`, `feedback.py`, or `admin.py`) using `@router.post()` / `@router.get()`
3. Add `@limiter.limit(settings.rate_limit)` decorator for rate limiting (import `limiter` from `deps`)
4. Use `async def` and `await` for all database operations
5. Add corresponding function in the appropriate `src/services/api/` module and re-export it from `api/index.ts`
6. Update TypeScript types in `src/types.ts`

### AI Model Choice and Evaluation (November 2026)

Why the pipeline is one call on `gemini-3.1-flash-lite` with `gemini-3.5-flash-lite` as fallback. All runs used the real pipeline on a free-tier key (`gen-lang-client-0485908887`, the ASL App Project in AI Studio).

**What forced the change.** New Gemini keys can't use the old default: `gemini-2.5-flash` and `gemini-2.5-flash-lite` answer 404 "no longer available to new users" (a model's metadata still answers 200, so only a real `generate_content` call shows it).

**Candidates, first pass** (two-call pipeline, two phrases each):

| Model | Outcome |
|---|---|
| `gemini-3.5-flash` | 1/2: 45 s with a retry; the second ran out of the 55 s budget |
| `gemini-3.6-flash` | 1/2: 54.5 s; the second timed out |
| `gemini-3.7-flash` | 0/2: 503 overloaded, then 504 past the 25 s per-call limit |
| `gemini-3.8-flash` | 0/2: 429 out of free quota (earlier: 503 and 504) |
| `gemini-flash-lite-latest` | 1/2: then 503 overloaded |
| `gemini-3.5-flash-lite` | 2/2: 2.2 s and 6.9 s |
| `gemini-3.1-flash-lite` | 2/2: 3.3 s and 3.8 s |

The full Flash models think before answering and were overloaded or rationed on the free tier. The Flash-Lite models use no thinking tokens and answered fast.

**31-phrase evaluation** (`scripts/eval_pipeline.py`; "checks" are the automatic ones listed below):

| Run | Answered | Every check passed | Median | Tokens in / out per phrase | Calls per phrase |
|---|---|---|---|---|---|
| Two calls (old pipeline), 3.1-flash-lite | 30/31 (one 503) | 30/30 | 7.0 s | 2,521 / 497 | 2 |
| One call, first prompt, 3.1-flash-lite | 31/31 | 22/31 | 3.7 s | 2,075 / 409 | 1 |
| One call, final prompt, 3.1-flash-lite | 31/31 | **31/31** | 2.4 s | 2,155 / 405 | 1 |
| One call, final prompt, 3.5-flash-lite | 31/31 | **31/31** | 1.6 s | 2,155 / 442 | 1 |
| Production code, 3.5 then 3.1 fallback | 31/31 (3 by the fallback) | **31/31** | 9.1 s (3.5 under load) | 2,263 / 457 | 1 |
| Production code, 3.1-flash-lite alone | 31/31 | **31/31** | 2.4 s | 2,263 / 451 | 1 |

- **The first single-call prompt failed only one check.** 9 of 31 beginner descriptions contained handshape codes ("Flat B handshape…"), because the prompt said to copy verified descriptions "exactly", and the model copied the technical text into `simple_description` too. The final prompt says the beginner text is always the model's own plain-English rewrite, also for verified signs. That rule now lives in both `_SYSTEM_PROMPT` and `_build_reference_context`; keep it in both.
- **Why 3.1 is the main model:** 3.1 answered in about 2.4 s on every run. 3.5 was the fastest once (1.6 s) but 9–17 s later the same night under load. Both were correct on every phrase.
- **Rapid requests:** 3.5-flash-lite also returned 429 after about 7 rapid requests in a ten-phrase test (a per-minute limit). With requests paced about 5 s apart, it needed no retries.
- **An end-to-end translation through the running app** ("Where is the bathroom? My name is Ana" → `BATHROOM WHERE MY NAME fs-ANA`, BATHROOM and WHERE verified, ANA fingerspelled) took one call, 2,368 input and 701 output tokens.

**Capacity.** Flash-Lite's free tier was reported at about 15 requests a minute and 500 a day per project, per model (third-party readings, September–October 2026; the live numbers are on AI Studio's Rate Limit page). That gives roughly 250 translations a day with two calls and one model, and about 1,000 with one call and two models; cache hits come on top. The app's own limit is 10 free translations per IP per day.

**Alternatives considered** (third-party write-ups that disagree in places; none tested, since a key is needed):
- **OpenRouter** `:free` models: about 50 requests a day.
- **Groq:** large models limited by about 200,000 tokens a day, around 60 of these translations; its 8B models allow many requests but are unlikely to follow the grammar rules.
- **Cerebras** and **Mistral:** free tiers reportedly reduced or ended.
- **Cloudflare Workers AI:** a small daily allowance.

If Gemini's free limits become the bottleneck, the next step is a capped paid Gemini budget, not another provider. Linking billing to the key's project upgrades the whole billing account to paid, and the trial credit does not cover the Gemini API.

**What the evaluation checks** (per phrase, in `scripts/eval_pipeline.py`):
- **Grammar:** wh-word last (what, where, why, how), negation last (NOT, NEVER, CAN NOT), time first (TOMORROW, YESTERDAY), condition first (IF), and the question's expression on every sign (furrowed brows for wh-questions, raised for yes/no, and never the opposite cue; read clause by clause, so "never furrow" doesn't pass; added 29 November 2026). An embedded wh-word ("Have you decided where to go?") must keep the yes/no face. With it, all 32 phrases passed at a 3.5 s median (Gemini was under load that evening; the first version ran 31/31 at 2.0 s).
- **Numbers:** a quantity as a number sign, not spelled (3); an age (30); money (20 DOLLAR); a year in two parts (19 98); a phone number spelled digit by digit (617, 0199).
- **Fingerspelling:** a name (SHRAVAN), a brand (GOOGLE), and a multi-word place as one token (NEW-YORK-CITY).
- **Verified grounding:** the library's sign is used and marked verified for HUNGRY, TOMORROW, SCHOOL, HOME, THANK-YOU, HELLO, WANT, WATER, BATHROOM, GOOD, MORNING, PLEASE, MOTHER, HAPPY, NEED, HOSPITAL and SORRY.
- **On every phrase:**
  - no English function words (A, THE, IS, ARE, TO…);
  - one sign per gloss;
  - every sign fully described;
  - no handshape codes in `simple_description`;
  - the pronoun I as a point to the chest, never the letter.

It also covers multi-sentence input and a classifier ("The cat is on the table"). Add a case when adding a grammar rule.

**Unit tests** (`tests/test_pipeline.py`, 69 tests, a fake Gemini client, no network). Together with `tests/test_security.py` they cover the server-side guarantees, which hold whatever the model does:
- **Verification:** the model can't mark a sign verified, the response schema has no provenance field, and an exact library match overwrites the technical fields. A bare letter (I) is never verified, and semantic matches are hints only.
- **Reference block:** built from the English words, pairs (THANK-YOU) and digits. It skips single letters and tells the model never to paste the technical text into the beginner description.
- **Consistency:** an empty answer is an error, a verified sign is never fingerspelled, and a model-flagged name is spelled from its own word.
- **Alignment:** signs are put in gloss order, extras dropped, repeats reused; a missing sign gets one corrective call naming the glosses, then the request fails.
- **Fingerspelling:** phone digits, multi-word names, accents folded, and unspellable scripts shown as words. MAY and fs-MAY stay apart, and #YES finds yes.
- **Retries and budget:** 5xx, 429 and timeouts are retried; 400 isn't; nothing runs past the deadline; a blocked answer gives a clear error.
- **Model fallback:** a 429 moves on at once; a 503 moves on after one retry; a 400 is never sent to another model; the last model keeps its full retries; each model is tried once; the defaults match the evaluated models.
- **Prompt safety:** the phrase is in the user turn, never in the instructions. There is one call per translation; custom-key clients are closed and the server client is reused.

### Modifying AI Translation Logic

The pipeline lives in `python_code/asl/pipeline.py`:
- One structured-output call (`response_mime_type="application/json"`, `response_schema=TranslationSchema`), then server-side alignment, verification and fingerspelling
- The result is a plain `dict`: `english_input`, `grammar_plan` (`GrammarPlanSchema`, the gloss order), `translated_input` (the gloss), `final_output`, `model` (the one that answered); or `english_input` + `error`
- Edit the prompt in `asl/pipeline.py` → `_SYSTEM_PROMPT`; the verified block is `_build_reference_context()` in `asl/knowledge_base.py`
- Then run `scripts/eval_pipeline.py` (questions, negation, time, conditionals, numbers, names, verified signs); add a case for any new rule

**`DescriptionSchema` fields:**
- `word`, `hand_shape`, `location`, `movement`, `non_manual_markers` — standard sign fields
- `simple_description: str` — 1-2 sentence plain-English guide for beginners, no ASL jargon (e.g. "cup your fingers" not "O handshape"). Always generated by the LLM for every sign. Shown always-visible on the sign card; the detailed fields are hidden behind "More details"
- `is_fingerspelled: bool` — set `true` for proper nouns (names, cities, brands, abbreviations) that are fingerspelled letter by letter in ASL
- `fingerspell_letters: List[str]` — ordered uppercase letters, e.g. `['S','H','R','A','V','A','N']` for SHRAVAN

**How fingerspelling is detected (three layers):**
1. **Gloss conventions in the prompt** require the `fs-` prefix for all proper nouns (e.g. `fs-SHRAVAN`, `fs-BOSTON`). Multi-word proper nouns are hyphenated into a single token: `fs-NEW-YORK-CITY` (not `fs-NEW YORK CITY`). Examples are included in the prompt.
2. **The answer format** asks the model to set `is_fingerspelled` and `fingerspell_letters` for every `fs-` gloss in the same answer.
3. **Post-processing in `_postprocess_signs`** — after the LLM responds, `_extract_fs_glosses()` scans the gloss sequence and force-sets `is_fingerspelled=True` and `fingerspell_letters` on matching signs in Python. Letters **and digits** are kept (`fs-6-1-7 → ['6','1','7']`, displayed as `617`); hyphens in multi-word tokens (e.g. `NEW-YORK-CITY`) are dropped. Matching normalises hyphens/spaces/underscores so `sign.word="New York City"` correctly matches fs_map key `"NEW-YORK-CITY"`. This is deterministic and immune to LLM omission.

**Fingerspelling frontend rendering** (`src/components/SignCard.tsx`):
- When `is_fingerspelled` is true, a collapsible "Fingerspell" section appears in the expandable "More details" area
- Letter chips display the full sequence at a glance (always visible)
- "Show letter guide" expands a `<dl>` list with each letter and its hand shape description
- Descriptions come from a static `LETTER_SHAPES` lookup table (A-Z, 0-9) hardcoded in `SignCard.tsx` — no API call needed

### Updating the Sign Knowledge Base

`python_code/sign_knowledge_base.json` contains verified descriptions for all 100 signs:
- Each entry has `hand_shape`, `location`, `movement`, and `non_manual_markers` fields matching `DescriptionSchema`
- Keys are lowercase with underscores (e.g., `thank_you`, `one`, `january`)
- When adding new signs, add an entry here in addition to extracting MediaPipe landmarks — this ensures the model is given accurate descriptions for known signs
- The `_source` and `_schema` keys at the top are metadata and are filtered out at load time

### Static File Serving Issues

If CSS/JS files don't load in production:
1. Check that `/assets` mount happens BEFORE catch-all route
2. Verify `dist/` directory exists and contains `assets/` subdirectory
3. Check catch-all route explicitly excludes `assets/` prefix
4. Look for 404s in browser Network tab

### CORS Configuration

`config.py` allows the local dev origins by default. For a deployed domain, set the `CORS_ORIGINS` environment variable to a JSON array (e.g. `["https://your-domain.com"]`); no production origins are hardcoded.

### Rate Limiting

- Default: 10 requests/minute per IP (`RATE_LIMIT`); set 100/minute in production
- Uses SlowAPI with in-memory storage
- Admin endpoints: 5 failed passwords from one IP within 15 minutes → 429 until the window clears (`auth.py`, in-memory, at most 10k tracked IPs). `verify_admin_password` is `async def` with no awaits so the check and the recorded failure can't interleave; as a sync dependency it would run in the threadpool
- For scaling, migrate to Redis-backed rate limiting

### Security Headers

Configured in `middleware.py` → `add_security_headers`:
- CSP (Content Security Policy): Production only. **MediaPipe requires `cdn.jsdelivr.net` in `script-src`, `connect-src`, and `worker-src`; `'wasm-unsafe-eval'` in `script-src`; and `blob:` in `worker-src`.** Omitting any of these blocks camera hand detection silently (no JS error, just fails to load).
- HSTS: Enforces HTTPS
- X-Frame-Options: Prevents clickjacking
- X-Content-Type-Options: Prevents MIME sniffing

Modify CSP if adding external scripts or resources. The CSP is only applied in production (`settings.environment == "production"`), so camera works locally but may fail in production if CSP is wrong.

## Common Pitfalls

1. **Forgetting to run both services**: Frontend and backend must both be running in development
2. **API key not set**: Translation fails without `GOOGLE_API_KEY` in environment or user-provided key
3. **CORS errors**: Production domain missing from the `CORS_ORIGINS` environment variable
4. **Static files 404**: Catch-all route intercepting `/assets/*` requests
5. **Rate limiting in dev**: Clear rate limit with API restart (in-memory storage)
6. **Import errors / the pipeline loaded twice**: run from the repo root so the backend packages import. Import the pipeline only as `python_code.asl`: a second name (`asl`, via a `sys.path` entry) loads every module, the knowledge base and the optional semantic model a second time

## Testing Changes Locally

1. Make changes to code
2. Restart appropriate service:
   - Backend changes: Restart `python app.py`
   - Frontend changes: Vite HMR auto-reloads
   - Config changes: Restart both services
3. Test translation flow end-to-end
4. Check browser console for errors
5. Check backend logs for API errors
6. Test with and without custom API key

## Deployment Notes

- Live at https://asl-app-673053352013.us-central1.run.app (Cloud Run + Neon, see "Deployment" above); merging to `main` deploys it once the tests pass
- Production needs `RATE_LIMIT` set explicitly (the default is 10/minute in every environment); the deploy script sets 100/minute
- Docker multi-stage build: about 3.5 min natively on Apple silicon (colima). Don't trust an x86-64 build under colima's default QEMU emulation: esbuild (Go) crashes with SIGSEGV during `npm ci` (Rosetta, `colima start --vm-type vz --vz-rosetta`, avoids it). CI's **Docker Image (x86-64)** job builds the image on a real x86-64 runner for every PR and push, starts it like Cloud Run (production, `PORT=8080`) and bare, and checks health, the no-cache app page, the CSP header, ATTRIBUTION.md as text, the non-root user and a clean SIGTERM stop
- Set `CORS_ORIGINS` (JSON array) for the public domain; there are no hardcoded production origins in `config.py`
- Health check endpoint: `/health` (used by Docker)
- Search and link previews: `index.html` has the live address in a canonical link, `og:url`, `og:image`/`twitter:image` (an absolute **PNG**, `public/og-image.png` rendered from `og-image.svg`: Facebook, X, LinkedIn and Slack don't render SVG) and JSON-LD `url`. The server writes each page's own address into its HTML (`app_page_html`, see "Production Serving"), and `Layout`'s `useCanonicalUrl` keeps it right during in-app navigation (query string dropped). `public/robots.txt` keeps crawlers out of `/admin` and `/api/` and names `public/sitemap.xml` (the five main routes). If the app moves to its own domain, change the address in `index.html`, `robots.txt` and `sitemap.xml` together. Google Search Console verification files: `public/googlefc95b64a235defd7.html` verifies the live Cloud Run address (URL-prefix property, added 30 November 2026); `public/googleed041497d630e95f.html` is an older one, kept in place. Search Console checks the file again from time to time, so don't remove it

## Key Files Reference

**Backend — Entry Point:**
- `app.py`: Slim FastAPI entry point — lifespan, router registration, static file serving
- `deps.py`: Shared `limiter` (SlowAPI) instance imported by all route modules
- `middleware.py`: `add_security_headers` + `analytics_tracking_middleware`
- `config.py`: Pydantic-based environment configuration (cached with `@lru_cache`)

**Backend — Routes (`routes/`):**
- `routes/models.py`: All Pydantic request/response models
- `routes/translate.py`: `/translate` and `/rate-limit` endpoints
- `routes/feedback.py`: `/feedback`, `/feedback/general`, `/feedback/stats` endpoints
- `routes/admin.py`: All `/admin/*` endpoints (feedback management + analytics)

**Backend — Database (`db/`):**
- `db/engine.py`: SQLAlchemy engine, session factory, `init_db`, `get_db`, `hash_ip`
- `db/models.py`: `Feedback` and `Analytics` ORM models
- `db/crud/feedback.py`: Feedback CRUD operations
- `db/crud/analytics.py`: Analytics CRUD and aggregation queries

**Backend — AI (`python_code/asl/`):**
- `asl/schemas.py`: `DescriptionSchema`, `SentenceDescriptionSchema`, `GrammarPlanSchema`, `ASLState`
- `asl/knowledge_base.py`: KB loading, semantic lookup, `_build_reference_context`
- `asl/pipeline.py`: `_SYSTEM_PROMPT` (11 rules + answer format), `_run_translation()`, `_generate_with_fallback()`, `_gemini_with_retry()`, `_align_signs()`, `_postprocess_signs()`, `ASLPipeline` (`invoke`, `close`, `get_stats`), `build_asl_graph()`. Token helpers: `_PipelineStats`, `_usage_counts()`, `_merge_usage()`, `_log_usage()`
- `scripts/eval_pipeline.py`: evaluation against real models (run before model or prompt changes)
- `asl/cli.py`: Interactive CLI for local testing
- `python_code/sign_knowledge_base.json`: Verified sign descriptions for all 100 signs (grounding source)

**Frontend Core:**
- `src/App.tsx`: Main React component with lazy loading. Route map: `/` → `HomePage`, `/translate` → `DictionaryPage`, `/dictionary` + `/signs` → `SignBrowserPage`, `/learn` → `LearnPage`, `/camera` → `CameraPage`, `/onboarding` → `OnboardingPage`, `/admin` → `Admin`, anything else → `NotFoundPage`.
- `src/main.tsx`: Entry point with ErrorBoundary
- `src/components/Layout.tsx`: App shell with top bar and bottom pill nav. Top nav items: Home, Translate, Learn, Camera, Dictionary. ⌘K / Ctrl+K (label from `src/utils/shortcut.ts`) and the Search… button open `/dictionary` with `state.focusSearch`, which focuses its search box once. The menu holds How it works, Send feedback and Use your own API key, and closes on Escape; Admin is not in it (`/admin` still works). The streak badge reads `useSyncExternalStore` on `STATS_CHANGED_EVENT` (fired by `storage.addXP`), `storage` events and tab visibility, so it updates when a lesson ends. Mounts `<Toaster>`. Covered by `src/components/__tests__/Layout.test.tsx`. Learn nav icon is a graduation cap.
- `src/components/HomePage.tsx`: Home page at `/` with Sign of the Day (`getSignOfTheDay()`, same sign for everyone each day), lesson plan card, streak card, stats and recent translations. Everything shown comes from the user's own storage or the sign library: there are no accounts, so no names, and no invented metrics. Recent translations read sign counts through `src/utils/resultCache.ts`, the cache `DictionaryPage` writes (covered by `src/components/__tests__/HomePage.test.tsx`). The top-bar menu (`Layout.tsx`) is a plain menu, not a profile. Sign of the Day's "Also seen in" phrases link to `/translate?q=`, and Practice starts a practice session on the sign (`practiceUrl`)
- `src/components/DictionaryPage.tsx`: AI translation page at `/translate` (see Key Components above).
- `src/components/SignBrowserPage.tsx`: Sign dictionary at `/dictionary` — A–Z sidebar, search, category filters, lazy-loaded card grid (see Key Components above).
- `src/components/OnboardingPage.tsx`: Onboarding walkthrough at `/onboarding`.
- `src/components/GemShape.tsx`: M3 Expressive rounded heptagon shape component (7-sided, heavy corner rounding). Used for XP display on Learn page hero. Same pattern as `FlowerShape.tsx`.
- `src/services/api/client.ts`: Axios instance, `setCustomApiKey`, `API_PREFIX`
- `src/services/api/translate.ts`: `translateToASL`, `getRateLimitStatus`
- `src/services/api/feedback.ts`: `submitFeedback`, `submitGeneralFeedback`
- `src/services/api/admin.ts`: `getAdminFeedback`, `deleteAdminFeedback`, `getAdminStats`, `getAnalyticsOverview`
- `src/components/ErrorBoundary.tsx`: Global error handling

**Learning Feature:**
- `src/components/learn/LearnPage.tsx`: Main learning page. No header bar — bottom nav handles navigation. Level-detail view has an inline "← All levels" back button. Hero is left-aligned; XP shown in a `GemShape` (M3 rounded heptagon). **Browse all signs is no longer in the hero**: the sign library is `/dictionary`. Old `/learn?browse=1` links redirect there (the separate Learn sign browser was removed). Session complete screen shows a blue header + floating score card + two-column sign list/actions layout (stacks to single column below 720px). It appears after the last answer's 2 s feedback (`showSummary`, set by the auto-advance timer), not as soon as the answer is given; leaving a session clears that timer (`LearnPageSession.test.tsx`). The session header shows XP earned this session (`sessionScore`). The pre-session "Exercise mix" lists the types a level session can contain, without counts. Exercises are sign-to-word, word-to-sign and recall only: camera practice was removed in November 2026 (it was never reachable, and the classifier's accuracy is unverified); add it back once a retrained classifier has signer-independent scores
- `src/components/learn/LevelCard.tsx`: Level card component with FlowerShape badge, status indicators (Complete/Continue/Locked)
- `src/components/learn/LevelSelector.tsx`: Level selection grid with a current-level hero card above the grid. Accepts `hasResumeSession` and `onResume` props — when a saved incomplete session exists for the current level, shows **"Resume session"** (primary) + **"New session"** (ghost) buttons; otherwise shows **"Preview session"** alone.
- `src/contexts/LearnContext.tsx`: Exercise generation — sign-to-word and word-to-sign are mixed from the first session (50/50 random); recall only appears when mastery ≥ 70% and timesStudied ≥ 3. Exposes `startPracticeSession(signWords: string[])` which filters a caller-supplied word list to signs available in the animation library, deduplicates, and starts a mixed SM-2-aware session — used by the "Practice these signs" flow from the dictionary. Also exposes `resumeSession()` which loads a persisted incomplete session from localStorage and resumes at the first **unanswered** exercise at or after the saved `currentIndex`. `state.activeSessionLevelId` is non-null when an incomplete saved session exists for that level (drives the "Resume session" button). `state.isPersistedSession` is true only for a level session (started or resumed): practice and ad-hoc sessions never write, update or clear `ACTIVE_SESSION`, because it may hold a paused level session, and ending one keeps "Resume session" offered (`practiceKeepsSavedSession.test.tsx`). `answerExercise()` is idempotent per exercise id (a synchronous `answeredIdsRef` guard runs before any storage write, so two calls in one tick can't double-award) and returns the XP actually awarded (`null` if already answered); one `ANSWER_EXERCISE` action appends to `state.results`, adds to `sessionScore`, and takes lifetime XP from `storage.addXP()` (never adds it again). The streak bonus needs the *previous* answer to be correct. Results are saved to localStorage immediately on answer; the level-unlock check runs in an effect on `state.results`. `loadSign` is a stable wrapper around the loader's bounded, deduplicated cache (no second copy in state).
- `src/constants/levels.ts`: Level definitions

**Camera Feature:**
- `src/components/camera/CameraPage.tsx`: Main camera page orchestrator
- `src/components/camera/CameraView.tsx`: Video + canvas landmark overlay
- `src/components/camera/PredictionDisplay.tsx`: Floating prediction card
- `src/components/camera/CameraControls.tsx`: Bottom control bar
- `src/components/camera/HandGuide.tsx`: Hand positioning guide
- `src/components/camera/SessionStats.tsx`: Session statistics
- `src/components/camera/CameraTutorial.tsx`: Onboarding tutorial
- `src/hooks/useCamera.ts`: Camera stream management. Every start/stop bumps a generation counter; a start that resolves after a newer start, a stop, or unmount stops its own tracks. `startCamera` is stable, and the hook alone restarts on facing-mode flips (callers must not)
- `src/hooks/useHandDetection.ts`: MediaPipe Hands integration — module-level singleton (`_singleton.landmarker`); `getOrLoadHandLandmarker()` coalesces concurrent mounts onto one load promise, resets on failure for retryability; no `close()` on unmount so the landmarker persists for the session. **`MEDIAPIPE_VERSION` constant must match the installed `@mediapipe/tasks-vision` package version** (currently `0.10.32`) — mismatch causes silent WASM init failure in production
- `src/hooks/useASLClassifier.ts`: TensorFlow.js inference (the input and logits live inside `tf.tidy`, the probabilities are freed in `finally`, and a model whose scaler or labels failed to load is disposed: `useASLClassifier.test.tsx` counts tensors) — module-level singleton (`_singleton.model/scaler/labels`); same coalescing pattern as useHandDetection; `predict()` is async (uses `await probabilities.data()` instead of `dataSync()` to avoid blocking the main thread); no `dispose()` on unmount
- `src/hooks/useSoundEffects.ts`: Web Audio API sounds. The `play*` callbacks are `useCallback`-stable: `SpellingMode`'s classify effect once listed an inline one and re-ran recognition on the **same** frame every render during a hold, filling the smoothing buffer with copies (`SpellingMode.test.tsx` counts calls per frame). `SpellingMode` reads the sound through a ref, so the effect runs once per new landmarks only
- Camera auto-start effects (`SpellingMode`, `PhraseMode`) are keyed on the hand/model/landmark errors, **never** on `cameraError`: "Try Again" calls `startCamera`, which clears that error, and an effect keyed on it would open a second `getUserMedia` request
- `src/utils/predictionBuffer.ts`: Rolling window smoothing. `getStable()` returns the agreed label **with the mean confidence of the frames that agree on it**; gate holds on that, never on the latest frame's confidence (it may belong to another label). Hold/match durations are measured with timestamps, not by counting frames
- `src/utils/handLandmarks.ts`: Landmark normalization; `coverPoint()` maps a landmark onto the `object-fit: cover` video box for the overlay
- `CameraView` overlay: the canvas size comes from a `ResizeObserver` and is reassigned only when it changes (reading layout and setting `canvas.width` every frame reflowed and reallocated); lines and dots are each drawn as one path, so the glow is one blur pass. `useHandDetection.processFrame` skips frames before the video has data, and never keeps a previous frame's overlay points; the WebGL probe releases its context. `useHolisticLandmarks` closes the landmarkers that loaded when another failed
- `public/models/asl-classifier/`: TensorFlow.js model files
- `src/components/camera/PhraseMode.tsx`, `src/hooks/useHolisticLandmarks.ts`, `src/hooks/useSignPhraseModel.ts`, `src/utils/signPhrase.ts`, `src/utils/signPhraseContract.ts`, `src/utils/phraseModelHashes.ts`, `public/models/sign-phrases/`: sign mode (see "Sign Mode")

**Utilities:**
- `src/utils/storage.ts`: LocalStorage with level persistence and SM-2 spaced repetition
- `src/utils/signOfTheDay.ts`: Deterministic daily sign picker
- `src/utils/format.ts`: `formatSignName()` display helper

**Testing:**
- `vitest.config` embedded in `vite.config.ts` (test block)
- `src/test/setup.ts`: Test setup file
- Frontend tests live in `__tests__/` folders next to the code (`src/utils`, `src/hooks`, `src/components`, `src/contexts`); 262 tests in 41 files as of November 2026. Notable ones: `storage.test.ts` (SM-2 and repair of damaged saved progress), `predictionBuffer.test.ts`, `handLandmarks.test.ts`, `swModelBundle.test.ts`, `swPhraseModel.test.ts` and `swNavigation.test.ts` (the service worker's source run against fake caches), `signPhrase.test.ts` and `signPhraseContract.test.ts` (phrase-model parity; these run the real ONNX models), `useSignPhraseModel.contract.test.tsx`
- Run: `npm test` (single run) or `npm run test:watch` (watch mode)
- Backend: `pytest` (200 tests; install with `uv sync`, or `pip install -r requirements-dev.txt`). `tests/test_security.py` covers static path confinement, client-IP extraction, admin lockout, IP hashing, and `/translate` with a fake pipeline. `tests/test_pipeline.py` runs the real pipeline against a fake Gemini client (verification provenance, KB grounding, numeric fingerspelling)
- CI type check uses `tsc -b` — `tsconfig.json` is a solution file, so plain `tsc --noEmit` checks nothing

**PWA:**
- `public/manifest.json`: Web App Manifest (name, icons, theme color, display mode)
- `public/sw.js`: Service Worker (bump the `-vN` cache names when changing strategy):
  - Navigations (network-first, falls back to cached `/` offline — so a deploy's new chunk hashes are always picked up). Only `text/html` responses are stored as `/`: a file opened directly (the phrase model's `ATTRIBUTION.md`) is also a navigation and must not replace the app shell. Covered by `src/utils/__tests__/swNavigation.test.ts`
  - Hashed `/assets/*` (cache-first, oldest trimmed beyond 80 entries; only non-HTML responses are cached, so a host's SPA fallback for a missing old chunk is never stored as a script)
  - Navigation offline with nothing cached yet: `Response.error()`, since `respondWith(undefined)` throws. `skipWaiting()` / `clients.claim()` run inside `waitUntil`
  - Sign data `/sign-data/*` (stale-while-revalidate, except `metadata.json`: network-first with the cached copy offline, since the list decides which animations a page requests at all and a stale one hid signs a deploy added; HTML responses never cached)
  - Classifier files (`MODEL_FILES` under `/models/asl-classifier/`, keep in sync with `useASLClassifier`): atomic versioned bundles. A refresh (shared by requests within 60s) downloads all four; only if all succeed are they written to a new `asl-model-bundle-<ts>` cache and the pointer in `asl-model-pointer-v1` switched. Offline or on partial failure the last complete bundle is used. Each page (SW client) is **pinned** to the bundle chosen on its first model request (in memory and in the pointer cache under `/__model-pin/<clientId>`, so it survives a worker restart), so a later request from that page never switches version even if a retry succeeds. Bundles are deleted only when no open page is pinned to them. If no complete bundle exists (empty cache and the download failed), model requests fail with `Response.error()` rather than falling back to per-file network requests that could straddle a deploy; the page's failed decision isn't remembered, so the classifier's retry downloads a complete bundle. Covered by `src/utils/__tests__/swModelBundle.test.ts`
  - Phrase models (`/models/sign-phrases/**?v=<sha256 of that file>`, hashes from `__PHRASE_MODEL_HASHES__` in `vite.config.ts`): cache-first in `asl-phrase-model-v1`. The server answers a path with whatever is deployed, so the worker checks the bytes against the hash before caching (mismatch → network error, nothing cached) and `useSignPhraseModel` checks them again before use; files from two exports can never be combined. Older versions of a file are deleted only when no other page is open; both bundles stay cached side by side. Requests without a SHA-256 `?v=` are not cached. Covered by `src/utils/__tests__/swPhraseModel.test.ts`
  - MediaPipe runtime (jsdelivr, version in the URL) and landmark models (`storage.googleapis.com/mediapipe-models/`): cache-first in `asl-vendor-v1`, fetched with CORS so the status can be checked. Together with the above this lets both camera modes run offline **after one online visit to each** (nothing is pre-downloaded)
  - API calls `/api/*` (network-only)
- `index.html`: SW registration script, Open Graph + Twitter Card meta tags

**Configuration:**
- `vite.config.ts`: Build configuration, dev proxy, vitest config
- `Dockerfile`: Multi-stage production build
- `scripts/deploy-cloudrun.sh`, `scripts/set-registry-cleanup.sh`, `.github/workflows/deploy.yml`, `.gcloudignore`: Cloud Run deploy (by hand or from GitHub); `scripts/check_database.py`: database check
- `docker-compose.yml`: Development environment

## Tech Stack Summary

- **Frontend**: React 18.3, TypeScript 5.9, Vite 7, Vitest, custom Calm design system
- **Backend**: FastAPI, Python 3.11+, uvicorn
- **AI**: Google Gemini 3.1 Flash-Lite (3.5 Flash-Lite as fallback), google-genai SDK, sentence-transformers (all-MiniLM-L6-v2, opt-in)
- **Browser ML**: TensorFlow.js, MediaPipe Tasks Vision (Hands; Pose + Hands + Face for phrase mode), ONNX Runtime Web (phrase model)
- **Database**: SQLAlchemy (async), aiosqlite/PostgreSQL
- **Caching**: Redis (optional) + in-memory LRU fallback
- **Deployment**: Docker, PWA (Service Worker + Web Manifest)

---

## ASL Learning Feature

The app includes a Duolingo-style learning feature with animated sign demonstrations using MediaPipe landmark data.

### App Modes (Home Page)

The app has three modes accessible from the home page (`/`):
1. **Text to Signs** (`/translate`) - AI-powered text translation to ASL instructions
2. **Learn Signs** (`/learn`) - Interactive exercises with animated sign demonstrations
3. **Live Camera** (`/camera`) - Real-time ASL fingerspelling recognition using browser camera

### Learning Feature Architecture

**Entry Points:**
- `src/components/DictionaryPage.tsx` - AI translation page at `/translate`. Landing state shows onboarding callout, quick-try chips, and category cards. Translation results use a two-column grid. During loading, shows `TranslateLoadingView` — a pipeline progress card with shimmer skeleton sign cards.
- `src/components/SignBrowserPage.tsx` - Sign library browser at `/dictionary` (and `/signs` alias). Sidebar A–Z jump nav, search bar, category filter tabs (All, A–Z, Numbers, Months, Common, Greetings, Family, Verified only), section-grouped card grid with IntersectionObserver lazy loading.
- `src/components/learn/LearnPage.tsx` - Main learning page with exercises

**Key Components:**
- `SignAnimator.tsx` - Canvas-based MediaPipe landmark renderer. Frames are drawn from the playback loop; React state holds the frame only at `size="large"`, which shows the counter. A theme change redraws the **current** frame (a paused animation used to jump to frame 0). The hand-zoom panel falls back to the left hand and clears when neither hand has enough points
- `PlaybackControls.tsx` - Replay, play/pause, speed (0.5×/0.75×/1×, saved through `usePlayerPrefs`) and Mirror
- `ExerciseCard.tsx` - Exercise wrapper with progress and feedback
- `SignToWordExercise.tsx` - Show animation, pick word (easiest)
- `WordToSignExercise.tsx` - Show word, pick animation (medium)
- `RecallExercise.tsx` - Show animation, type word (hardest)

**Level Components:**
- `LevelCard.tsx` - Individual level card with progress, lock state, mastery display
- `LevelSelector.tsx` - Grid of all 10 levels with visual progression path

**State Management:**
- `src/contexts/LearnContext.tsx` - Learning session state, progress tracking, XP system, level unlocking

### Sign Data (100 Signs)

Sign data is stored in `public/sign-data/`:
```
public/sign-data/
├── metadata.json           # Sign index with categories
└── signs/
    ├── a.json ... z.json   # 26 alphabet letters
    ├── one.json ... ten.json  # 10 numbers
    ├── january.json ... december.json  # 12 months
    └── [common signs].json # 52 common signs
```

**Categories:**
- `alphabet` - A-Z fingerspelling (26 signs)
- `numbers` - one through ten (10 signs)
- `months` - January through December (12 signs)
- `common` - Greetings, feelings, family, actions, etc. (52 signs)

### Level-Based Learning System

The learning feature uses a 10-level progression system defined in `src/constants/levels.ts`:

| Level | Name | Signs | Count |
|-------|------|-------|-------|
| 1 | Alphabet | A-Z | 26 |
| 2 | Numbers | one-ten | 10 |
| 3 | Greetings & Basics | hello, goodbye, please, thank_you, etc. | 8 |
| 4 | Family & People | mother, family, friend, etc. | 5 |
| 5 | Feelings | happy, sad, angry, scared, etc. | 7 |
| 6 | Actions | sit, stand, wait, read, write, etc. | 8 |
| 7 | Questions | how, when, where, which, who, why | 6 |
| 8 | Time | now, later, today, tomorrow, etc. | 6 |
| 9 | Places & Things | home, school, hospital, etc. | 8 |
| 10 | Months & Essentials | January-December + want, need, etc. | 16 |

**Unlock Mechanic:** 80% average mastery on current level unlocks the next level.

**Key Files:**
- `src/constants/levels.ts` - Level definitions with sign lists
- `src/components/learn/LevelCard.tsx` - Level card UI component
- `src/components/learn/LevelSelector.tsx` - Level selection grid
- `src/utils/storage.ts` - Level progress persistence

**Sign JSON Structure:**
```json
{
  "sign": "hello",
  "frames": [
    {
      "pose": [[x, y, z], ...],      // 33 pose landmarks
      "left_hand": [[x, y, z], ...], // 21 hand landmarks
      "right_hand": [[x, y, z], ...],// 21 hand landmarks
      "face": [[x, y, z], ...]       // 33 key face landmarks
    }
  ],
  "frame_count": 45,
  "fps": 29.97
}
```

### Adding New Signs

**Step 1: Download ASL videos**

Download videos manually from ASL education sources:
- Signing Savvy: https://www.signingsavvy.com/search/{sign_name}
- HandSpeak: https://www.handspeak.com
- ASLU/Lifeprint: https://www.lifeprint.com

Save videos as `data/videos/{sign_name}.mp4` (lowercase, underscores for spaces).

**Step 2: Extract landmarks**
```bash
# Activate extraction environment
source python_code/.venv-extraction/bin/activate

# Extract from all videos in folder
python python_code/extract_landmarks_from_video.py --folder data/videos/

# Extract single video
python python_code/extract_landmarks_from_video.py --video data/videos/hello.mp4 --sign hello
```

This creates JSON files in `public/sign-data/signs/` and updates `metadata.json`.

### Extraction Environment Setup

The extraction requires Python 3.11 (MediaPipe doesn't support 3.12+):
```bash
cd python_code
python3.11 -m venv .venv-extraction
source .venv-extraction/bin/activate
pip install mediapipe opencv-python yt-dlp beautifulsoup4
```

MediaPipe models are auto-downloaded to `mediapipe_models/` on first run.

### Key Utility Files

- `src/utils/format.ts` - `formatSignName()` converts "thank_you" to "Thank You"
- `src/utils/signDataLoader.ts` - Loads sign JSON data, handles caching. `loadSignData` checks `metadata.json` (loaded once, shared by concurrent callers) before fetching: a translation's AI-generated words have no library file, and requesting them only produced 404s. A sign missing from the list re-checks it, at most every 5 minutes, so a tab left open across a deploy still finds a newly added animation. If the list can't be loaded (offline before it was cached), the file is simply tried
- `src/utils/signOfTheDay.ts` - Deterministic daily sign picker (date hash → sign index)
- `src/utils/storage.ts` - Learning progress persistence with SM-2 spaced repetition (localStorage)

### Learning Progress Storage Keys

```typescript
LEARNING_PROGRESS: 'asl_learn_progress',  // Per-sign mastery + SM-2 state
LEARNING_SETTINGS: 'asl_learn_settings',  // Animation speed, difficulty
LEARNING_STATS: 'asl_learn_stats',        // Total XP, level, streak
LEVEL_PROGRESS: 'asl_level_progress',     // Unlocked levels, current level
ONBOARDING_DISMISSED: 'asl_onboarding_dismissed',  // First-visit callout
ACTIVE_SESSION: 'asl_active_session',     // Incomplete session queue + index for mid-session resume
                                          // Cleared on endSession() or when last exercise is answered
                                          // Structure: ActiveSessionData { exercises, currentIndex, levelId, sessionScore, results? }
                                          // results = ExerciseResult[] saved on every answer; resume skips answered
                                          // exercises so XP is never awarded twice. getActiveSession() validates
                                          // exercise shapes, index bounds, and level id

// Camera feature keys
SOUND_EFFECTS_KEY: 'asl_sound_effects_enabled',  // Sound toggle
TUTORIAL_KEY: 'asl_camera_tutorial_seen',        // Tutorial completed

// sessionStorage (tab-scoped, not persisted)
asl_result:v3:<query>      // {savedAt, build, response} cached TranslateResponse (1h TTL; restores on refresh). build = __APP_BUILD__ (vite.config.ts, one per build): another build's entries are misses and are cleared on the next save, because the pipeline ships in the same image and may answer differently
asl_practice_words         // JSON string[] of normalized sign words set by DictionaryPage
                           // "Practice these signs" button; consumed and cleared by LearnPage on mount
                           // when navigating to /learn?practice=1
```

### SM-2 Spaced Repetition

`storage.updateSignProgress()` implements the SM-2 algorithm:
- **Days are local**: `localDay(offset)` (YYYY-MM-DD in the user's time zone) is used for `nextReview`, the due check and streaks; `toISOString()` gives the UTC day, which in New York turns over at 7 pm. `getLearningStats()` reports a streak as 0 once a whole day is missed (the stored value is updated by the next activity)
- **`easeFactor`**: Starts at 2.5, minimum 1.3. Adjusted after each review: `EF' = EF + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02))`
- **`interval`**: Days until next review. Correct: 1 → 6 → `interval * easeFactor`. Incorrect: reset to 1
- **`repetitions`**: Consecutive correct count. Reset to 0 on incorrect
- **`nextReview`**: ISO date string for next scheduled review
- **`mastery`**: Combines accuracy (80% weight) + repetition confidence (20% weight)
- **`getSignsDueForReview()`**: Returns signs with `nextReview <= today`, sorted most overdue first

### Python Scripts Reference

| Script | Purpose |
|--------|---------|
| `python_code/extract_landmarks_from_video.py` | Extract MediaPipe landmarks from videos |
| `python_code/convert_landmarks.py` | Convert parquet data to JSON (legacy) |
| `python_code/convert_to_tfjs.py` | Convert PyTorch model to TensorFlow.js format |

### Sign Browser Features

**`SignBrowserPage`** (`/dictionary`) is the standalone sign library:
- Category filters: All, A–Z, Numbers, Months, Common, Greetings (8), Family (5), Verified only (100)
  - Greetings and Family are derived from hardcoded sets (not a metadata category)
  - Verified only = signs where `source !== 'ai_generated'` in metadata.json
- A–Z sidebar for jump navigation
- Search bar — filters by sign name in real time
- Cards grouped by first letter; one playing at a time
- IntersectionObserver mounts a card's `SignAnimator` (and holds its sign data) only within 300px of the viewport or while it plays, and releases both when scrolled away, so canvases don't pile up as the page is scrolled (about 16 mounted at a time, not all 100). Space on a card doesn't scroll the page
- AI badge on unverified signs
- **Search** (`src/utils/signSearch.ts`, instant and offline): matches a sign's name or key (`toSignKey`: `3` → three; `thank you`, `thank-you` and `thankyou` → thank_you), same-meaning words, inflections (raw and stemmed forms compared on both sides, so friends → friend and reading → read without breaking morning or scared), group names (months, numbers and letters from `metadata.json` categories; the learning levels' names, such as feelings, questions, greetings and places, from `LEVELS`) and, only when nothing else matched, close spellings (4+ letters, never towards a single-letter sign: tomorow → tomorrow). A search is one ranked list (exact, then alias, stem, prefix, substring from 3 letters, group, phrase word, typo), not A–Z groups; a card shows why it matched when that isn't its name ("matches “restroom”", "Months", "close spelling"). A category tab that hides every match offers "Show N matches in all signs". Aliases are `src/constants/signAliases.ts`, reviewed by hand: `same` (a normal match; some follow ASL, e.g. eat → FOOD, must → NEED) and `related` (dad → family), which never count as a match and appear under "Related in the library" only when nothing matched. `signAliases.test.ts` enforces the rules (lowercase, no duplicates, no alias that is itself a sign, a same-meaning word on one sign only, not both same and related). Covered by `signSearch.test.ts` and `SignBrowserPage.test.tsx`
- Punctuation alone ("?", "fs-") finds nothing. A search with no match offers "Translate "<word>" with AI →" (`/translate?q=`). Opened from ⌘K or the header's Search… (`state.focusSearch`), the search box takes focus once; a plain visit doesn't focus it (no keyboard popping up on phones). Covered by `src/components/__tests__/SignBrowserPage.test.tsx`

### Animation Renderer Features

- Canvas-based MediaPipe landmark visualization
- Body skeleton (pose), hands, face with connections
- Hand zoom panel (bottom-right corner) for detail
- Face estimation from shoulders when face not detected
- Dark/light mode support
- Mobile responsive (hand zoom scales/hides on small screens)

---

## Live Camera ASL Recognition

The app includes a browser-based live camera feature for real-time ASL fingerspelling and number recognition.

### Camera Feature Architecture

**Entry Point:** `src/components/camera/CameraPage.tsx`

The camera feature runs entirely in the browser using:
- **MediaPipe Hands** - Real-time hand landmark detection (21 3D landmarks per hand)
- **TensorFlow.js** - Browser-based ML inference for ASL classification
- **getUserMedia API** - Camera access with front/back switching

### Model Details

**Location:** `public/models/asl-classifier/`
```
public/models/asl-classifier/
├── model.json          # TensorFlow.js model topology
├── group1-shard1of1.bin  # Model weights (~210KB)
├── labels.json         # Class labels ["0", "1", ..., "9", "a", "b", ..., "z"]
└── scaler.json         # StandardScaler params {mean: [], scale: []}
```

**Model Specifications** (retrained November 2026 in the separate `alphanum-cld` project; its `reports/REPORT.md` has the full evaluation):
- Input: 63 features: the Hand Landmarker's 21 `worldLandmarks` × xyz (the same tracker file and 0.7 thresholds as `useHandDetection`), then `(v - mean) / scale` from `scaler.json`
- Model: MLP 63 → 256 → 128 → 36, logits out (the app applies softmax). Trained with mirroring, so left and right hands score alike
- Output: 36 classes (digits 0-9 + letters A-Z), `labels.json` order unchanged
- Training data: Massey (5 signers), ASL-HG (10 participants), Surrey "Spelling It Out" (5 signers), Arda Mavi digits and grassknoted ASL Alphabet (no signer labels: one group each), with near-duplicates removed (45,708 samples). ASL-HG pictures filed under two participants are dropped
- **Accuracy on people the model never saw** (leave one signer group out): **91%** averaged over the five datasets, leaving out the classes a single frame cannot tell apart; 84% with them; 82.4% pooled over all samples (weighted towards the two video-frame datasets). On a whole dataset it never saw: 77% (86% leaving those classes out). Quote these, never a random-split figure (the previous model's 95.5% came from a split that leaked test data)
- **Classes a single frame can't separate**: 2/V, 6/W, 9/F and 0/O are the same handshape in ASL (about half of each pair is read as its partner); J and Z need motion (Z is read as 1 most of the time)
- All of this is on still photos and video frames from those datasets, not yet on the app's live camera
- Format: TensorFlow.js LayersModel, exported directly from PyTorch; checked in TF.js 4.22 against PyTorch on 200 inputs (same top-1 on all, largest probability difference 3×10⁻⁷)

### Camera Components

| Component | File | Purpose |
|-----------|------|---------|
| CameraPage | `CameraPage.tsx` | Main orchestrator, state management |
| CameraView | `CameraView.tsx` | Video element + landmark canvas overlay |
| PredictionDisplay | `PredictionDisplay.tsx` | Floating card showing current prediction |
| CameraControls | `CameraControls.tsx` | Bottom bar: back, sound toggle, flip camera |
| HandGuide | `HandGuide.tsx` | Visual positioning guide when no hand detected |
| SessionStats | `SessionStats.tsx` | Signs recognized + session time counter |
| CameraTutorial | `CameraTutorial.tsx` | First-time user onboarding (4 steps) |

### Camera Hooks

| Hook | File | Purpose |
|------|------|---------|
| useCamera | `useCamera.ts` | getUserMedia management, front/back switching |
| useHandDetection | `useHandDetection.ts` | MediaPipe Hands integration, landmark extraction |
| useASLClassifier | `useASLClassifier.ts` | TensorFlow.js model loading and inference |
| useSoundEffects | `useSoundEffects.ts` | Web Audio API sound effects |

### Prediction Pipeline

```
1. Video Frame → useCamera (15 FPS throttled)
2. Frame → MediaPipe Hands → 21 3D landmarks
3. Landmarks → Normalize with scaler.json (StandardScaler)
4. Normalized features → TensorFlow.js model → prediction + confidence
5. Prediction → PredictionBuffer (5-frame rolling window, 60% threshold)
6. Stable prediction → Display + spelling logic
```

### Spelling Mode

Hold a sign steady for 1 second to add it to the spelled word:

```typescript
// CameraPage.tsx - Timestamp-based hold detection
const letterHoldStartRef = useRef<number | null>(null);
const LETTER_HOLD_THRESHOLD = 1000; // 1 second

predictionBuffer.add(result.label, result.confidence);
const stable = predictionBuffer.getStable();   // { label, confidence } or null
if (stable) {
  // stable.confidence = mean over the frames that agree on stable.label
  if (stable.label === lastAddedLetterRef.current || stable.confidence <= 0.8) {
    letterHoldStartRef.current = null;          // the hold restarts from scratch
  } else {
    letterHoldStartRef.current ??= Date.now();
    const elapsed = Date.now() - letterHoldStartRef.current;
    setHoldProgress(Math.min(elapsed / LETTER_HOLD_THRESHOLD, 1));
    if (elapsed >= LETTER_HOLD_THRESHOLD) {
      setSpelledLetters(prev => [...prev, stable.label]);
      // Reset and play sound
    }
  }
}
```

**Spelling Controls** (one set, in the right panel; there is no overlay copy on the video):
- Space (between words; the next word may start with the letter just signed)
- Backspace (remove last letter)
- Copy to clipboard (toast confirms)
- Speak (text-to-speech, where the browser has it)
- Clear all

"Avg confidence" is the mean confidence of the signs added this session, not the live value

### Prediction Smoothing

`src/utils/predictionBuffer.ts`:

```typescript
class PredictionBuffer {
  private buffer: { label: string; confidence: number }[] = [];
  private size = 5;          // Window size
  private threshold = 0.6;   // 60% agreement needed

  add(prediction: string, confidence = 1): void { ... }

  getStable(): { label: string; confidence: number } | null {
    // The mode, if it appears in 60%+ of the buffer, with the mean
    // confidence of the frames that agree on it
  }

  getStablePrediction(): string | null { ... }   // label only
}
```

### Camera State Machine

```typescript
type CameraState = 'loading' | 'permission' | 'active' | 'error';

// State is derived from other values (no useEffect)
const state: CameraState = (() => {
  if (isLoading) return 'loading';    // Models loading
  if (error) return 'error';          // Camera/model error
  if (!cameraReady) return 'permission';  // Requesting camera
  return 'active';                    // Recognition running
})();
```

### Sound Effects

`src/hooks/useSoundEffects.ts`:
- Web Audio API oscillator-based sounds
- `letterAdded`: Short beep when letter added to spelling
- `success`: Ascending chord for achievements
- `error`: Low tone for errors
- Toggle stored in localStorage (`asl_sound_effects_enabled`)

### Tutorial System

`src/components/camera/CameraTutorial.tsx`:
- 4-step onboarding for first-time users
- Tracks completion in localStorage (`asl_camera_tutorial_seen`)
- Steps: Show Hand → Sign Letters → Hold to Spell → Copy & Speak

### Sign Mode (experimental; internally "phrase mode")

`/camera` has a **Letters / Signs** switch (`CameraPage` wrapper; `/camera?mode=signs`, and the older `?mode=phrases`, open sign mode directly: `modeFromSearch` in `src/utils/cameraMode.ts`). It was renamed from "Phrases" in v1.0.1 because the model recognizes individual signs (trained and measured on single signs, not validated on real phrases); the internal names (`PhraseMode`, mode id `'phrases'`, `useSignPhraseModel`, `public/models/sign-phrases/`, the `phrases05`/`phrases07` bundle names) are unchanged. Letters is the fingerspelling mode above (`SpellingMode`); Signs is the lazy-loaded `src/components/camera/PhraseMode.tsx`, which runs a CTC model (250 glosses + blank) from the separate model repo. The integration contract is `instructions.md` in that repo.

- **Two bundles** (`PHRASE_BUNDLES` in `useSignPhraseModel.ts`; a bundle is one folder and is never mixed with another): `public/models/sign-phrases/` is **frozen phrases07** (contract v4, with `ATTRIBUTION.md`, which must stay served and linked: PopSign ASL is CC BY 4.0), and `public/models/sign-phrases/phrases05/` is the previous model (legacy contract). `.gitignore` ignores `*.onnx` with exceptions for these two; a new bundle folder needs to match the exception, because `vite.config.ts` reads every bundle and a missing file fails the build. Each has `sign_ctc.onnx` (27 MB, input `features (1, T, 788)`, 8 ≤ T ≤ 512), `labels.json`, `preprocess.json`. The **Model** control in phrase mode switches between them (saved in `localStorage` as `asl_phrase_model`). `DEFAULT_PHRASE_BUNDLE` is still `phrases05`: frozen phrases07 has not passed a live camera check yet. `UNSURE_BELOW` (0.7) is measured for frozen phrases07 in the model repo's `exports/frozen-phrases07/sign_reliability.json` (85% of single signs at or above it are right, 32% of those below); phrases05 shares the value. It is not validated for signs inside phrases or on a live camera
- `src/utils/signPhrase.ts`: pure preprocessing/decoding — `segmentIndices` (frames with a pose, first..last with a hand), `decodeWithScores` (greedy CTC plus a pooled score and two runners-up per sign, as defined in the export's `sign_reliability.json`; a score under `UNSURE_BELOW` = 0.7 is shown as "Not sure", and the score is the model's own, not the chance of being right), `buildFeatures` (order is fixed by the export contract in the model repo's `browser_fixtures.py`: nose origin → hold-fill → subsample over 384 frames → Δ1; presence is the kept frame's actual detection), `decodeGreedy`, `assignHandSlots`, `keepDominantHand` (experimental **one-hand mode**, off by default: nulls the less active or unchosen hand and re-trims; the Hands control in the UI switches between Both / One (auto) / Left only / Right only so the two can be compared), `PhraseSegmenter` (segment ends after 1 s without a hand, and also at a gap of 1 s or more between frames, or a clock that goes back: a hidden tab stops the frame loop, and keeping the late frame would make the 30 fps resample fill the whole gap), `toRecording` (fixture-format export)
- **Frame rate**: `resampleFrames(frames, times)` is the first step for live input: the export contract's timing rule (`preprocess.json` `frame_rate`; `resamplePlan`/`applyResamplePlan` port the model repo's `browser_fixtures.resample_plan`/`apply_plan`, pinned exactly by `timing_vectors.json`). 30 fps grid by capture timestamp; capture at 28.5 fps or faster takes the nearest frame, slower capture is interpolated, a tick within 0.5 ms of a frame takes that frame. Frame times are the video's own clock (`video.currentTime`), rounded to 0.001 ms from the first frame. The segmenter keeps pose-less frames (all parts null) so the stream's timing is intact. Saved recordings are in the model repo's format: raw captured `frames` plus `timestamps_ms` (float32 landmarks and the same times the app resampled with, so a recording replays to the same model input bit for bit under either contract); `model`, `frame_rate` and the capture `fps` are in `meta`
- **Contract versions**: `preprocess.json`'s `contract_version` selects preprocessing (`src/utils/signPhraseContract.ts`; missing = `legacy`, the installed phrases05). Under `v4`, `buildFeatures(..., trim=true)` hold-fills over the whole clip and **then** trims to the hand span, as Python does; `legacy` trims first. Pinned by the `face_lost_in_span` fixture. For this the `PhraseSegmenter` keeps context: a segment holds up to a second before the first hand and the frames after the last one, and `PhraseMode` always calls `buildFeatures(..., trim=true)`
- Model switch in `PhraseMode`: the full-screen loader is for the first load only; switching bundles keeps the camera view and stream ("Loading <model>…"), and the overlay is cleared while the loop waits. The auto-start effect skips a camera that is on (`cameraReady || cameraLoading`, read through a ref): it must **not** depend on `cameraReady`, because a flip makes `useCamera` restart itself, dropping `isReady` first, and the effect would open a second request that cancels the first. A flip during a model load keeps the `<video>` mounted for the same reason. When a model or the landmarkers fail, the camera is stopped (the error view has no `<video>`). Covered by `src/components/camera/__tests__/PhraseMode.test.tsx`
- `src/hooks/useHolisticLandmarks.ts`: Pose + Hand (`numHands: 2`) + Face landmarkers, session singleton. Uses `landmarks` (image coordinates) on the **raw, unmirrored** frame, **centre-cropped to 3:4 portrait** (`portraitCrop`) because the model was trained on portrait video; the stage is 3:4 so the user sees exactly the crop, and the display is mirrored with CSS only. `shoulderRatio` (≈ 0.40 when framing matches training) is shown per segment. Hand slots come from distance to pose wrists 15/16, **never** MediaPipe's handedness label
- `src/hooks/useSignPhraseModel.ts`: `onnxruntime-web/wasm` session singleton, single-threaded. Vite emits the runtime's `.wasm` to `/assets` (same-origin, no CSP change); `optimizeDeps.exclude: ['onnxruntime-web']` in `vite.config.ts` keeps that URL working in dev
- Tests: `signPhraseContract.test.ts` checks frozen phrases07 against `src/test/fixtures/frozen-phrases07/` (the export's fixtures, gzipped): fixture and served-file checksums against the export's `SHA256SUMS`, provenance/segment/subsample exact, features bit-exact, logits < 1e-3 in onnxruntime-web, decode exact. `signPhrase.test.ts` checks the phrases05 bundle against `src/test/fixtures/phrases05/` (features < 1e-5, logits < 1e-3, decode exact) and the timing plans. **When a model is re-exported, replace its model files and its fixtures together**
- **Try signing** (`PhraseVocabulary.tsx`): six suggestions, `SUGGESTED_SIGNS` (please, drink, dad, sick, read, milk), each read correctly ≥ 87% of the time by **both** bundles on signers not seen in training (the exports' `sign_reliability.json`, `exact`, n ≥ 55), none commonly confused with another in the list; re-check them when a model is re-exported (a test checks they are still in both `labels.json`). Under it, a searchable list of the loaded bundle's whole vocabulary (`useSignPhraseModel` returns `labels`)
- Each attempt can be labelled and saved as JSON (landmarks only) to send back to the model repo for scoring. The "Last segment" timing and the Attempts list sit in a collapsed **Diagnostics & evaluation** `<details>` (open state saved as `asl_phrase_diagnostics_open`); the framing (shoulder ratio) warning stays outside it, since it tells the user what to change

### Performance Optimizations

- **Frame Rate Throttling**: 15 FPS (configurable via `TARGET_FPS`)
- **requestAnimationFrame**: Smooth animation loop with cleanup
- **Lazy Loading**: Camera page is lazy-loaded (~400KB gzipped for TensorFlow.js)
- **Session-Level Model Singleton**: Both `useHandDetection` and `useASLClassifier` use module-level singletons — models load once per browser session and survive React unmounts/remounts (e.g. navigating away and back). Concurrent hook mounts coalesce onto one `loadPromise`; failed loads reset the promise so the next mount can retry.
- **Mounted Check**: `isCurrent` flag prevents state updates after unmount
- **Async Inference**: `predict()` uses `await probabilities.data()` (non-blocking) instead of `dataSync()` to keep the camera feed responsive during GPU computation

### LocalStorage Keys

```typescript
SOUND_EFFECTS_KEY: 'asl_sound_effects_enabled'  // Sound toggle
TUTORIAL_KEY: 'asl_camera_tutorial_seen'        // Tutorial completed
MODEL_KEY: 'asl_phrase_model'                   // Phrase mode: chosen model bundle
```

### Accessibility

- Screen reader announcements via `announceToScreenReader()`
- ARIA live regions for prediction updates
- Keyboard-accessible controls
- Focus management on state changes
- Reduced motion support

### Model Conversion (Development)

The current model is trained and exported by the separate `alphanum-cld` project (`scripts/train.py --eval` for the leave-one-signer-out and leave-one-dataset-out evaluation, `--final` to train on everything and write the four TF.js files, `scripts/verify_tfjs.mjs` to compare TF.js with PyTorch). To update the app, copy its `output/asl-classifier/` files over `public/models/asl-classifier/` (the service worker's `MODEL_FILES` names stay the same, so pages switch to the new bundle as a whole).

The old `alphabet_translate/` scripts (PyTorch → ONNX → TensorFlow → TF.js, still in `.gitignore`) produced the previous model and are no longer used.

### Adding Support for More Signs

To extend beyond 36 classes (A-Z, 0-9):

1. **Collect training data** with additional signs
2. **Retrain PyTorch model** with new classes
3. **Update labels.json** with new class names
4. **Convert to TensorFlow.js** format
5. **Replace files** in `public/models/asl-classifier/`
6. **No code changes needed** - labels loaded dynamically

### Troubleshooting

**Camera Permission Denied:**
- Check browser settings for camera permissions
- Ensure HTTPS in production (required for getUserMedia)

**Model Load Failed:**
- Verify model files exist in `public/models/asl-classifier/`
- Check browser console for TensorFlow.js errors
- Ensure WebGL is enabled

**Low Recognition Accuracy:**
- Improve lighting conditions
- Position hand clearly in frame
- Check for webcam quality issues

---

## Error Handling & Resilience

### React Error Boundary

The app uses a global Error Boundary (`src/components/ErrorBoundary.tsx`) to catch React rendering errors:

```tsx
// Wrapped in src/main.tsx
<ErrorBoundary>
  <ThemeProvider>
    <AppProvider>
      <App />
    </AppProvider>
  </ThemeProvider>
</ErrorBoundary>
```

**Features:**
- Catches rendering errors and displays recovery UI
- Shows error details in development mode only
- Three recovery options: Refresh Page, Go to Home, Try Again
- Styled with M3E glassmorphism

### Code Splitting & Lazy Loading

Heavy components are lazy-loaded for faster initial page load:

```tsx
// src/App.tsx
const Admin = lazy(() => import('./components/Admin'));
const LearnPage = lazy(() => import('./components/learn/LearnPage'));
const CameraPage = lazy(() => import('./components/camera/CameraPage'));

// Usage with Suspense
<Suspense fallback={<PageLoader />}>
  <Admin />
</Suspense>
```

**Lazy-loaded components:**
- `Admin` - Admin dashboard (~11KB gzipped)
- `LearnPage` - Learning feature (~12KB gzipped)
- `CameraPage` - Camera recognition (~400KB gzipped, includes TensorFlow.js)

### Memory Leak Prevention

Components use proper cleanup patterns:

```tsx
// Timer cleanup with refs
const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
const isMountedRef = useRef(true);

useEffect(() => {
  isMountedRef.current = true;
  return () => {
    isMountedRef.current = false;
    if (timerRef.current) clearTimeout(timerRef.current);
  };
}, []);

// AbortController for fetch requests
const abortControllerRef = useRef<AbortController | null>(null);

useEffect(() => {
  abortControllerRef.current = new AbortController();
  fetch(url, { signal: abortControllerRef.current.signal });
  return () => abortControllerRef.current?.abort();
}, []);
```

### Virtualization

SignBrowser uses IntersectionObserver for lazy rendering:

```tsx
const SignCard = memo(({ sign }) => {
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '100px' }
    );
    // ...
  }, []);
});
```

---

## Accessibility Features

### Focus Indicators

Global focus styles in `src/styles/global.css`:

```css
:focus-visible {
  outline: 2px solid var(--md-sys-color-primary);
  outline-offset: 2px;
  box-shadow: 0 0 0 4px hsla(205, 90%, 55%, 0.2);
}
```

### ARIA Support

- `aria-disabled` used instead of `disabled` for locked levels (allows focus for screen readers)
- `aria-label` on all interactive elements
- `aria-live` regions for dynamic content updates
- Proper heading hierarchy

### Keyboard Navigation

- All interactive elements are keyboard accessible
- Skip links for main content
- Escape key closes modals
- Arrow key navigation in grids

### Reduced Motion

```css
@media (prefers-reduced-motion: reduce) {
  * { animation: none !important; transition: none !important; }
}
```

---

## Theme System

### Auto Theme Detection

The app automatically follows system preference with manual override option:

```tsx
// src/contexts/ThemeContext.tsx
const [theme, setTheme] = useState<'light' | 'dark' | 'auto'>('auto');

// System preference detection
const prefersDark = window.matchMedia('(prefers-color-scheme: dark)');
```

**Theme Options:**
- `auto` - Follows system preference (default)
- `light` - Force light mode
- `dark` - Force dark mode
- `high-contrast` - Enhanced contrast for accessibility

### Theme Controls on Home Page

ThemeSwitcher is displayed in the global app header for easy access:

```tsx
// src/components/Layout.tsx
<ThemeSwitcher />
```

---

## Admin Dashboard

### Access

- URL: `/admin` or append `?admin=true` to any URL
- Password: set via the `ADMIN_PASSWORD` environment variable. There is no default: without it `/admin` answers 503 (docker-compose sets `admin123` for local development)

### Features

- **Feedback Management** - View, filter, search all user feedback
- **Analytics Dashboard** - Unique users, popular searches, usage patterns
- **Privacy-Preserving** - All user data anonymized with IP hashing

### Styling

Admin uses the same Calm design system with glassmorphism effects matching the rest of the app. See `src/components/Admin.css` for styling.
