import { afterEach, describe, expect, it } from 'vitest';
import { APP_BUILD, readCachedResult, writeCachedResult } from '../resultCache';
import type { TranslateResponse } from '../../types';

const RESPONSE = { query: 'What is your name?', note: '', signs: [{ word: 'WHAT' }] } as unknown as TranslateResponse;

afterEach(() => sessionStorage.clear());

describe('result cache', () => {
    it('returns a result saved by this build', () => {
        writeCachedResult('What is your name?', RESPONSE);
        expect(readCachedResult('What  is your name? ')?.signs[0].word).toBe('WHAT');
    });

    it('ignores a result saved by another build (a deploy may translate differently)', () => {
        sessionStorage.setItem('asl_result:v3:What is your name?',
            JSON.stringify({ savedAt: Date.now(), build: `not-${APP_BUILD}`, response: RESPONSE }));
        expect(readCachedResult('What is your name?')).toBeNull();
        // Entries from before builds were recorded have none
        sessionStorage.setItem('asl_result:v3:Hello', JSON.stringify({ savedAt: Date.now(), response: RESPONSE }));
        expect(readCachedResult('Hello')).toBeNull();
    });

    it('clears other builds’ and expired entries when it saves', () => {
        sessionStorage.setItem('asl_result:v3:old', JSON.stringify({ savedAt: Date.now(), build: 'old', response: RESPONSE }));
        sessionStorage.setItem('asl_result:v3:stale', JSON.stringify({ savedAt: 0, build: APP_BUILD, response: RESPONSE }));
        sessionStorage.setItem('asl_practice_words', '["hello"]');  // not ours: kept
        writeCachedResult('new', RESPONSE);
        expect(sessionStorage.getItem('asl_result:v3:old')).toBeNull();
        expect(sessionStorage.getItem('asl_result:v3:stale')).toBeNull();
        expect(sessionStorage.getItem('asl_practice_words')).toBe('["hello"]');
        expect(readCachedResult('new')).not.toBeNull();
    });
});
