import { describe, it, expect } from 'vitest';
import { expandedWidth } from './search-expand.js';

describe('строка глобального поиска с открытой выдачей', () => {
    it('узкое поле расширяется до удобной ширины, если до края шапки хватает места', () => {
        expect(expandedWidth({ barLeft: 728, barWidth: 221, rowRight: 1450, comfort: 435 })).toBe(
            435,
        );
    });

    it('не выходит за край шапки', () => {
        expect(expandedWidth({ barLeft: 1100, barWidth: 221, rowRight: 1450, comfort: 435 })).toBe(
            350,
        );
    });

    it('широкое поле не сужается', () => {
        expect(expandedWidth({ barLeft: 191, barWidth: 814, rowRight: 1005, comfort: 435 })).toBe(
            814,
        );
        expect(expandedWidth({ barLeft: 348, barWidth: 433, rowRight: 781, comfort: 435 })).toBe(
            433,
        );
    });
});
