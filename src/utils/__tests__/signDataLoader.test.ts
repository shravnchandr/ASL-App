import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const METADATA = { signs: { hello: { category: 'common' }, thank_you: { category: 'common' } } };
const SIGN = (sign: string) => ({ sign, frames: [], frame_count: 1, fps: 30 });

let requests: string[];

function serve(metadataOk = true) {
    requests = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        requests.push(url);
        if (url.endsWith('/metadata.json')) {
            return metadataOk
                ? { ok: true, status: 200, json: async () => structuredClone(METADATA) }
                : { ok: false, status: 503, json: async () => ({}) };
        }
        const key = url.split('/').pop()!.replace('.json', '');
        return key in METADATA.signs
            ? { ok: true, status: 200, json: async () => SIGN(key) }
            : { ok: false, status: 404, json: async () => ({}) };
    }));
}

beforeEach(() => { vi.resetModules(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('loadSignData', () => {
    it('never requests a sign the library does not have (AI-generated words)', async () => {
        serve();
        const { loadSignData } = await import('../signDataLoader');
        expect(await loadSignData('SPAGHETTI')).toBeNull();
        expect(await loadSignData('BOSTON')).toBeNull();
        expect(requests.filter(u => u.includes('/signs/'))).toEqual([]);
    });

    it('loads library signs, from any spelling of their gloss', async () => {
        serve();
        const { loadSignData } = await import('../signDataLoader');
        expect((await loadSignData('THANK-YOU'))?.sign).toBe('thank_you');
        expect((await loadSignData('hello'))?.sign).toBe('hello');
        expect(requests.filter(u => u.includes('/signs/'))).toEqual(['/sign-data/signs/thank_you.json', '/sign-data/signs/hello.json']);
    });

    it('asks for the sign list once, even when many cards load at the same time', async () => {
        serve();
        const { loadSignData } = await import('../signDataLoader');
        await Promise.all(['hello', 'thank_you', 'spaghetti', 'cat', 'dog'].map(loadSignData));
        expect(requests.filter(u => u.endsWith('/metadata.json'))).toHaveLength(1);
    });

    it('still tries the file when the sign list cannot be loaded', async () => {
        serve(false);
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { loadSignData } = await import('../signDataLoader');
        expect((await loadSignData('hello'))?.sign).toBe('hello');
    });
});

describe('a sign added after the list was loaded', () => {
    it('is found once the list is old enough to re-check', async () => {
        serve();
        const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
        const { loadSignData } = await import('../signDataLoader');
        expect(await loadSignData('hello')).not.toBeNull();  // list loaded
        // A deploy adds "cat"
        (METADATA.signs as Record<string, object>).cat = { category: 'common' };
        try {
            expect(await loadSignData('cat')).toBeNull();  // just loaded: not re-checked
            now.mockReturnValue(1_000_000 + 6 * 60 * 1000);
            expect((await loadSignData('cat'))?.sign).toBe('cat');
            expect(requests.filter(u => u.endsWith('/metadata.json'))).toHaveLength(2);
        } finally {
            delete (METADATA.signs as Record<string, object>).cat;
        }
    });
});
