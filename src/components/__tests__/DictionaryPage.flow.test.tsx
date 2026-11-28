import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranslateResponse } from '../../types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const response = (query: string): TranslateResponse => ({
    query, note: '', asl_gloss_order: 'HELLO',
    signs: [{ word: 'HELLO', simple_description: '', hand_shape: '', location: '', movement: '', non_manual_markers: '' }],
});

/** The next answers, in order: a response, an error message, or 'hang' (until aborted) */
const answers: (TranslateResponse | string)[] = [];
vi.mock('../../services/api/translate', () => ({
    translateToASL: (text: string, signal?: AbortSignal) => new Promise((resolve, reject) => {
        const next = answers.shift() ?? response(text);
        signal?.addEventListener('abort', () => reject(new Error('cancelled')));
        if (next === 'hang') return;
        setTimeout(() => (typeof next === 'string' ? reject(new Error(next)) : resolve(next)), 5);
    }),
    getRateLimitStatus: async () => ({ shared_key_available: false }),
}));
vi.mock('../../services/api/feedback', () => ({ submitFeedback: vi.fn(), submitGeneralFeedback: vi.fn() }));
// forwardRef like the real one: DictionaryPage passes it a ref
vi.mock('../SentenceAnimator', async () => {
    const { forwardRef } = await import('react');
    return { SentenceAnimator: forwardRef(() => null) };
});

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

const location = { search: '', navigate: (() => {}) as NavigateFunction };
function LocationProbe() {
    const { search } = useLocation();
    const navigate = useNavigate();
    useEffect(() => { location.search = search; location.navigate = navigate; });
    return null;
}

let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(() => {
    answers.length = 0;
    vi.stubGlobal('localStorage', memoryStorage());
    vi.stubGlobal('sessionStorage', memoryStorage());
    container = document.createElement('div');
    document.body.append(container);
});

afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function open(path: string) {
    const { AppProvider } = await import('../../contexts/AppContext');
    const { DictionaryPage } = await import('../DictionaryPage');
    await act(async () => {
        root = createRoot(container);
        root.render(
            <AppProvider>
                <MemoryRouter initialEntries={[path]}>
                    <DictionaryPage />
                    <LocationProbe />
                </MemoryRouter>
            </AppProvider>,
        );
    });
}
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });
const button = (text: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === text)!;

describe('DictionaryPage translation flow', () => {
    it('Cancel clears the query from the URL, so a reload does not start it again', async () => {
        answers.push('hang');
        await open('/translate?q=hello');
        await act(async () => { button('Cancel').click(); });
        expect(location.search).toBe('');
        expect(container.querySelector('.tl-cancel-btn')).toBeNull();
    });

    it('Try Again retries a server error', async () => {
        answers.push('server: Translation failed. Please try again.');
        await open('/translate?q=hello');
        await settle();
        expect(container.textContent).toContain('Something went wrong');
        await act(async () => { button('Try Again').click(); });
        await settle();
        expect(container.querySelector('[aria-label="Translation results"]')).not.toBeNull();
    });

    it('the next search stops a rate-limit countdown', async () => {
        const started = vi.spyOn(globalThis, 'setInterval');
        const stopped = vi.spyOn(globalThis, 'clearInterval');
        answers.push('rate_limit:3600:Daily limit reached');
        await open('/translate?q=hello');
        await settle();
        expect(container.textContent).toContain('Daily limit reached');
        const countdown = started.mock.results.at(-1)!.value;
        // Another phrase, e.g. a follow-up link after adding an API key
        await act(async () => { void location.navigate('/translate?q=goodbye'); });
        await settle();
        expect(container.querySelector('[aria-label="Translation results"]')).not.toBeNull();
        expect(stopped).toHaveBeenCalledWith(countdown);
});
});
