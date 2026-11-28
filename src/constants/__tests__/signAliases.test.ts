// @vitest-environment node
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SIGN_ALIASES } from '../signAliases';

const signs = Object.keys(JSON.parse(fs.readFileSync('public/sign-data/metadata.json', 'utf8')).signs);
const compact = (s: string) => s.replace(/[\s_-]+/g, '');
const signKeys = new Set(signs.map(compact));

describe('sign aliases', () => {
    it('only describe signs that are in the library', () => {
        expect(Object.keys(SIGN_ALIASES).filter(k => !signs.includes(k))).toEqual([]);
    });

    it('are lowercase, trimmed and listed once', () => {
        for (const [sign, { same = [], related = [] }] of Object.entries(SIGN_ALIASES)) {
            for (const term of [...same, ...related]) {
                expect(term, sign).toBe(term.trim().toLowerCase());
                expect(term.length, sign).toBeGreaterThan(1);
            }
            expect(new Set(same).size, sign).toBe(same.length);
            expect(new Set(related).size, sign).toBe(related.length);
        }
    });

    it('never take over another sign (no alias is itself a library sign)', () => {
        const clashes = Object.entries(SIGN_ALIASES).flatMap(([sign, { same = [], related = [] }]) =>
            [...same, ...related].filter(t => signKeys.has(compact(t))).map(t => `${sign}: ${t}`));
        expect(clashes).toEqual([]);
    });

    it('give each same-meaning word to one sign only', () => {
        const owner = new Map<string, string>();
        const twice: string[] = [];
        for (const [sign, { same = [] }] of Object.entries(SIGN_ALIASES)) {
            for (const t of same) {
                if (owner.has(t)) twice.push(`${t}: ${owner.get(t)} and ${sign}`);
                owner.set(t, sign);
            }
        }
        expect(twice).toEqual([]);
    });

    it('never list a word as both the same and only related for one sign', () => {
        for (const [sign, { same = [], related = [] }] of Object.entries(SIGN_ALIASES)) {
            expect(same.filter(t => related.includes(t)), sign).toEqual([]);
        }
    });
});
