import { afterEach, describe, expect, it, vi } from 'vitest';
import { announceToScreenReader } from '../accessibility';

afterEach(() => { vi.useRealTimers(); });

describe('announceToScreenReader', () => {
    it('reuses one live region per priority, and repeats a repeated message', () => {
        vi.useFakeTimers();
        announceToScreenReader('Added A to spelling');
        vi.advanceTimersByTime(60);
        announceToScreenReader('Added A to spelling');
        expect(document.querySelectorAll('[aria-live="polite"]')).toHaveLength(1);
        const region = document.querySelector('[aria-live="polite"]')!;
        expect(region.textContent).toBe(''); // cleared, so the same text is spoken again
        vi.advanceTimersByTime(60);
        expect(region.textContent).toBe('Added A to spelling');

        announceToScreenReader('Error: camera blocked', 'assertive');
        vi.advanceTimersByTime(60);
        expect(document.querySelector('[aria-live="assertive"]')!.textContent).toBe('Error: camera blocked');
    });

    it('recovers when something removed its region', () => {
        vi.useFakeTimers();
        document.body.innerHTML = '';  // e.g. a test or a page reset clearing the body
        expect(() => announceToScreenReader('Hello')).not.toThrow();
        vi.advanceTimersByTime(60);
        expect(document.querySelector('[aria-live="polite"]')!.textContent).toBe('Hello');
    });
});
