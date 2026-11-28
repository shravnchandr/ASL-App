import React, { useMemo, useState } from 'react';

/**
 * Signs to suggest first. Chosen from both bundles' sign_reliability.json
 * (signers not seen in training): each is read correctly at least 87% of the
 * time by phrases05 and by frozen phrases07 (n ≥ 55 clips each), and none of
 * them is commonly mistaken for another one in this list. Re-check them when a
 * model is re-exported.
 */
export const SUGGESTED_SIGNS = ['please', 'drink', 'dad', 'sick', 'read', 'milk'] as const;

interface PhraseVocabularyProps {
    /** The loaded model's vocabulary; null while it loads */
    labels: string[] | null;
}

/** "Try signing" suggestions and a searchable list of every sign the model knows. */
export const PhraseVocabulary: React.FC<PhraseVocabularyProps> = ({ labels }) => {
    const [query, setQuery] = useState('');
    const known = useMemo(() => new Set(labels ?? []), [labels]);
    const suggestions = SUGGESTED_SIGNS.filter(s => known.has(s));
    const sorted = useMemo(
        () => [...(labels ?? [])].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })),
        [labels],
    );
    const needle = query.trim().toLowerCase();
    const matches = needle ? sorted.filter(l => l.toLowerCase().includes(needle)) : sorted;

    if (!labels) return null;
    return (
        <div className="phrase-vocab">
            {suggestions.length > 0 && (
                <p className="phrase-vocab__try">
                    <span className="phrase-vocab__try-label">Try signing:</span>
                    {suggestions.map(s => <span key={s} className="phrase-vocab__chip">{s}</span>)}
                </p>
            )}
            <details className="phrase-vocab__all">
                <summary>All {labels.length} signs it knows</summary>
                <input
                    type="search"
                    className="phrase-vocab__search"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    placeholder="Find a sign"
                    aria-label="Find a sign the model knows"
                />
                {matches.length > 0 ? (
                    <ul className="phrase-vocab__list">
                        {matches.map(l => <li key={l}>{l}</li>)}
                    </ul>
                ) : (
                    <p className="phrase-mode__note">Not in this model's {labels.length} signs.</p>
                )}
            </details>
        </div>
    );
};
