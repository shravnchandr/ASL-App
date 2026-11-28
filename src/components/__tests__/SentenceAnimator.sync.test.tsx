import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnimationStep } from '../../utils/animationSteps';
import type { SentenceAnimatorHandle } from '../SentenceAnimator';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The player shows its sign and settings; "end" finishes the current sign
vi.mock('../learn/SignAnimator', () => ({
    SignAnimator: (p: { signData: { sign: string } | null; isPlaying: boolean; playbackSpeed: number; mirrored?: boolean; onAnimationEnd?: () => void }) => (
        <div>
            <span data-testid="player">{p.signData?.sign ?? 'none'} {p.isPlaying ? 'playing' : 'stopped'} {p.playbackSpeed}x {p.mirrored ? 'mirrored' : 'facing'}</span>
            <button data-testid="end" onClick={() => p.onAnimationEnd?.()} />
        </div>
    ),
}));
vi.mock('../../utils/signDataLoader', () => ({
    loadSignData: async (key: string) => (key === 'nothing' ? null : { sign: key, frames: [], frame_count: 1, fps: 30 }),
}));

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

// Card 0 "hello", card 1 fingerspelled A-B, card 2 has no animation, card 3 "please"
const steps: AnimationStep[] = [
    { key: 'hello', label: 'HELLO', isFingerspelled: false, signIndex: 0 },
    { key: 'a', label: 'A', isFingerspelled: true, signIndex: 1 },
    { key: 'b', label: 'B', isFingerspelled: true, signIndex: 1 },
    { key: 'nothing', label: 'NOTHING', isFingerspelled: false, signIndex: 2 },
    { key: 'please', label: 'PLEASE', isFingerspelled: false, signIndex: 3 },
];

let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage());
    container = document.createElement('div');
    document.body.append(container);
});

afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    container.remove();
    vi.unstubAllGlobals();
    vi.resetModules();
});

async function mount() {
    const { SentenceAnimator } = await import('../SentenceAnimator');
    const ref = createRef<SentenceAnimatorHandle>();
    const active: (number | null)[] = [];
    let playable: number[] = [];
    await act(async () => {
        root = createRoot(container);
        root.render(
            <SentenceAnimator
                ref={ref}
                words={steps}
                onActiveSignChange={i => active.push(i)}
                onPlayableSignsChange={s => { playable = [...s].sort(); }}
            />,
        );
    });
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    return { ref, active, playable: () => playable };
}

const player = () => container.querySelector('[data-testid="player"]')!.textContent;
const end = () => container.querySelector<HTMLButtonElement>('[data-testid="end"]')!.click();
const option = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('.sentence-animator__option')].find(b => b.textContent === label)!;

describe('SentenceAnimator and the sign cards', () => {
    it('reports which cards can play, and plays a card\'s sign on request', async () => {
        const { ref, active, playable } = await mount();
        expect(playable()).toEqual([0, 1, 3]); // card 2 has no animation
        expect(ref.current!.playSign(2)).toBe(false);

        await act(async () => { ref.current!.playSign(1); });
        expect(player()).toMatch(/^a playing/); // a fingerspelled card starts at its first letter
        expect(active.at(-1)).toBe(1);

        await act(async () => { end(); });   // A -> B, still card 1
        expect(player()).toMatch(/^b playing/);
        expect(active.at(-1)).toBe(1);
        await act(async () => { end(); });   // B -> (skip card 2) -> please, card 3
        expect(player()).toMatch(/^please playing/);
        expect(active.at(-1)).toBe(3);
        await act(async () => { end(); });   // finished: idle, no card active
        expect(active.at(-1)).toBeNull();
    });

    it('loops back to the first sign when Loop is on', async () => {
        const { ref, active } = await mount();
        await act(async () => { option('Loop').click(); });
        await act(async () => { ref.current!.playSign(3); });
        await act(async () => { end(); });
        expect(player()).toMatch(/^hello playing/);
        expect(active.at(-1)).toBe(0);
    });

    it('rests on a sign with an animation when playback ends, even if the first has none', async () => {
        const { SentenceAnimator } = await import('../SentenceAnimator');
        const words: AnimationStep[] = [
            { key: 'nothing', label: 'NOTHING', isFingerspelled: false, signIndex: 0 },
            { key: 'hello', label: 'HELLO', isFingerspelled: false, signIndex: 1 },
        ];
        await act(async () => { root = createRoot(container); root.render(<SentenceAnimator words={words} />); });
        await act(async () => { await new Promise(r => setTimeout(r, 0)); });
        await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Play sentence"]')!.click(); });
        await act(async () => { end(); });
        expect(player()).toMatch(/^hello stopped/); // not a blank canvas
    });

    it('plays at the chosen speed and orientation, and remembers them', async () => {
        await mount();
        expect(player()).toContain('1x mirrored');
        await act(async () => { option('0.5×').click(); });
        await act(async () => { option('Mirror').click(); });
        expect(player()).toContain('0.5x facing');
        expect(JSON.parse(localStorage.getItem('asl_player_prefs')!)).toEqual({ speed: 0.5, loop: false, mirrored: false });
    });
});
