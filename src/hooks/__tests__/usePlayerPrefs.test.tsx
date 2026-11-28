import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayerPrefs } from '../usePlayerPrefs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function memoryStorage(): Storage {
    let store: Record<string, string> = {};
    return {
        getItem: (k: string) => store[k] ?? null,
        setItem: (k: string, v: string) => { store[k] = String(v); },
        removeItem: (k: string) => { delete store[k]; },
        clear: () => { store = {}; },
        key: (i: number) => Object.keys(store)[i] ?? null,
        get length() { return Object.keys(store).length; },
    };
}

let root: Root | undefined;

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    vi.unstubAllGlobals();
    vi.resetModules();
});

async function mountTwo() {
    const { usePlayerPrefs } = await import('../usePlayerPrefs');
    const seen: { a?: PlayerPrefs; b?: PlayerPrefs; set?: (c: Partial<PlayerPrefs>) => void } = {};
    function A() {
        const [p, set] = usePlayerPrefs();
        useEffect(() => { seen.a = p; seen.set = set; });
        return null;
    }
    function B() {
        const [p] = usePlayerPrefs();
        useEffect(() => { seen.b = p; });
        return null;
    }
    await act(async () => { root = createRoot(document.createElement('div')); root.render(<><A /><B /></>); });
    return seen;
}

describe('usePlayerPrefs', () => {
    it('defaults to normal speed, no loop, mirrored', async () => {
        const seen = await mountTwo();
        expect(seen.a).toEqual({ speed: 1, loop: false, mirrored: true });
    });

    it('shares a change with every player and saves it', async () => {
        const seen = await mountTwo();
        await act(async () => { seen.set!({ speed: 0.75, mirrored: false }); });
        expect(seen.b).toEqual({ speed: 0.75, loop: false, mirrored: false });
        expect(JSON.parse(localStorage.getItem('asl_player_prefs')!)).toEqual({ speed: 0.75, loop: false, mirrored: false });
    });

    it('ignores damaged or unknown saved values', async () => {
        localStorage.setItem('asl_player_prefs', JSON.stringify({ speed: 3, loop: 'yes', mirrored: false }));
        const seen = await mountTwo();
        expect(seen.a).toEqual({ speed: 1, loop: false, mirrored: false });
        localStorage.setItem('asl_player_prefs', '{not json');
        const again = await mountTwo();
        expect(again.a).toEqual({ speed: 1, loop: false, mirrored: true });
    });
});
