import React, { useState, useEffect, useCallback, useRef, useMemo, memo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { SignAnimator } from './learn/SignAnimator';
import { formatSignName } from '../utils/format';
import type { SignData, SignMetadata, SignMetadataEntry } from '../types';
import { loadSignData } from '../utils/signDataLoader';
import { SEARCH_SHORTCUT } from '../utils/shortcut';
import { reasonLabel, searchSigns } from '../utils/signSearch';
import { PLAYER_SPEEDS, usePlayerPrefs } from '../hooks/usePlayerPrefs';
import './SignBrowserPage.css';

type CategoryFilter = 'all' | 'alphabet' | 'numbers' | 'months' | 'common' | 'greetings' | 'family' | 'verified';

const CATEGORY_LABELS: Record<CategoryFilter, string> = {
    all: 'All signs',
    alphabet: 'A–Z',
    numbers: 'Numbers',
    months: 'Months',
    common: 'Common',
    greetings: 'Greetings',
    family: 'Family',
    verified: 'Verified only',
};

const GREETINGS_SIGNS = new Set(['hello', 'goodbye', 'please', 'thank_you', 'sorry', 'yes', 'good', 'bad']);
const FAMILY_SIGNS = new Set(['mother', 'family', 'friend', 'grandfather', 'grandmother']);

interface SignCardProps {
    sign: string;
    frameCount: number;
    isVerified: boolean;
    isPlaying: boolean;
    onTogglePlay: (sign: string) => void;
    /** Why a search found it, when that isn't its name ("matches “restroom”") */
    note?: string | null;
}

const BrowserSignCard = memo<SignCardProps>(({ sign, frameCount, isVerified, isPlaying, onTogglePlay, note }) => {
    const [prefs] = usePlayerPrefs();
    const cardRef = useRef<HTMLDivElement>(null);
    const [isVisible, setIsVisible] = useState(false);
    const [loaded, setLoaded] = useState<{ sign: string; data: SignData | null } | null>(null);
    const isPlayingRef = useRef(isPlaying);
    useEffect(() => { isPlayingRef.current = isPlaying; }, [isPlaying]);

    // Mounted only near the viewport (or while playing): each animator is two
    // canvases and a theme observer, and its sign data stays in the loader's
    // bounded cache rather than in every card's state
    useEffect(() => {
        const observer = new IntersectionObserver(
            ([entry]) => {
                setIsVisible(entry.isIntersecting);
                // Scrolled away: let go of the data (unless it's still playing)
                if (!entry.isIntersecting && !isPlayingRef.current) setLoaded(null);
            },
            { rootMargin: '300px' }
        );
        if (cardRef.current) observer.observe(cardRef.current);
        return () => observer.disconnect();
    }, []);
    const isMounted = isVisible || isPlaying;

    useEffect(() => {
        if (!isMounted) return;
        let cancelled = false;
        loadSignData(sign).then(data => {
            if (!cancelled) setLoaded({ sign, data });
        });
        return () => { cancelled = true; };
    }, [isMounted, sign]);
    const signData = isMounted && loaded?.sign === sign ? loaded.data : null;

    return (
        <div
            ref={cardRef}
            className={`sbp-card${isPlaying ? ' sbp-card--playing' : ''}`}
            onClick={() => onTogglePlay(sign)}
            role="button"
            tabIndex={0}
            onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();  // Space would also scroll the page
                    onTogglePlay(sign);
                }
            }}
            aria-label={`${formatSignName(sign)}, ${frameCount} frames`}
            aria-pressed={isPlaying}
        >
            <div className="sbp-card__anim">
                {isMounted ? (
                    <SignAnimator
                        signData={signData}
                        isPlaying={isPlaying}
                        playbackSpeed={prefs.speed}
                        mirrored={prefs.mirrored}
                        size="card"
                    />
                ) : (
                    <div className="sbp-card__anim-placeholder" />
                )}
                {!isVerified && (
                    <span className="sbp-card__ai-badge">AI</span>
                )}
            </div>
            <div className="sbp-card__footer">
                <span className="sbp-card__name">{formatSignName(sign)}</span>
                <span className="sbp-card__frames">{frameCount} frames</span>
            </div>
            {note && <div className="sbp-card__note">{note}</div>}
        </div>
    );
});
BrowserSignCard.displayName = 'BrowserSignCard';

