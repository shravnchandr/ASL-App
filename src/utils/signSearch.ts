import { LEVELS } from '../constants/levels';
import { SIGN_ALIASES } from '../constants/signAliases';
import { formatSignName } from './format';
import { toSignKey } from './signDataLoader';

/** Why a sign is in the results, when it isn't its own name */
export type MatchReason =
    | { kind: 'alias'; term: string }      // a same-meaning word (restroom → bathroom)
    | { kind: 'category'; term: string }   // a group name (months, feelings)
    | { kind: 'typo'; term: string };      // a close spelling (tomorow → tomorrow): the word it was close to

export interface SearchHit {
    sign: string;
    /** Higher is better; results are sorted by it, then by name */
    score: number;
    reason?: MatchReason;
}

export interface SearchResult {
    hits: SearchHit[];
    /** Signs that are not a match but worth a look (dad → family); only when nothing matched */
    related: string[];
}

const SCORE = { exact: 100, alias: 90, stem: 85, aliasStem: 80, prefix: 70, substring: 60, category: 50, word: 40, typo: 30 };

/** Spaces, hyphens and underscores removed: "thank you", "thank-you", "thankyou" and thank_you agree */
const compact = (s: string) => s.replace(/[\s_-]+/g, '');

/**
 * The word and the bases it may be an inflection of (friends → friend,
 * reading → read, writing → write, sitting → sit). The raw word is always kept,
 * so a word that only looks inflected (morning, scared, bed) still matches
 * itself; bases shorter than 3 letters are dropped.
 */
export function stemForms(word: string): Set<string> {
    const w = word.toLowerCase().replace(/'s$/, '');
    const out = new Set([w]);
    const add = (base: string) => { if (base.length >= 3) out.add(base); };
    const withEndings = (base: string) => {
        add(base);
        add(base + 'e');
        if (/([b-df-hj-np-tv-z])\1$/.test(base)) add(base.slice(0, -1)); // sitting → sit
    };
    if (w.length < 4) return out;
    if (w.endsWith('ies')) add(w.slice(0, -3) + 'y');
    if (w.endsWith('es')) add(w.slice(0, -2));
    if (w.endsWith('s') && !w.endsWith('ss')) add(w.slice(0, -1));
    if (w.endsWith('ing')) withEndings(w.slice(0, -3));
    if (w.endsWith('ed')) withEndings(w.slice(0, -2));
    return out;
}

const overlaps = (a: Set<string>, b: Set<string>) => [...a].some(x => b.has(x));

/** Edit distance with adjacent swaps counting as one (thristy → thirsty) */
export function editDistance(a: string, b: string, max: number): number {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
                d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
            }
        }
    }
    return d[a.length][b.length];
}

/** Typos allowed for a query: none below 4 letters (hi, mom must not become h, i, m) */
const typoBudget = (len: number) => (len < 4 ? 0 : len <= 6 ? 1 : 2);

/** Words for the library's own categories (metadata.json `category`) */
const LIBRARY_CATEGORY_WORDS: Record<string, { label: string; words: string[] }> = {
    alphabet: { label: 'Alphabet', words: ['alphabet', 'letters', 'letter', 'abc', 'fingerspelling', 'fingerspell'] },
    numbers: { label: 'Numbers', words: ['numbers', 'number', 'digits', 'digit', 'counting', 'count'] },
    months: { label: 'Months', words: ['months', 'month'] },
};
const LIBRARY_WORDS = new Set(Object.values(LIBRARY_CATEGORY_WORDS).flatMap(c => c.words));

/**
 * Group words → signs, from the learning levels' names ("Greetings & Basics",
 * "Feelings", "Places & Things", …), so a new level is searchable without
 * editing this file. Months, numbers and letters come from the library's own
 * categories instead: the "Months & Essentials" level also holds food and want.
 */
function buildCategories(): Map<string, { label: string; signs: Set<string> }> {
    const groups = new Map<string, { label: string; signs: Set<string> }>();
    const addGroup = (words: string[], label: string, signs: Iterable<string>) => {
        for (const word of words) {
            const g = groups.get(word) ?? { label, signs: new Set<string>() };
            for (const s of signs) g.signs.add(s);
            groups.set(word, g);
        }
    };
    for (const level of LEVELS) {
        const words = level.name.toLowerCase().split(/[^a-z]+/)
            .filter(w => w.length >= 3 && w !== 'and' && !LIBRARY_WORDS.has(w));
        addGroup(words, level.name, level.signs);
    }
    const level = (name: string) => LEVELS.find(l => l.name === name)?.signs ?? [];
    addGroup(['emotions', 'emotion'], 'Feelings', level('Feelings'));
    addGroup(['verbs'], 'Actions', level('Actions'));
    return groups;
}

const CATEGORIES = buildCategories();

/**
 * Rank library signs for a dictionary search. Instant and offline: names,
 * same-meaning aliases, inflections, group names, and (only when nothing else
 * matched) close spellings. Related words never count as a match.
 */
