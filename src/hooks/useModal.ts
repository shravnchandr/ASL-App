import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { handleEscapeKey, trapFocus } from '../utils/accessibility';

/**
 * Shared modal behaviour: focus trap (restored on close), Escape to close, and
 * no page scroll behind it. `onClose` and `canClose` are read through refs, so a
 * parent passing a new inline onClose on every render doesn't tear the trap down
 * and pull focus back to the start. `canClose` false (e.g. while submitting)
 * ignores Escape and backdrop clicks; call the returned `requestClose` from those.
 */
export function useModal(
    isOpen: boolean,
    modalRef: RefObject<HTMLElement | null>,
    onClose: () => void,
    { initialFocusRef, canClose = true }: { initialFocusRef?: RefObject<HTMLElement | null>; canClose?: boolean } = {},
): () => void {
    const onCloseRef = useRef(onClose);
    const canCloseRef = useRef(canClose);
    useEffect(() => {
        onCloseRef.current = onClose;
        canCloseRef.current = canClose;
    });

    const requestClose = useCallback(() => {
        if (canCloseRef.current) onCloseRef.current();
    }, []);

    useEffect(() => {
        if (!isOpen) return;
        const modal = modalRef.current;
        const releaseFocus = modal ? trapFocus(modal, initialFocusRef?.current) : () => {};
        const releaseEscape = handleEscapeKey(requestClose);
        document.body.style.overflow = 'hidden';
        return () => {
            releaseFocus();
            releaseEscape();
            document.body.style.overflow = '';
        };
    }, [isOpen, modalRef, initialFocusRef, requestClose]);

    return requestClose;
}
