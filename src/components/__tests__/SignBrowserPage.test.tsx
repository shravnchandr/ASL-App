import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../learn/SignAnimator', () => ({ SignAnimator: () => null }));

let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
        json: async () => ({ signs: Object.fromEntries(['hello', 'thank_you', 'mother', 'family', 'water', 'bathroom', 'a'].map(k => [k, { category: k === 'a' ? 'alphabet' : 'common' }])) }),
    })));
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} unobserve() {} });
    container = document.createElement('div');
    document.body.append(container);
});

afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    container.remove();
    vi.unstubAllGlobals();
});

function Translate() {
    const location = useLocation();
    return <div data-testid="translate">{location.search}</div>;
}

async function renderAt(state: unknown) {
    const { SignBrowserPage } = await import('../SignBrowserPage');
    await act(async () => {
        root = createRoot(container);
        root.render(
            <MemoryRouter initialEntries={[{ pathname: '/dictionary', state }]}>
                <Routes>
                    <Route path="/dictionary" element={<SignBrowserPage />} />
                    <Route path="/translate" element={<Translate />} />
                </Routes>
            </MemoryRouter>,
        );
    });
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
}

const search = () => container.querySelector<HTMLInputElement>('input[aria-label="Search signs"]')!;

function type(value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(search(), value);
    search().dispatchEvent(new Event('input', { bubbles: true }));
}

const names = () => [...container.querySelectorAll('.sbp-card__name')].map(n => n.textContent);
const notes = () => [...container.querySelectorAll('.sbp-card__note')].map(n => n.textContent);
const button = (text: string) => [...container.querySelectorAll('button')].find(b => b.textContent?.includes(text));

describe('SignBrowserPage', () => {
    it('focuses search when opened from ⌘K or the header Search button', async () => {
        await renderAt({ focusSearch: true });
        expect(document.activeElement).toBe(search());
    });

    it('does not grab focus on a plain visit (no keyboard popping up on phones)', async () => {
        await renderAt(null);
        expect(document.activeElement).not.toBe(search());
    });

    it('offers to translate a word that is not in the library', async () => {
        await renderAt(null);
        await act(async () => { type('  grandmother '); });
        const cta = [...container.querySelectorAll('button')].find(b => b.textContent?.includes('with AI'))!;
        expect(cta.textContent).toBe('Translate “grandmother” with AI →');
        await act(async () => { cta.click(); });
        expect(container.querySelector('[data-testid="translate"]')!.textContent).toBe('?q=grandmother');
    });

    it('finds a same-meaning word and says why', async () => {
        await renderAt(null);
        await act(async () => { type('mom'); });
        expect(names()).toEqual(['Mother']);
        expect(notes()).toEqual(['matches “mom”']);
    });

    it('offers matches a category tab hides instead of a dead end', async () => {
        await renderAt(null);
        await act(async () => { button('Family')!.click(); });
        await act(async () => { type('restroom'); });
        expect(names()).toEqual([]);
        expect(button('with AI')).toBeUndefined();
        await act(async () => { button('Show 1 match in all signs')!.click(); });
        expect(names()).toEqual(['Bathroom']);
    });

    it('shows related signs apart from matches, above the translate button', async () => {
        await renderAt(null);
        await act(async () => { type('dad'); });
        expect(container.textContent).toContain('No signs found for "dad"');
        expect(container.querySelector('.sbp__related')!.textContent).toContain('Family');
        expect(button('with AI')!.textContent).toBe('Translate “dad” with AI →');
    });
});
