import { describe, expect, it } from 'vitest';
import { modeFromSearch } from '../cameraMode';

describe('camera mode links', () => {
    it('opens sign mode from the new link and from old phrase links', () => {
        expect(modeFromSearch('?mode=signs')).toBe('phrases');
        expect(modeFromSearch('?mode=phrases')).toBe('phrases'); // shared before the rename
    });

    it('opens Letters otherwise', () => {
        expect(modeFromSearch('')).toBe('letters');
        expect(modeFromSearch('?mode=letters')).toBe('letters');
        expect(modeFromSearch('?mode=other')).toBe('letters');
    });
});
