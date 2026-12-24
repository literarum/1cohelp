import { describe, it, expect } from 'vitest';
import { formatBytes } from './format.js';
import { pluralRu } from './plural.js';

describe('formatBytes', () => {
    it('единицы и дробная часть по-русски', () => {
        expect(formatBytes(0)).toBe('0 Б');
        expect(formatBytes(512)).toBe('512 Б');
        expect(formatBytes(1536)).toBe('1,5 КБ');
        expect(formatBytes(5 * 1024 * 1024)).toBe('5 МБ');
        expect(formatBytes(245.4 * 1024 * 1024)).toBe('245 МБ');
    });
    it('неизвестный размер — прочерк, а не NaN', () => {
        for (const v of [-1, NaN, undefined, null, '12']) expect(formatBytes(v)).toBe('—');
        expect(formatBytes(null, '')).toBe('');
    });
});

describe('pluralRu', () => {
    const f = ['час', 'часа', 'часов'];
    it('целые, сотни и второй десяток', () => {
        const got = [0, 1, 2, 5, 11, 12, 14, 21, 22, 25, 101, 111, 112, -1].map((n) =>
            pluralRu(n, f),
        );
        expect(got.join(' ')).toBe(
            'часов час часа часов часов часов часов час часа часов час часов часов час',
        );
    });
    it('дробное число и формы по отдельности', () => {
        expect(pluralRu(1.5, f)).toBe('часа');
        expect(pluralRu(5, 'час', 'часа', 'часов')).toBe('часов');
    });
});
