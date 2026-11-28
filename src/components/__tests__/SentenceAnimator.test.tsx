import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnimationStep } from '../../utils/animationSteps';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Shows which sign the player holds
vi.mock('../learn/SignAnimator', () => ({
    SignAnimator: ({ signData }: { signData: { sign: string } | null }) => <div data-testid="player">{signData?.sign ?? 'none'}</div>,
}));
// Library signs load after a tick; "nothing" has no animation
const pending: (() => void)[] = [];
vi.mock('../../utils/signDataLoader', () => ({
    loadSignData: (key: string) => new Promise(resolve => {
        pending.push(() => resolve(key === 'nothing' ? null : { sign: key, frames: [], frame_count: 1, fps: 30 }));
    }),
}));

const steps = (...keys: string[]): AnimationStep[] => keys.map((key, signIndex) => ({ key, label: key, isFingerspelled: false, signIndex }));
let root: Root | undefined;

afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    pending.length = 0;
});

describe('SentenceAnimator', () => {
    it('starts over, without a false "none available", when the words change', async () => {
        const { SentenceAnimator } = await import('../SentenceAnimator');
        const container = document.createElement('div');
        const first = steps('hello', 'thank_you', 'please');
        await act(async () => { root = createRoot(container); root.render(<SentenceAnimator words={first} />); });
        expect(container.textContent).toContain('Loading animations');
        expect(container.textContent).not.toContain('No sign animations available');
        await act(async () => { pending.splice(0).forEach(r => r()); });

        // Play through to the third sign
        const chips = () => [...container.querySelectorAll<HTMLButtonElement>('.sentence-animator__word-chip')];
        await act(async () => { chips()[2].click(); });
        expect(container.querySelector('[data-testid="player"]')!.textContent).toBe('please');

        // A shorter translation whose first word has no animation
        const second = steps('nothing', 'sorry');
        await act(async () => { root!.render(<SentenceAnimator words={second} />); });
        expect(container.textContent).toContain('Loading animations');
        expect(container.querySelector('.sentence-animator__word-chip--active')).toBeNull();
        await act(async () => { pending.splice(0).forEach(r => r()); });

        expect(container.querySelector('[data-testid="player"]')!.textContent).toBe('sorry');
        expect(container.querySelector('.sentence-animator__word-chip--active')).toBeNull(); // idle again
    });
});
