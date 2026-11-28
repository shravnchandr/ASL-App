// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { TranslateResponse } from '../../types';

/** Right edge (mm) of every line printed, measured in the font it is printed in */
const rightEdges: { text: string; right: number }[] = [];

vi.mock('jspdf', async importOriginal => {
    const { jsPDF } = await importOriginal<typeof import('jspdf')>();
    // jsPDF sets its API methods on each instance, so wrap the instance's own
    class RecordingPDF extends jsPDF {
        constructor(...args: ConstructorParameters<typeof jsPDF>) {
            super(...args);
            const print = this.text.bind(this);
            this.text = ((text: string | string[], x: number, y: number, options?: { align?: string }) => {
                for (const line of Array.isArray(text) ? text : [text]) {
                    const width = this.getTextWidth(line);
                    rightEdges.push({ text: line, right: options?.align === 'right' ? x : x + width });
                }
                return print(text, x, y, options as never);
            }) as typeof this.text;
            this.save = (() => this) as unknown as typeof this.save;
        }
    }
    return { jsPDF: RecordingPDF };
});

const PAGE_RIGHT_EDGE = 210 - 20; // page width minus margin

describe('PDF export', () => {
    it('keeps long phrases and long sign words inside the page margins', async () => {
        const { pdf } = await import('../pdf');
        const longPhrase = 'My grandmother who lives in Massachusetts wants to know whether ' +
            'the hospital near the university is open tomorrow afternoon';
        const result: TranslateResponse = {
            query: longPhrase,
            asl_gloss_order: longPhrase.toUpperCase(),
            note: 'Time comes first.',
            signs: [{
                word: 'MASSACHUSETTS-INSTITUTE-OF-TECHNOLOGY-LIBRARY',
                simple_description: 'Spell it out letter by letter.',
                hand_shape: '', location: '', movement: '', non_manual_markers: '',
                is_fingerspelled: true, fingerspell_letters: ['M'],
            }],
        };
        await pdf.exportToPDF(result);
        expect(rightEdges.length).toBeGreaterThan(5);
        const outside = rightEdges.filter(e => e.right > PAGE_RIGHT_EDGE + 0.5);
        expect(outside).toEqual([]);
        expect(rightEdges.some(e => e.text.endsWith('…'))).toBe(true); // the title was shortened
    });
});
