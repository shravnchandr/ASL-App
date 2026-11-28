// @vitest-environment node
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { editDistance, reasonLabel, searchSigns, stemForms } from '../signSearch';

const meta: Record<string, { category?: string }> = JSON.parse(fs.readFileSync('public/sign-data/metadata.json', 'utf8')).signs;
const SIGNS = Object.keys(meta).sort();
const search = (q: string) => searchSigns(q, SIGNS, s => meta[s]?.category);
const top = (q: string) => search(q).hits.map(h => h.sign);

describe('dictionary search', () => {
    it('finds a sign by its name, its key, or a number', () => {
        expect(top('hello')[0]).toBe('hello');
        expect(top('3')).toEqual(['three']);
        for (const q of ['thank you', 'thank-you', 'thankyou', 'Thank You']) expect(top(q)[0]).toBe('thank_you');
    });

    it('finds same-meaning words, and says why', () => {
        const cases: Record<string, string> = { mom: 'mother', restroom: 'bathroom', done: 'finished', hi: 'hello', eat: 'food', grandma: 'grandmother', mad: 'angry' };
        for (const [q, sign] of Object.entries(cases)) {
            const hit = search(q).hits[0];
            expect(hit.sign, q).toBe(sign);
            expect(reasonLabel(hit.reason), q).toBe(`matches “${q}”`);
        }
    });

    it('finds inflected forms without mangling words that only look inflected', () => {
        expect(top('friends')).toContain('friend');
        expect(top('reading')).toContain('read');
        expect(top('writing')).toContain('write');
        expect(top('sitting')).toContain('sit');
        expect(top('eating')[0]).toBe('food');
        for (const w of ['morning', 'scared', 'tired', 'need', 'finished']) expect(top(w)[0], w).toBe(w);
    });

    it('tolerates typos, but only from 4 letters and never towards single letters', () => {
        for (const [q, sign] of [['tomorow', 'tomorrow'], ['bathrom', 'bathroom'], ['thristy', 'thirsty']]) {
            const hit = search(q).hits[0];
            expect(hit.sign).toBe(sign);
            expect(hit.reason?.kind).toBe('typo');
        }
        expect(top('hi')).toEqual(['hello']);        // not h, i, thirsty or which
        expect(top('mom')).toEqual(['mother']);      // not m
        expect(search('xyz').hits).toEqual([]);
        expect(top('spaghetti')).toEqual([]);
    });

    it('finds groups by name, from the library categories and the learning levels', () => {
        expect(top('months')).toHaveLength(12);
        expect(top('month').every(s => meta[s].category === 'months')).toBe(true); // not food from "Months & Essentials"
        expect(top('numbers')).toHaveLength(10);
        expect(new Set(top('questions'))).toEqual(new Set(['how', 'when', 'where', 'which', 'who', 'why']));
        expect(top('feelings')).toContain('happy');
        expect(top('emotions')).toContain('sad');
        expect(top('greeting')).toContain('hello');
    });

    it('ranks the exact sign before the group it names', () => {
        const hits = search('family').hits;
        expect(hits[0].sign).toBe('family');
        expect(hits[0].reason).toBeUndefined();
        expect(hits.slice(1).map(h => h.sign)).toEqual(expect.arrayContaining(['mother', 'friend']));
    });

    it('matches each word of a phrase', () => {
        expect(new Set(top('good morning'))).toEqual(new Set(['good', 'morning']));
    });

    it('offers related signs only when nothing matches, never as a match', () => {
        expect(search('dad')).toEqual({ hits: [], related: ['family'] });
        expect(search('drink')).toEqual({ hits: [], related: ['water'] });
        expect(search('mom').related).toEqual([]);
    });

    it('finds nothing for punctuation alone, instead of every sign', () => {
        for (const q of ['?', '...', '-', 'fs-', '!!']) expect(search(q), q).toEqual({ hits: [], related: [] });
    });

    it('normalises each word of a phrase like the whole query', () => {
        expect(new Set(top('good morning!'))).toEqual(new Set(['good', 'morning']));
        expect(top('hi, mom')).toEqual(expect.arrayContaining(['hello', 'mother']));
        expect(top('need 3')).toEqual(expect.arrayContaining(['need', 'three']));
    });

    it('ranks closer spellings first', () => {
        // "bathaaom" is 2 edits from "bathrom" and sorts first by name; "bathroom" is 1 edit
        const hits = searchSigns('bathrom', ['bathaaom', 'bathroom'], () => undefined).hits;
        expect(hits.map(h => h.sign)).toEqual(['bathroom', 'bathaaom']);
    });

    it('shows no note when an abbreviation is just the start of the name', () => {
        expect(search('jan').hits[0]).toMatchObject({ sign: 'january' });
        expect(search('jan').hits[0].reason).toBeUndefined();
        expect(search('jan 3').hits.map(h => h.sign)).toEqual(expect.arrayContaining(['january', 'three']));
    });

    it('keeps words with their own ASL sign as related, not the same', () => {
        expect(search('terrible')).toEqual({ hits: [], related: ['bad'] });
    });

    it('returns every sign for an empty search', () => {
        expect(search('  ').hits).toHaveLength(SIGNS.length);
    });
});

describe('search helpers', () => {
    it('keeps the raw word among its forms', () => {
        expect(stemForms('morning')).toContain('morning');
        expect(stemForms('friends')).toEqual(new Set(['friends', 'friend']));
        expect(stemForms('bed')).toEqual(new Set(['bed']));
    });

    it('counts an adjacent swap as one edit', () => {
        expect(editDistance('thristy', 'thirsty', 2)).toBe(1);
        expect(editDistance('tomorow', 'tomorrow', 2)).toBe(1);
        expect(editDistance('cat', 'dog', 1)).toBeGreaterThan(1);
    });
});
