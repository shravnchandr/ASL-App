import type { SignData, SignMetadata } from '../types';

/** Fisher-Yates shuffle — returns a new array, does not mutate the input. */
export function shuffle<T>(arr: readonly T[]): T[] {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

const SIGN_CACHE_MAX = 50; // cap to prevent unbounded memory growth
const signDataCache = new Map<string, SignData>();
const pendingLoads = new Map<string, Promise<SignData | null>>();

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

/**
 * Canonical library key for a word or gloss: THANK-YOU / "Thank you" / thank_you →
 * thank_you, fs-BOSTON → boston, "3" → three. Single source of truth for file names.
 */
export function toSignKey(word: string): string {
    const key = word
        .trim()
        .toLowerCase()
        .replace(/^fs-/, '')
        .replace(/[\s-]+/g, '_')
        .replace(/[^a-z0-9_]/g, '');
    if (/^\d+$/.test(key) && Number(key) < NUMBER_WORDS.length) {
        return NUMBER_WORDS[Number(key)];
    }
    return key;
}

let metadataCache: SignMetadata | null = null;
let metadataLoad: Promise<SignMetadata> | null = null;
let metadataLoadedAt = 0;
// A sign missing from the list re-checks it at most this often: a tab left open
// across a deploy would otherwise never request a newly added animation
const METADATA_RECHECK_MS = 5 * 60 * 1000;

const BASE_PATH = '/sign-data';

export async function loadMetadata(): Promise<SignMetadata> {
    if (metadataCache) {
        return metadataCache;
    }
    // One request for concurrent callers (a translation's cards all ask at once)
    metadataLoad ??= (async () => {
        const response = await fetch(`${BASE_PATH}/metadata.json`);
        if (!response.ok) {
            throw new Error(`Failed to load metadata: ${response.status}`);
        }
        metadataCache = await response.json();
        metadataLoadedAt = Date.now();
        return metadataCache!;
    })().finally(() => { metadataLoad = null; });
    return metadataLoad;
}

/**
 * Whether the library has an animation for this key, from metadata.json.
 * AI-generated words (most of a translation) have none: asking the server for
 * them only produced 404s. Unknown when the list can't be loaded (offline before
 * it was cached), and then the file is simply tried.
 */
async function inLibrary(key: string): Promise<boolean | null> {
    try {
        if (key in (await loadMetadata()).signs) return true;
        if (Date.now() - metadataLoadedAt < METADATA_RECHECK_MS) return false;
        metadataCache = null;  // old enough to re-check: the sign may have been added since
        return key in (await loadMetadata()).signs;
    } catch {
        return null;
    }
}

export async function loadSignData(sign: string): Promise<SignData | null> {
    const key = toSignKey(sign);
    if (!key) return null;

    const cached = signDataCache.get(key);
    if (cached) {
        // LRU: re-insert so frequently used signs are evicted last
        signDataCache.delete(key);
        signDataCache.set(key, cached);
        return cached;
    }

    // Share one fetch between concurrent callers
    const pending = pendingLoads.get(key);
    if (pending) return pending;

    const load = fetchSignData(key, sign).finally(() => pendingLoads.delete(key));
    pendingLoads.set(key, load);
    return load;
}

async function fetchSignData(key: string, sign: string): Promise<SignData | null> {
    if ((await inLibrary(key)) === false) return null;  // not in the library: no request
    try {
        const response = await fetch(`${BASE_PATH}/signs/${key}.json`);
        if (!response.ok) {
            if (response.status === 404) {
                console.warn(`Sign data not found: ${sign}`);
                return null;
            }
            throw new Error(`Failed to load sign data: ${response.status}`);
        }

        const data: SignData = await response.json();
        if (signDataCache.size >= SIGN_CACHE_MAX) {
            const firstKey = signDataCache.keys().next().value; // Maps preserve insertion order
            if (firstKey !== undefined) signDataCache.delete(firstKey);
        }
        signDataCache.set(key, data);
        return data;
    } catch (error) {
        console.error(`Error loading sign data for "${sign}":`, error);
        return null;
    }
}

export async function preloadSigns(signs: string[], concurrency = 6): Promise<void> {
    for (let i = 0; i < signs.length; i += concurrency) {
        await Promise.allSettled(signs.slice(i, i + concurrency).map(loadSignData));
    }
}

export async function getDistractors(
    correctSign: string,
    count: number
): Promise<string[]> {
    const metadata = await loadMetadata();
    const allSigns = Object.keys(metadata.signs).filter(s => s !== correctSign);
    const shuffled = shuffle(allSigns);
    return shuffled.slice(0, count);
}

