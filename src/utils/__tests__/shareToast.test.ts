import { afterEach, describe, expect, it, vi } from 'vitest';
import { share } from '../share';
import { showToast, subscribeToToasts } from '../toast';

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const data = { title: 't', text: 'hello', url: 'https://example.test/translate?q=hello' };

function stubNavigator(nav: Partial<Navigator>) {
    vi.stubGlobal('navigator', { ...navigator, ...nav });
}

describe('share.shareContent', () => {
    it('reports the share sheet, not a copy, when native sharing worked', async () => {
        stubNavigator({ share: vi.fn(async () => {}) });
        expect(await share.shareContent(data)).toBe('shared');
        expect(share.outcomeMessage('shared')).toBeNull(); // the sheet confirmed it already
    });

    it('says nothing when the share sheet is dismissed', async () => {
        stubNavigator({ share: vi.fn(async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }); }) });
        expect(await share.shareContent(data)).toBe('cancelled');
        expect(share.outcomeMessage('cancelled')).toBeNull();
    });

    it('copies the link when sharing is unavailable or refused', async () => {
        const writeText = vi.fn(async () => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
        stubNavigator({
            share: vi.fn(async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); }),
            clipboard: { writeText } as unknown as Clipboard,
        });
        expect(await share.shareContent(data)).toBe('copied');
        expect(writeText).toHaveBeenCalledWith(`hello\n\n${data.url}`);
        expect(share.outcomeMessage('copied')).toEqual({ text: 'Link copied to clipboard', kind: 'success' });
    });

    it('reports a failure when neither works', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const nav = { ...navigator, clipboard: { writeText: async () => { throw new Error('denied'); } } } as unknown as Navigator;
        delete (nav as { share?: unknown }).share;
        vi.stubGlobal('navigator', nav);
        expect(await share.shareContent(data)).toBe('failed');
        expect(share.outcomeMessage('failed')?.kind).toBe('error');
    });
});

describe('showToast', () => {
    it('reaches every subscriber until it unsubscribes', () => {
        const seen: string[] = [];
        const unsubscribe = subscribeToToasts(t => seen.push(`${t.kind}:${t.text}`));
        showToast("Couldn't save the PDF", 'error');
        unsubscribe();
        showToast('ignored');
        expect(seen).toEqual(["error:Couldn't save the PDF"]);
    });
});