export function searchSigns(
    query: string,
    signs: readonly string[],
    /** The library category of a sign (metadata.json), for "months", "numbers", "letters" */
    categoryOf: (sign: string) => string | undefined = () => undefined,
): SearchResult {
    const raw = query.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!raw) return { hits: signs.map(sign => ({ sign, score: 0 })), related: [] };

    const qKey = compact(toSignKey(raw));           // "3" → three, "thank-you" → thankyou
    // Nothing searchable ("?", "...", "fs-"): no results, not every sign as a prefix of ""
    if (!qKey) return { hits: [], related: [] };
    const qForms = stemForms(qKey);
    // Each word normalised the same way: "good morning!", "hi, mom", "need 3"
    const words = raw.split(' ').map(w => compact(toSignKey(w))).filter(Boolean);
    const best = new Map<string, SearchHit>();
    const offer = (hit: SearchHit) => {
        const prev = best.get(hit.sign);
        if (!prev || hit.score > prev.score) best.set(hit.sign, hit);
    };

    for (const sign of signs) {
        const key = compact(sign);
        const name = formatSignName(sign).toLowerCase();
        const same = SIGN_ALIASES[sign]?.same ?? [];

        if (qKey && qKey === key) { offer({ sign, score: SCORE.exact }); continue; }
        const alias = same.find(a => compact(a) === qKey);
        // An alias that is just the start of the name (jan, sept) needs no note
        if (alias) offer({ sign, score: SCORE.alias, reason: key.startsWith(compact(alias)) ? undefined : { kind: 'alias', term: alias } });
        if (key.length > 1 && overlaps(qForms, stemForms(key))) offer({ sign, score: SCORE.stem });
        const aliasStem = same.find(a => overlaps(qForms, stemForms(compact(a))));
        if (aliasStem) offer({ sign, score: SCORE.aliasStem, reason: { kind: 'alias', term: aliasStem } });
        if (name.split(' ').some(w => w.startsWith(raw)) || key.startsWith(qKey)) offer({ sign, score: SCORE.prefix });
        // Inside a name only from 3 letters: "hi" must not find thirsty and which
        else if (raw.length >= 3 && name.includes(raw)) offer({ sign, score: SCORE.substring });

        // Several words ("good morning"): each word that is a sign or an alias
        if (words.length > 1) {
            for (const word of words) {
                const forms = stemForms(word);
                if ((key.length > 1 && overlaps(forms, stemForms(key))) || same.some(a => compact(a) === word)) {
                    offer({ sign, score: SCORE.word, reason: key === word || key.startsWith(word) ? undefined : { kind: 'alias', term: word } });
                }
            }
        }
    }

    // Group names: "months", "feelings", "greeting"
    for (const [word, group] of CATEGORIES) {
        if (!overlaps(qForms, stemForms(word))) continue;
        for (const sign of signs) {
            if (group.signs.has(sign)) offer({ sign, score: SCORE.category, reason: { kind: 'category', term: group.label } });
        }
    }
    for (const [category, { label, words: catWords }] of Object.entries(LIBRARY_CATEGORY_WORDS)) {
        if (!catWords.some(w => overlaps(qForms, stemForms(w)))) continue;
        for (const sign of signs) {
            if (categoryOf(sign) === category) offer({ sign, score: SCORE.category, reason: { kind: 'category', term: label } });
        }
    }

    // Close spellings, only when nothing else matched; never single-letter signs
    if (best.size === 0) {
        const budget = typoBudget(qKey.length);
        if (budget > 0) {
            for (const sign of signs) {
                const key = compact(sign);
                if (key.length === 1) continue;
                const candidates = [key, ...(SIGN_ALIASES[sign]?.same ?? []).map(compact)];
                // The closest spelling counts, and closer signs rank first
                let dist = budget + 1;
                let closest = key;
                for (const c of candidates) {
                    const d = c.length > 1 ? editDistance(qKey, c, budget) : budget + 1;
                    if (d < dist) { dist = d; closest = c; }
                }
                if (dist <= budget) offer({ sign, score: SCORE.typo - dist, reason: { kind: 'typo', term: closest } });
            }
        }
    }

    const hits = [...best.values()].sort((a, b) => b.score - a.score || a.sign.localeCompare(b.sign));

    // Related, never as a match: only when nothing matched
    const related: string[] = [];
    if (hits.length === 0) {
        const forms = new Set([...qForms, ...words.flatMap(w => [...stemForms(w)])]);
        for (const sign of signs) {
            const terms = SIGN_ALIASES[sign]?.related ?? [];
            if (terms.some(t => overlaps(forms, stemForms(compact(t))))) related.push(sign);
        }
    }
    return { hits, related };
}

/** A short, muted note for a result whose name isn't what was typed */
export function reasonLabel(reason: MatchReason | undefined): string | null {
    if (!reason) return null;
    if (reason.kind === 'alias') return `matches “${reason.term}”`;
    if (reason.kind === 'category') return reason.term;
    return 'close spelling';  // the card shows the name itself
}
