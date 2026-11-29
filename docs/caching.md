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

## Gemini Context Cache (removed)

The pipeline no longer uses Gemini's explicit context cache (removed in November 2026; it was off by default). It was billed for every hour it existed, each container start created a new one, and the single translation call's instructions change per request (the verified-sign block), which an explicit cache can't hold. Repeat phrases are served from the translation cache above at no cost.

Lifetime request and token counts, fallback answers and corrective calls are exposed via `asl_graph.get_stats()` and logged per request to stdout.

---

## Frontend Session Cache

Translation results are cached in `sessionStorage` keyed by `asl_result:<lowercased-query>`. On every new search, the cache is checked before hitting the backend. Refreshing the page restores results instantly without a re-call.