export const SignBrowserPage: React.FC = () => {
    const [allSigns, setAllSigns] = useState<string[]>([]);
    const [signMetadata, setSignMetadata] = useState<Record<string, SignMetadataEntry>>({});
    const [playingSign, setPlayingSign] = useState<string | null>(null);
    const [filter, setFilter] = useState<CategoryFilter>('all');
    const [searchQuery, setSearchQuery] = useState('');
    const [sortDescending, setSortDescending] = useState(false);
    const [isLoading, setIsLoading] = useState(true);
    const [categoryCounts, setCategoryCounts] = useState<Record<string, number>>({});

    const [playerPrefs, setPlayerPrefs] = usePlayerPrefs();
    const abortRef = useRef<AbortController | null>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);

    // ⌘K / Ctrl+K focuses search here (Layout's handler only navigates to this page)
    useEffect(() => {
        const handleKey = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
                searchInputRef.current?.focus();
                searchInputRef.current?.select();
            }
        };
        window.addEventListener('keydown', handleKey);
        return () => window.removeEventListener('keydown', handleKey);
    }, []);

    // Arriving from ⌘K or the header's Search… button: focus the search box once,
    // then drop the flag so a reload or Back doesn't focus it again
    const location = useLocation();
    const navigate = useNavigate();
    const focusSearch = (location.state as { focusSearch?: boolean } | null)?.focusSearch === true;
    useEffect(() => {
        if (!focusSearch) return;
        searchInputRef.current?.focus();
        navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
    }, [focusSearch, navigate, location.pathname, location.search]);

    useEffect(() => {
        abortRef.current = new AbortController();
        const { signal } = abortRef.current;

        fetch('/sign-data/metadata.json', { signal })
            .then(r => r.json())
            .then((metadata: SignMetadata) => {
                const sorted = Object.keys(metadata.signs).sort();
                setAllSigns(sorted);
                setSignMetadata(metadata.signs);

                const counts: Record<string, number> = { all: sorted.length };
                for (const [sign, meta] of Object.entries(metadata.signs)) {
                    const cat = meta.category ?? 'common';
                    counts[cat] = (counts[cat] ?? 0) + 1;
                    if (GREETINGS_SIGNS.has(sign)) counts['greetings'] = (counts['greetings'] ?? 0) + 1;
                    if (FAMILY_SIGNS.has(sign)) counts['family'] = (counts['family'] ?? 0) + 1;
                    if (meta.source !== 'ai_generated') counts['verified'] = (counts['verified'] ?? 0) + 1;
                }
                setCategoryCounts(counts);
            })
            .catch(err => { if (err?.name !== 'AbortError') console.error(err); })
            .finally(() => setIsLoading(false));

        return () => abortRef.current?.abort();
    }, []);

    const handleTogglePlay = useCallback((sign: string) => {
        setPlayingSign(prev => prev === sign ? null : sign);
    }, []);

    const inFilter = (sign: string) => {
        if (filter === 'all') return true;
        if (filter === 'greetings') return GREETINGS_SIGNS.has(sign);
        if (filter === 'family') return FAMILY_SIGNS.has(sign);
        if (filter === 'verified') return signMetadata[sign]?.source !== 'ai_generated';
        return signMetadata[sign]?.category === filter;
    };

    // Searching: names, same-meaning words, inflections, group names and typos,
    // ranked best first (src/utils/signSearch.ts)
    const query = searchQuery.trim();
    const search = useMemo(
        () => searchSigns(searchQuery, allSigns, sign => signMetadata[sign]?.category),
        [searchQuery, allSigns, signMetadata],
    );
    const hits = query ? search.hits.filter(h => inFilter(h.sign)) : [];
    // Matches the active tab hides: offered as a link, not a dead end
    const hiddenByFilter = query && hits.length === 0 ? search.hits.length : 0;
    const filteredSigns = query ? hits.map(h => h.sign) : allSigns.filter(inFilter);

    // Group by first letter (browsing only; a search is one ranked list)
    const ordered = query ? [] : sortDescending ? [...filteredSigns].reverse() : filteredSigns;
    const grouped = ordered.reduce<Record<string, string[]>>((acc, sign) => {
        const letter = sign[0].toUpperCase();
        if (!acc[letter]) acc[letter] = [];
        acc[letter].push(sign);
        return acc;
    }, {});
    const letters = Object.keys(grouped).sort();
    if (sortDescending) letters.reverse();

    const allLetters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

    const scrollToLetter = (letter: string) => {
        const el = document.getElementById(`sbp-section-${letter}`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    return (
        <div className="sbp">
            {/* A-Z sidebar */}
            <nav className="sbp__sidebar" aria-label="Jump to letter">
                {allLetters.map(l => (
                    <button
                        key={l}
                        className={`sbp__sidebar-letter${grouped[l] ? '' : ' sbp__sidebar-letter--empty'}`}
                        onClick={() => scrollToLetter(l)}
                        disabled={!grouped[l]}
                        aria-label={`Jump to ${l}`}
                    >
                        {l}
                    </button>
                ))}
            </nav>

            {/* Main content */}
            <div className="sbp__content">
                <div className="sbp__page-header">
                    <div className="sbp__breadcrumb">Dictionary</div>
                    <h1 className="sbp__title">
                        Look up any sign. <span className="sbp__title-muted">100 verified, plus AI generated for the rest.</span>
                    </h1>
                </div>

                {/* Search */}
                <div className="sbp__search">
                    <svg className="sbp__search-icon" width="16" height="16" viewBox="0 0 24 24" fill="none"
                        stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>
                    </svg>
                    <input
                        ref={searchInputRef}
                        type="text"
                        className="sbp__search-input"
                        placeholder='Type a word — like "hello" or "family"'
                        value={searchQuery}
                        onChange={e => setSearchQuery(e.target.value)}
                        aria-label="Search signs"
                    />
                    {searchQuery && (
                        <button className="sbp__search-clear" onClick={() => setSearchQuery('')} aria-label="Clear">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                                strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                                <path d="M18 6L6 18M6 6l12 12"/>
                            </svg>
                        </button>
                    )}
                    <kbd className="sbp__search-kbd">{SEARCH_SHORTCUT}</kbd>
                </div>

                {/* Category filters */}
                <div className="sbp__filters" role="tablist" aria-label="Filter by category">
                    {(Object.keys(CATEGORY_LABELS) as CategoryFilter[]).map(cat => (
                        <button
                            key={cat}
                            role="tab"
                            aria-selected={filter === cat}
                            className={`sbp__filter${filter === cat ? ' sbp__filter--active' : ''}`}
                            onClick={() => setFilter(cat)}
                        >
                            {CATEGORY_LABELS[cat]}
                            <span className="sbp__filter-count">{categoryCounts[cat] ?? 0}</span>
                        </button>
                    ))}
                </div>

                {/* Sort row */}
                <div className="sbp__sort-row">
                    <span className="sbp__result-count">{filteredSigns.length} {filteredSigns.length === 1 ? 'sign' : 'signs'}</span>
                    {/* One playback setting for the whole grid (shared with the other players) */}
                    <div className="sbp__play-opts">
                        <div className="sbp__play-speeds" role="group" aria-label="Playback speed">
                            {PLAYER_SPEEDS.map(speed => (
                                <button
                                    key={speed}
                                    className={`sbp__play-opt${playerPrefs.speed === speed ? ' sbp__play-opt--on' : ''}`}
                                    aria-pressed={playerPrefs.speed === speed}
                                    onClick={() => setPlayerPrefs({ speed })}
                                >
                                    {speed}×
                                </button>
                            ))}
                        </div>
                        <button
                            className={`sbp__play-opt sbp__play-opt--solo${playerPrefs.mirrored ? ' sbp__play-opt--on' : ''}`}
                            aria-pressed={playerPrefs.mirrored}
                            onClick={() => setPlayerPrefs({ mirrored: !playerPrefs.mirrored })}
                            title={playerPrefs.mirrored
                                ? 'Shown as in a mirror: copy it with the same hand. Turn off to see it as you would facing the signer'
                                : 'Shown as you would see it facing the signer. Turn on to see it as in a mirror'}
                        >
                            Mirror
                        </button>
                    </div>
                    {query ? (
                        <span className="sbp__sort-btn sbp__sort-btn--static">Best match first</span>
                    ) : (
                        <button
                            className="sbp__sort-btn"
                            onClick={() => setSortDescending(d => !d)}
                            aria-label={`Sort ${sortDescending ? 'A to Z' : 'Z to A'}`}
                        >
                            Sort: {sortDescending ? 'Z–A' : 'A–Z'} <span aria-hidden="true">⇅</span>
                        </button>
                    )}
                </div>

                {/* Grid area */}
                {isLoading ? (
                    <div className="sbp__loading">Loading signs…</div>
                ) : hiddenByFilter > 0 ? (
                    <div className="sbp__empty">
                        No matches for "{query}" in {CATEGORY_LABELS[filter]}.
                        <button className="sbp__translate-cta" onClick={() => setFilter('all')}>
                            Show {hiddenByFilter} {hiddenByFilter === 1 ? 'match' : 'matches'} in all signs
                        </button>
                    </div>
                ) : filteredSigns.length === 0 ? (
                    <div className="sbp__empty">
                        No signs found{query ? ` for "${query}"` : ''}.
                        {query && search.related.length > 0 && (
                            <div className="sbp__related">
                                <div className="sbp__related-label">Related in the library</div>
                                <div className="sbp__grid sbp__grid--related">
                                    {search.related.map(sign => (
                                        <BrowserSignCard
                                            key={sign}
                                            sign={sign}
                                            frameCount={signMetadata[sign]?.frame_count ?? 0}
                                            isVerified={signMetadata[sign]?.source !== 'ai_generated'}
                                            isPlaying={playingSign === sign}
                                            onTogglePlay={handleTogglePlay}
                                        />
                                    ))}
                                </div>
                            </div>
                        )}
                        {query && (
                            <>
                                {/* The library has 100 signs; anything else can still be translated */}
                                <button
                                    className="sbp__translate-cta"
                                    onClick={() => navigate(`/translate?q=${encodeURIComponent(query)}`)}
                                >
                                    Translate “{query}” with AI →
                                </button>
                                <button className="sbp__clear-link" onClick={() => setSearchQuery('')}>Clear search</button>
                            </>
                        )}
                    </div>
                ) : query ? (
                    <div className="sbp__sections">
                        <div className="sbp__grid" aria-label={`Results for ${query}`}>
                            {hits.map(({ sign, reason }) => (
                                <BrowserSignCard
                                    key={sign}
                                    sign={sign}
                                    frameCount={signMetadata[sign]?.frame_count ?? 0}
                                    isVerified={signMetadata[sign]?.source !== 'ai_generated'}
                                    isPlaying={playingSign === sign}
                                    onTogglePlay={handleTogglePlay}
                                    note={reasonLabel(reason)}
                                />
                            ))}
                        </div>
                    </div>
                ) : (
                    <div className="sbp__sections">
                        {letters.map(letter => (
                            <div key={letter} id={`sbp-section-${letter}`} className="sbp__section">
                                <div className="sbp__section-header">
                                    <span className="sbp__section-letter">{letter}</span>
                                    <span className="sbp__section-count">{grouped[letter].length} {grouped[letter].length === 1 ? 'sign' : 'signs'}</span>
                                </div>
                                <div className="sbp__grid">
                                    {grouped[letter].map(sign => (
                                        <BrowserSignCard
                                            key={sign}
                                            sign={sign}
                                            frameCount={signMetadata[sign]?.frame_count ?? 0}
                                            isVerified={signMetadata[sign]?.source !== 'ai_generated'}
                                            isPlaying={playingSign === sign}
                                            onTogglePlay={handleTogglePlay}
                                        />
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
};

export default SignBrowserPage;
