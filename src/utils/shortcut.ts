/** The search shortcut as this device writes it: ⌘K on Apple devices, Ctrl+K
 * elsewhere (the key handlers accept both). */
export const SEARCH_SHORTCUT =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)
        ? '⌘K'
        : 'Ctrl+K';
