# Caching

The app uses three layers of caching at different points in the request lifecycle.

---

## Translation Cache (dual-layer)

Every `/translate` response is cached keyed by the lowercased query string.

### In-Memory LRU (always active)

- `_MemoryCache` in `cache.py` — OrderedDict-based LRU with TTL expiry
- Max 256 entries; entries expire based on `CACHE_TTL` (default: 3600 seconds)
- No configuration needed; works on free-tier hosts with no Redis

### Redis (optional, persists across restarts)

1. Set `REDIS_URL` in your environment (e.g. `redis://localhost:6379`)
2. Optionally set `CACHE_TTL` (seconds)
3. Writes go to both Redis and memory; reads check Redis first, then memory

Redis is optional — if unavailable, the app falls back to the in-memory cache transparently.

---

## Gemini Context Cache (pipeline-level)

**Off by default.** Set `ENABLE_GRAMMAR_CACHE=true` to turn it on. An explicit cache is billed for every hour it exists, and each container start creates a new one, so on a scale-to-zero host with little traffic it costs more than the discount on cached input saves. Gemini 2.5 models also discount a repeated prompt prefix on their own (implicit caching), and free-tier keys may not be able to create explicit caches. Turn it on only with steady traffic on one warm container, after checking current Gemini pricing.

When on, the Grammar Agent's system prompt (~1,400 tokens) is uploaded to Gemini's server-side cache at app startup with a 24-hour TTL, and deleted on shutdown. Requests reference the cache instead of re-sending the full prompt.

- Cached tokens are billed at a fraction of the normal input rate, plus an hourly storage charge while the cache exists
- Falls back to the inline prompt gracefully if the cache expires or is unavailable
- Bypassed automatically for custom API key requests (the cache is tied to the server key)
- **Changing `_GRAMMAR_SYSTEM_PROMPT` in `pipeline.py` invalidates the cache** — it recreates automatically on the next request after a restart

Cache hit rate and lifetime token stats are exposed via `asl_graph.get_stats()` and logged per-request to stdout.

---

## Frontend Session Cache

Translation results are cached in `sessionStorage` keyed by `asl_result:<lowercased-query>`. On every new search, the cache is checked before hitting the backend. Refreshing the page restores results instantly without a re-call.
