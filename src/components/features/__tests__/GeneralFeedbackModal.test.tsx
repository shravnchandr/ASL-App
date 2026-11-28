import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let container: HTMLDivElement;
let opener: HTMLButtonElement;

beforeEach(() => {
    container = document.createElement('div');
    opener = document.createElement('button');
    opener.textContent = 'Send feedback';
    document.body.append(opener, container);
    opener.focus();
});

afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    container.remove();
    opener.remove();
});

async function render(props: { isOpen: boolean; onClose: () => void; onSubmit?: () => Promise<void> }) {
    const { GeneralFeedbackModal } = await import('../GeneralFeedbackModal');
    await act(async () => {
        root ??= createRoot(container);
        root.render(<GeneralFeedbackModal onSubmit={props.onSubmit ?? (async () => {})} {...props} />);
    });
}
const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
const textarea = () => container.querySelector('textarea')!;
function type(value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(textarea(), value);
    textarea().dispatchEvent(new Event('input', { bubbles: true }));
}

describe('GeneralFeedbackModal', () => {
    it('keeps focus where the user is when the parent re-renders', async () => {
        await render({ isOpen: true, onClose: () => {} });
        expect(document.activeElement).toBe(textarea());
        const email = container.querySelector<HTMLInputElement>('input[type="email"]')!;
        email.focus();
        // Parents pass a new inline onClose on every render
        await render({ isOpen: true, onClose: () => {} });
        expect(document.activeElement).toBe(email);
    });

    it('gives focus back to what opened it', async () => {
        await render({ isOpen: true, onClose: () => {} });
        await render({ isOpen: false, onClose: () => {} });
        expect(document.activeElement).toBe(opener);
    });

    it("doesn't close on Escape while sending, and needs real text", async () => {
        const onClose = vi.fn();
        let finish = () => {};
        const onSubmit = () => new Promise<void>(resolve => { finish = resolve; });
        await render({ isOpen: true, onClose, onSubmit });

        await act(async () => { type('          '); }); // ten spaces
        const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
        expect(submit.disabled).toBe(true);

        await act(async () => { type('The camera page froze'); });
        await act(async () => { submit.click(); });
        escape();
        expect(onClose).not.toHaveBeenCalled();
        await act(async () => { finish(); });
        expect(onClose).toHaveBeenCalledTimes(1); // closed by the successful send
        escape();
    });
});
