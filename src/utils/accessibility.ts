const liveRegions: Partial<Record<'polite' | 'assertive', HTMLElement>> = {};

/**
 * Speak `message` through a live region. One region per priority stays in the
 * page: screen readers (VoiceOver, NVDA) often miss text in a region that was
 * only just added. Clearing it first makes a repeated message speak again.
 */
export function announceToScreenReader(message: string, priority: 'polite' | 'assertive' = 'polite'): void {
    let region = liveRegions[priority];
    if (!region || !region.isConnected) {
        region = document.createElement('div');
        region.setAttribute('role', priority === 'assertive' ? 'alert' : 'status');
        region.setAttribute('aria-live', priority);
        region.setAttribute('aria-atomic', 'true');
        region.className = 'sr-only';
        document.body.appendChild(region);
        liveRegions[priority] = region;
    }
    const target = region;
    target.textContent = '';
    setTimeout(() => { target.textContent = message; }, 50);
}

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** What Tab can reach right now: enabled and not hidden (looked up on each Tab,
 * since a modal's contents change while it is open). */
function focusableIn(container: HTMLElement): HTMLElement[] {
    return [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(el =>
        !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true' && !el.closest('[hidden]'));
}

/**
 * Trap focus within a container (for modals): Tab and Shift+Tab cycle inside it.
 * Focus goes to `initialFocus` (or the first focusable element), and back to
 * whatever had it before when the returned cleanup runs.
 */
export function trapFocus(container: HTMLElement, initialFocus?: HTMLElement | null): () => void {
    const previouslyFocused = document.activeElement as HTMLElement | null;

    const handleTabKey = (e: KeyboardEvent) => {
        if (e.key !== 'Tab') return;
        const focusable = focusableIn(container);
        if (focusable.length === 0) {
            e.preventDefault();  // nothing to move to: stay inside the modal
            return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (e.shiftKey && (active === first || !container.contains(active))) {
            last.focus();
            e.preventDefault();
        } else if (!e.shiftKey && (active === last || !container.contains(active))) {
            first.focus();
            e.preventDefault();
        }
    };

    container.addEventListener('keydown', handleTabKey);
    (initialFocus ?? focusableIn(container)[0])?.focus();

    return () => {
        container.removeEventListener('keydown', handleTabKey);
        if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
}

export function handleEscapeKey(callback: () => void): () => void {
    const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
            callback();
        }
    };

    document.addEventListener('keydown', handleKeyDown);

    return () => {
        document.removeEventListener('keydown', handleKeyDown);
    };
}


