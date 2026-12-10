import { describe, it, expect } from 'vitest';
import { overlayThumbGeometry, scrollTopForThumbOffset } from './overlay-scrollbar.js';

describe('бегунок прокрутки окна поверх контента', () => {
    it('нечего прокручивать — бегунка нет', () => {
        expect(overlayThumbGeometry({ viewport: 800, content: 800, scrollTop: 0 }).scrollable).toBe(
            false,
        );
        expect(overlayThumbGeometry({ viewport: 800, content: 801, scrollTop: 0 }).scrollable).toBe(
            false,
        );
    });
    it('размер пропорционален видимой доле, положение — прокрутке', () => {
        const top = overlayThumbGeometry({ viewport: 500, content: 2000, scrollTop: 0 });
        expect(top).toEqual({ scrollable: true, size: 125, offset: 0 });
        const end = overlayThumbGeometry({ viewport: 500, content: 2000, scrollTop: 1500 });
        expect(end.offset).toBe(375);
    });
    it('минимальный размер бегунка на очень длинной странице', () => {
        expect(overlayThumbGeometry({ viewport: 500, content: 100000, scrollTop: 0 }).size).toBe(
            32,
        );
    });
    it('перетаскивание: положение бегунка ↔ прокрутка взаимно обратны', () => {
        const g = overlayThumbGeometry({ viewport: 500, content: 2000, scrollTop: 900 });
        expect(
            scrollTopForThumbOffset({
                viewport: 500,
                content: 2000,
                thumbOffset: g.offset,
                thumbSize: g.size,
            }),
        ).toBe(900);
        expect(
            scrollTopForThumbOffset({
                viewport: 500,
                content: 2000,
                thumbOffset: 9999,
                thumbSize: g.size,
            }),
        ).toBe(1500);
        expect(
            scrollTopForThumbOffset({
                viewport: 500,
                content: 2000,
                thumbOffset: -50,
                thumbSize: g.size,
            }),
        ).toBe(0);
    });
});
