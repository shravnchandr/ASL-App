import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { SignAnimator } from './learn/SignAnimator';
import { loadSignData } from '../utils/signDataLoader';
import { formatSignName } from '../utils/format';
import type { SignData } from '../types';
import { hasLibraryEntry, type AnimationStep } from '../utils/animationSteps';
import './SentenceAnimator.css';

interface SentenceAnimatorProps {
    /** Memoize this (see buildAnimationSteps): a new array reloads every animation. */
    words: AnimationStep[];
}

type PlayState = 'idle' | 'playing' | 'paused';

const NO_DATA = new Map<string, SignData>();

export const SentenceAnimator: React.FC<SentenceAnimatorProps> = ({ words }) => {
    // Animations together with the word list they were loaded for: a new list
    // (another translation) shows nothing from the old one while it loads
    const [loaded, setLoaded] = useState<{ words: AnimationStep[]; map: Map<string, SignData> } | null>(null);
    const isLoadingWords = loaded?.words !== words;
    const signDataMap = isLoadingWords ? NO_DATA : loaded.map;
    const [currentIndex, setCurrentIndex] = useState(0);
    const [rawPlayState, setPlayState] = useState<PlayState>('idle');
    const [rawIsPlaying, setIsPlaying] = useState(false);
    // Whatever was playing belongs to the previous list until the new one is in
    const playState: PlayState = isLoadingWords ? 'idle' : rawPlayState;
    const isPlaying = !isLoadingWords && rawIsPlaying;
    // Bumped to rewind the animator when the sign being replayed is already the current one
    const [resetToken, setResetToken] = useState(0);
    const isMountedRef = useRef(true);

    const wordKeys = useMemo(() => words.map(w => w.key), [words]);
    const availableWords = wordKeys.filter(w => signDataMap.has(w));

    useEffect(() => {
        isMountedRef.current = true;
        return () => { isMountedRef.current = false; };
    }, []);

    useEffect(() => {
        let cancelled = false;
        async function loadAll() {
            const map = new Map<string, SignData>();
            await Promise.all(
                words.map(async (entry) => {
                    if (!hasLibraryEntry(entry)) return;
                    const data = await loadSignData(entry.key);
                    if (data && !cancelled) {
                        map.set(entry.key, data);
                    }
                })
            );
            if (!cancelled && isMountedRef.current) {
                setLoaded({ words, map });
                // Start over on the new list, at its first sign with an animation
                const first = words.findIndex(w => map.has(w.key));
                setCurrentIndex(first === -1 ? 0 : first);
                setPlayState('idle');
                setIsPlaying(false);
            }
        }
        loadAll();
        return () => { cancelled = true; };
    }, [words]);

    const findNextAvailable = useCallback((startIdx: number): number | null => {
        for (let i = startIdx; i < wordKeys.length; i++) {
            if (signDataMap.has(wordKeys[i])) return i;
        }
        return null;
    }, [wordKeys, signDataMap]);

    const handleAnimationEnd = useCallback(() => {
        if (!isMountedRef.current) return;

        const nextAvailableIndex = findNextAvailable(currentIndex + 1);
        if (nextAvailableIndex !== null) {
            setCurrentIndex(nextAvailableIndex);
            setIsPlaying(true);
        } else {
            setPlayState('idle');
            setIsPlaying(false);
            setCurrentIndex(0);
        }
    }, [currentIndex, findNextAvailable]);

    const handlePlay = useCallback(() => {
        if (availableWords.length === 0) return;

        if (playState === 'paused') {
            setPlayState('playing');
            setIsPlaying(true);
            return;
        }

        const firstAvailable = findNextAvailable(0);
        if (firstAvailable !== null) {
            setCurrentIndex(firstAvailable);
            setPlayState('playing');
            setIsPlaying(true);
        }
    }, [playState, availableWords.length, findNextAvailable]);

    const handlePause = useCallback(() => {
        setPlayState('paused');
        setIsPlaying(false);
    }, []);

    const handleRestart = useCallback(() => {
        const firstAvailable = findNextAvailable(0);
        if (firstAvailable !== null) {
            setCurrentIndex(firstAvailable);
            setPlayState('playing');
            setIsPlaying(true);
            setResetToken(t => t + 1);
        }
    }, [findNextAvailable]);

    const handleWordClick = useCallback((index: number) => {
        if (!signDataMap.has(wordKeys[index])) return;
        setCurrentIndex(index);
        setPlayState('playing');
        setIsPlaying(true);
        setResetToken(t => t + 1);
    }, [signDataMap, wordKeys]);

    if (words.length === 0) return null;

    const currentWord = wordKeys[currentIndex];
    const currentData = signDataMap.get(currentWord) || null;
    const completedCount = playState === 'playing' || playState === 'paused'
        ? wordKeys.slice(0, currentIndex).filter(w => signDataMap.has(w)).length
        : 0;
    const totalAvailable = availableWords.length;
    const progress = totalAvailable > 0 ? ((completedCount + (playState === 'playing' ? 0.5 : 0)) / totalAvailable) * 100 : 0;

    return (
        <div className="sentence-animator">
            <div className="sentence-animator__header">
                <h4 className="sentence-animator__title">Sentence Animation</h4>
                {playState !== 'idle' && (
                    <span className="sentence-animator__status">
                        {completedCount + 1} / {totalAvailable}
                    </span>
                )}
            </div>

            <div className="sentence-animator__words">
                {words.map((entry, idx) => {
                    const hasData = signDataMap.has(entry.key);
                    let chipClass = 'sentence-animator__word-chip';
                    if (!hasData) chipClass += ' sentence-animator__word-chip--skipped';
                    else if (playState !== 'idle' && idx === currentIndex) chipClass += ' sentence-animator__word-chip--active';
                    else if (playState !== 'idle' && idx < currentIndex && hasData) chipClass += ' sentence-animator__word-chip--done';

                    return (
                        <button
                            key={`${entry.key}-${idx}`}
                            className={chipClass}
                            onClick={() => handleWordClick(idx)}
                            disabled={!hasData}
                            title={hasData ? `Play "${formatSignName(entry.label)}"` : `No animation for "${formatSignName(entry.label)}"`}
                        >
                            {entry.isFingerspelled ? entry.label : formatSignName(entry.label)}
                        </button>
                    );
                })}
            </div>

            <div className="sentence-animator__canvas-area">
                {isLoadingWords ? (
                    <div className="sentence-animator__no-data" role="status">
                        Loading animations…
                    </div>
                ) : totalAvailable === 0 ? (
                    <div className="sentence-animator__no-data">
                        No sign animations available
                    </div>
                ) : (
                    <SignAnimator
                        signData={currentData}
                        isPlaying={isPlaying && playState === 'playing'}
                        playbackSpeed={1}
                        resetToken={resetToken}
                        size="medium"
                        onAnimationEnd={handleAnimationEnd}
                    />
                )}
            </div>

            {playState !== 'idle' && totalAvailable > 1 && (
                <div className="sentence-animator__progress">
                    <div className="sentence-animator__progress-bar">
                        <div
                            className="sentence-animator__progress-fill"
                            style={{ width: `${Math.min(progress, 100)}%` }}
                        />
                    </div>
                </div>
            )}

            {totalAvailable > 0 && (
                <div className="sentence-animator__controls">
                    {playState !== 'idle' && (
                        <button
                            className="sentence-animator__btn sentence-animator__btn--secondary"
                            onClick={handleRestart}
                            aria-label="Restart"
                            title="Restart from beginning"
                        >
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="1 4 1 10 7 10" />
                                <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
                            </svg>
                        </button>
                    )}

                    <button
                        className="sentence-animator__btn sentence-animator__btn--play"
                        onClick={playState === 'playing' ? handlePause : handlePlay}
                        aria-label={playState === 'playing' ? 'Pause' : 'Play sentence'}
                    >
                        {playState === 'playing' ? (
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                                <rect x="6" y="4" width="4" height="16" rx="1" />
                                <rect x="14" y="4" width="4" height="16" rx="1" />
                            </svg>
                        ) : (
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                                <polygon points="6,3 20,12 6,21" />
                            </svg>
                        )}
                    </button>
                </div>
            )}
        </div>
    );
};

export default SentenceAnimator;
