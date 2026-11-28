import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { PhraseVocabulary, SUGGESTED_SIGNS } from '../PhraseVocabulary';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
const container = document.createElement('div');

afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
});

async function render(labels: string[] | null) {
    await act(async () => {
        root = createRoot(container);
        root.render(<PhraseVocabulary labels={labels} />);
    });
}

describe('PhraseVocabulary', () => {
    it('suggests only signs the loaded model knows', async () => {
        await render(['TV', 'drink', 'milk', 'zebra']);
        const chips = [...container.querySelectorAll('.phrase-vocab__chip')].map(c => c.textContent);
        expect(chips).toEqual(['drink', 'milk']);
    });

    it('lists and filters the whole vocabulary', async () => {
        await render(['milk', 'TV', 'drink', 'dad']);
        expect(container.textContent).toContain('All 4 signs it knows');
        const list = () => [...container.querySelectorAll('.phrase-vocab__list li')].map(li => li.textContent);
        expect(list()).toEqual(['dad', 'drink', 'milk', 'TV']);
        const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'D');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(list()).toEqual(['dad', 'drink']);
    });

    it('shows nothing until the model has loaded', async () => {
        await render(null);
        expect(container.textContent).toBe('');
    });

    it('keeps the suggestions in both shipped models', async () => {
        const fs = await import('node:fs');
        for (const path of ['public/models/sign-phrases/labels.json', 'public/models/sign-phrases/phrases05/labels.json']) {
            const labels: string[] = JSON.parse(fs.readFileSync(path, 'utf8'));
            expect(SUGGESTED_SIGNS.filter(s => !labels.includes(s))).toEqual([]);
        }
    });
});
