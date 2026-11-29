import type { TranslateResponse } from '../types';

declare const __APP_BUILD__: string;

// sessionStorage cache of translation results (tab-scoped). Versioned so a shape
// change never revives stale results; expires like the server cache.
// Case is part of the key: "May" (the month) and "may" translate differently.
const RESULT_CACHE_PREFIX = 'asl_result:v3:';
const RESULT_CACHE_TTL_MS = 60 * 60 * 1000;
// Each entry records the build that saved it. The server's cache is keyed by the
// pipeline's revision, but this one would otherwise keep answering for up to an
// hour after a deploy (also across a reload), with the old prompt's output.
export const APP_BUILD: string = typeof __APP_BUILD__ === 'string' ? __APP_BUILD__ : 'dev';

function resultCacheKey(query: string): string {
    return RESULT_CACHE_PREFIX + query.trim().replace(/\s+/g, ' ');
}

export function readCachedResult(query: string): TranslateResponse | null {
    try {
        const raw = sessionStorage.getItem(resultCacheKey(query));
        if (!raw) return null;
        const entry = JSON.parse(raw) as { savedAt?: number; build?: string; response?: TranslateResponse };
        const r = entry.response;
        const fresh = entry.build === APP_BUILD
            && typeof entry.savedAt === 'number' && Date.now() - entry.savedAt < RESULT_CACHE_TTL_MS;
        const valid = !!r && typeof r.query === 'string' && typeof r.note === 'string'
            && Array.isArray(r.signs) && r.signs.every(s => s && typeof s.word === 'string');
        return fresh && valid ? { ...r!, query } : null;
    } catch {
        return null;  // storage blocked or corrupt entry
    }
}

export function writeCachedResult(query: string, response: TranslateResponse): void {
    try {
        dropUnusableEntries();
        sessionStorage.setItem(resultCacheKey(query), JSON.stringify({ savedAt: Date.now(), build: APP_BUILD, response }));
    } catch { /* storage blocked or full */ }
}

/** Remove entries another build saved, or that have expired: they are never read again */
function dropUnusableEntries(): void {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const key = sessionStorage.key(i);
        if (!key?.startsWith(RESULT_CACHE_PREFIX)) continue;
        try {
            const entry = JSON.parse(sessionStorage.getItem(key) ?? '') as { savedAt?: number; build?: string };
            if (entry.build === APP_BUILD && typeof entry.savedAt === 'number'
                && Date.now() - entry.savedAt < RESULT_CACHE_TTL_MS) continue;
        } catch { /* corrupt: drop it */ }
        sessionStorage.removeItem(key);
    }
}
