export interface ShareData {
    title: string;
    text: string;
    url?: string;
}

/** What happened: the share sheet was used, the text was copied instead, the
 * user dismissed the share sheet, or neither worked. */
export type ShareOutcome = 'shared' | 'copied' | 'cancelled' | 'failed';

export const share = {
    isSupported(): boolean {
        return typeof navigator !== 'undefined' && 'share' in navigator;
    },

    async shareContent(data: ShareData): Promise<ShareOutcome> {
        if (this.isSupported()) {
            try {
                await navigator.share(data);
                return 'shared';
            } catch (error) {
                if ((error as Error).name === 'AbortError') return 'cancelled';
                console.error('Share failed:', error);
                // Fall through to copying (e.g. the page isn't allowed to share)
            }
        }
        const copied = await this.copyToClipboard(data.url ? `${data.text}\n\n${data.url}` : data.text);
        return copied ? 'copied' : 'failed';
    },

    /** A toast for the outcome, or null when nothing should be said (dismissed). */
    outcomeMessage(outcome: ShareOutcome): { text: string; kind: 'success' | 'error' } | null {
        if (outcome === 'copied') return { text: 'Link copied to clipboard', kind: 'success' };
        if (outcome === 'failed') return { text: "Couldn't share or copy the link", kind: 'error' };
        return null;  // the share sheet already confirmed it, or the user closed it
    },

    async copyToClipboard(text: string): Promise<boolean> {
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(text);
                return true;
            } else {
                // execCommand fallback for browsers without clipboard API
                const textarea = document.createElement('textarea');
                textarea.value = text;
                textarea.style.position = 'fixed';
                textarea.style.opacity = '0';
                document.body.appendChild(textarea);
                textarea.select();
                const success = document.execCommand('copy');
                document.body.removeChild(textarea);
                return success;
            }
        } catch (error) {
            console.error('Copy to clipboard failed:', error);
            return false;
        }
    },

    /** Link that opens the translation page with this query (the only route that reads ?q=). */
    generateShareUrl(query: string): string {
        const params = new URLSearchParams({ q: query });
        return `${window.location.origin}/translate?${params.toString()}`;
    },

    formatTranslationForSharing(query: string, signsCount: number): string {
        return `Check out this ASL translation for "${query}"!\n\n${signsCount} sign${signsCount !== 1 ? 's' : ''} found.\n\nTranslate your own phrases at: ${window.location.origin}`;
    },
};
