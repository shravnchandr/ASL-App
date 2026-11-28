import { useCallback, useSyncExternalStore } from 'react';

/** How sign animations play, shared by every player and saved for the next visit. */
export interface PlayerPrefs {
    /** 0.5, 0.75 or 1 */
    speed: number;
    /** Sentence player: start over after the last sign */
    loop: boolean;
    /** Drawn as in a mirror (the default): your right hand copies the signer's right hand */
    mirrored: boolean;
}

export const PLAYER_SPEEDS = [0.5, 0.75, 1] as const;
const KEY = 'asl_player_prefs';
const CHANGED = 'asl:player-prefs';
const DEFAULTS: PlayerPrefs = { speed: 1, loop: false, mirrored: true };

let cached: { raw: string | null; prefs: PlayerPrefs } | null = null;

function read(): PlayerPrefs {
    let raw: string | null = null;
    try { raw = localStorage.getItem(KEY); } catch { /* storage blocked */ }
    if (cached && cached.raw === raw) return cached.prefs;  // same object: no re-render
    let prefs = DEFAULTS;
    try {
        const p = raw ? JSON.parse(raw) : null;
        if (p && typeof p === 'object') {
            prefs = {
                speed: (PLAYER_SPEEDS as readonly number[]).includes(p.speed) ? p.speed : DEFAULTS.speed,
                loop: typeof p.loop === 'boolean' ? p.loop : DEFAULTS.loop,
                mirrored: typeof p.mirrored === 'boolean' ? p.mirrored : DEFAULTS.mirrored,
            };
        }
    } catch { /* damaged value: defaults */ }
    cached = { raw, prefs };
    return prefs;
}

function subscribe(onChange: () => void): () => void {
    const onStorage = (e: StorageEvent) => { if (e.key === null || e.key === KEY) onChange(); };
    window.addEventListener(CHANGED, onChange);
    window.addEventListener('storage', onStorage);
    return () => {
        window.removeEventListener(CHANGED, onChange);
        window.removeEventListener('storage', onStorage);
    };
}

export function usePlayerPrefs(): [PlayerPrefs, (change: Partial<PlayerPrefs>) => void] {
    const prefs = useSyncExternalStore(subscribe, read, () => DEFAULTS);
    const update = useCallback((change: Partial<PlayerPrefs>) => {
        const next = { ...read(), ...change };
        try {
            localStorage.setItem(KEY, JSON.stringify(next));
        } catch {
            // Storage blocked: keep the change for this page only
            cached = { raw: null, prefs: next };
        }
        window.dispatchEvent(new Event(CHANGED));
    }, []);
    return [prefs, update];
}
