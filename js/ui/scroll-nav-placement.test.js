import { describe, it, expect } from 'vitest';
import { navRight } from './scroll-nav-placement.js';

const btn = { w: 40, right: 24 };
const band = { top: 700, bottom: 790 };

describe('кнопки «вверх/вниз» не прячутся под окнами', () => {
    it('окна нет на пути — обычное место', () => {
        expect(navRight(btn, band, [], 1440)).toBe(24);
        expect(navRight(btn, band, [{ left: 0, right: 600, top: 0, bottom: 900 }], 1440)).toBe(24);
        expect(navRight(btn, band, [{ left: 1000, right: 1430, top: 0, bottom: 600 }], 1440)).toBe(
            24,
        );
    });
    it('встают слева от окна, от двух подряд — тоже', () => {
        const a = { left: 1000, right: 1430, top: 0, bottom: 900 };
        expect(navRight(btn, band, [a], 1440)).toBe(454);
        const b = { left: 700, right: 990, top: 0, bottom: 900 };
        expect(navRight(btn, band, [b, a], 1440)).toBe(754);
    });
    it('места слева нет — у левого края, но не за экраном', () => {
        expect(navRight(btn, band, [{ left: 0, right: 1440, top: 0, bottom: 900 }], 1440)).toBe(
            1386,
        );
    });
});
