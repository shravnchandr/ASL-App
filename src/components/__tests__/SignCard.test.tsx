import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { ASLSign } from '../../types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../learn/SignAnimator', () => ({
    SignAnimator: ({ signData }: { signData: { sign: string } | null }) => <div data-testid="player">{signData?.sign}</div>,
}));
// Each load waits until the test answers it
const answers: Record<string, () => void> = {};
vi.mock('../../utils/signDataLoader', async importOriginal => ({
    ...await importOriginal<typeof import('../../utils/signDataLoader')>(),
    loadSignData: (key: string) => new Promise(resolve => {
        answers[key] = () => resolve({ sign: key, frames: [], frame_count: 1, fps: 30 });
    }),
}));

const sign = (word: string): ASLSign => ({
    word, simple_description: '', hand_shape: '', location: '', movement: '', non_manual_markers: '',
});

describe('SignCard', () => {
    it("keeps the current sign's animation when the previous one loads late", async () => {
        const { SignCard } = await import('../SignCard');
        const container = document.createElement('div');
        const root = createRoot(container);
        const draw = (word: string) => root.render(<MemoryRouter><SignCard sign={sign(word)} index={0} totalCount={1} /></MemoryRouter>);
        await act(async () => { draw('HELLO'); });
        await act(async () => { draw('PLEASE'); });
        await act(async () => { answers.please(); });
        await act(async () => { answers.hello(); }); // the old sign's answer arrives last
        expect(container.querySelector('[data-testid="player"]')?.textContent).toBe('please');
        act(() => root.unmount());
    });

    it('plays its sign in the sentence animation, and shows when it is the one playing', async () => {
        const { SignCard } = await import('../SignCard');
        const container = document.createElement('div');
        const root = createRoot(container);
        const onPlay = vi.fn();
        const draw = (isActive: boolean, play?: () => void) => root.render(
            <MemoryRouter><SignCard sign={sign('HELLO')} index={0} isActive={isActive} onPlay={play} /></MemoryRouter>,
        );
        await act(async () => { draw(false); });
        expect(container.querySelector('button[aria-label*="sentence animation"]')).toBeNull(); // nothing to play

        await act(async () => { draw(false, onPlay); });
        const play = container.querySelector<HTMLButtonElement>('button.sign-card__anim-panel--playable')!;
        expect(play.getAttribute('aria-label')).toBe('Play "HELLO" in the sentence animation');
        play.click();
        expect(onPlay).toHaveBeenCalledTimes(1);
        expect(container.querySelector('.sign-card--active')).toBeNull();

        await act(async () => { draw(true, onPlay); });
        expect(container.querySelector('article')!.className).toContain('sign-card--active');
        expect(container.querySelector('article')!.getAttribute('aria-current')).toBe('step');
        act(() => root.unmount());
    });
});
