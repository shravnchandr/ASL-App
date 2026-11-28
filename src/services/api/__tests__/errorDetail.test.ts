import { describe, expect, it } from 'vitest';
import { errorDetail } from '../client';

describe('errorDetail', () => {
    it('keeps a string detail', () => {
        expect(errorDetail('Invalid admin password', 'x')).toBe('Invalid admin password');
    });

    it('reads the first message of a 422 validation list', () => {
        const detail = [{ loc: ['body', 'email'], msg: 'String should match pattern', type: 'string_pattern_mismatch' }];
        expect(errorDetail(detail, 'Failed')).toBe('String should match pattern');
    });

    it('falls back instead of showing [object Object]', () => {
        expect(errorDetail({ weird: true }, 'Failed to submit feedback.')).toBe('Failed to submit feedback.');
        expect(errorDetail(undefined, 'Failed')).toBe('Failed');
    });
});
