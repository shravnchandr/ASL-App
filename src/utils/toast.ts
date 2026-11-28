import { announceToScreenReader } from './accessibility';

export type ToastKind = 'success' | 'error' | 'info';

export interface ToastMessage {
    id: number;
    text: string;
    kind: ToastKind;
}

type Listener = (toast: ToastMessage) => void;

const listeners = new Set<Listener>();
let nextId = 1;

/**
 * Show a short, non-blocking message (in place of alert()). The <Toaster> in the
 * app shell displays it; screen readers hear it through the shared live region,
 * so the toast itself is not a live region (it would be read twice).
 */
export function showToast(text: string, kind: ToastKind = 'info'): void {
    const toast = { id: nextId++, text, kind };
    listeners.forEach(listener => listener(toast));
    announceToScreenReader(text, kind === 'error' ? 'assertive' : 'polite');
}

export function subscribeToToasts(listener: Listener): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
