import { useEffect, useState } from 'react';
import { getRateLimitStatus } from '../../services/api/translate';
import type { RateLimitStatus } from '../../types';
import './RateLimitBanner.css';

interface RateLimitBannerProps {
    customApiKey: string | null;
    /** Bump after each translation attempt so the remaining count stays current. */
    refreshKey?: number;
}

export function RateLimitBanner({ customApiKey, refreshKey = 0 }: RateLimitBannerProps) {
    const [rateLimitStatus, setRateLimitStatus] = useState<RateLimitStatus | null>(null);
    const [isLoading, setIsLoading] = useState(true);

    useEffect(() => {
        if (customApiKey) return;  // not shown with the user's own key
        // Only the latest request may update: after quick translations an older
        // answer arriving last would otherwise show a stale count
        let cancelled = false;
        getRateLimitStatus()
            .then(status => { if (!cancelled) setRateLimitStatus(status); })
            .catch(error => console.error('Failed to fetch rate limit:', error))
            .finally(() => { if (!cancelled) setIsLoading(false); });
        return () => { cancelled = true; };
    }, [customApiKey, refreshKey]);

    if (isLoading || customApiKey || !rateLimitStatus?.shared_key_available) {
        return null;
    }

    const remaining = rateLimitStatus.remaining ?? 0;
    const limit = rateLimitStatus.limit ?? 0;
    const percentUsed = limit > 0 ? ((limit - remaining) / limit) * 100 : 0;

    let statusClass = 'status-good';
    if (percentUsed >= 80) {
        statusClass = 'status-critical';
    } else if (percentUsed >= 50) {
        statusClass = 'status-warning';
    }

    return (
        <div className={`rate-limit-banner ${statusClass}`}>
            <div className="banner-content">
                <div className="banner-icon">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                        <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z" fill="currentColor"/>
                    </svg>
                </div>
                <div className="banner-text">
                    <strong>Free translations</strong>
                    {remaining > 0 ? (
                        <span> — {remaining} of {limit} free translations remaining today</span>
                    ) : (
                        <span> — Daily limit reached</span>
                    )}
                </div>
                <button
                    className="banner-action"
                    onClick={() => window.dispatchEvent(new CustomEvent('openApiKeyModal'))}
                    aria-label="Add your own API key to translate without the daily limit"
                >
                    Use your own key
                </button>
            </div>
        </div>
    );
}
