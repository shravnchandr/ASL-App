import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../contexts/AppContext', () => ({ useApp: () => ({ customApiKey: null }) }));
vi.mock('../features/ThemeSwitcher', () => ({ ThemeSwitcher: () => null }));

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

/** Shows where the router is and what state it carries */
function Where() {
    const location = useLocation();
    const navigate = useNavigate();
    return (
        <>
            <div data-testid="where">{location.pathname} {JSON.stringify(location.state)}</div>
            <button data-testid="back" onClick={() => navigate(-1)} />
        </>
    );
}

async function renderLayout() {
    const { Layout } = await import('../Layout');
    await act(async () => {
        root = createRoot(container);
        root.render(
            <MemoryRouter initialEntries={['/']}>
                <Routes>
                    <Route element={<Layout />}>
                        <Route path="*" element={<Where />} />
                    </Route>
                </Routes>
            </MemoryRouter>,
        );
    });
}

const menuButton = () => container.querySelector<HTMLButtonElement>('button[aria-label="Open menu"]')!;
const where = () => container.querySelector('[data-testid="where"]')!.textContent;

describe('Layout', () => {
    it('keeps Admin and duplicate links out of the menu, and closes it on Escape', async () => {
        await renderLayout();
        await act(async () => { menuButton().click(); });
        const items = [...container.querySelectorAll('[role="menuitem"]')].map(el => el.textContent);
        expect(items).toEqual(['How it works', 'Send feedback', 'Use your own API key']);

        await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
        expect(container.querySelector('[role="menu"]')).toBeNull();
        expect(document.activeElement).toBe(menuButton());
    });

    it('opens the dictionary asking it to focus its search', async () => {
        await renderLayout();
        await act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
        });
        expect(where()).toBe('/dictionary {"focusSearch":true}');
    });

    it("doesn't stack dictionary entries when ⌘K is pressed there again", async () => {
        await renderLayout();
        const press = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }));
        await act(async () => { press(); });
        await act(async () => { press(); });
        await act(async () => { press(); });
        expect(where()).toContain('/dictionary');
        await act(async () => { container.querySelector<HTMLButtonElement>('[data-testid="back"]')!.click(); });
        expect(where()).toMatch(/^\/ /); // one Back leaves the dictionary
    });

    it('updates the header streak when a lesson adds XP', async () => {
        await renderLayout();
        expect(container.querySelector('.layout__streak-badge')).toBeNull();
        const { storage } = await import('../../utils/storage');
        await act(async () => { storage.addXP(10); });
        expect(container.querySelector('.layout__streak-badge')?.textContent).toContain('1-day streak');
    });
});

describe('canonical link', () => {
    it('follows the page, without the query string', async () => {
        const head = document.head;
        const canonical = Object.assign(document.createElement('link'), { rel: 'canonical', href: 'https://example.test/' });
        const ogUrl = document.createElement('meta');
        ogUrl.setAttribute('property', 'og:url');
        ogUrl.setAttribute('content', 'https://example.test/');
        head.append(canonical, ogUrl);
        try {
            await renderLayout();
            const press = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }));
            await act(async () => { press(); });  // goes to /dictionary
            expect(canonical.href).toBe('https://example.test/dictionary');
            expect(ogUrl.getAttribute('content')).toBe('https://example.test/dictionary');
        } finally {
            canonical.remove();
            ogUrl.remove();
        }
    });
});
