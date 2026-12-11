/** @vitest-environment node */
import { describe, it, expect, vi } from 'vitest';
import { createSnowField, snowflakeCountFor } from './new-year-snow-core.js';
import { snowflakeCountFor as fromMode } from './new-year-mode.js';

function fakeCtx() {
    return {
        clearRect: vi.fn(),
        beginPath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        globalAlpha: 1,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
    };
}

describe('new-year-snow-core', () => {
    it('new-year-mode реэкспортирует ту же функцию подсчёта', () => {
        expect(fromMode).toBe(snowflakeCountFor);
    });

    it('число снежинок по площади; кадр рисует каждую снежинку', () => {
        const field = createSnowField();
        field.resize(1440, 900);
        expect(field.count).toBe(snowflakeCountFor(1440, 900));
        const ctx = fakeCtx();
        field.frame(ctx, 1000, true);
        expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 1440, 900);
        expect(ctx.arc).toHaveBeenCalledTimes(field.count);
        expect(ctx.stroke).not.toHaveBeenCalled();
        expect(ctx.globalAlpha).toBe(1);
    });

    it('светлая тема — контур у снежинок; уменьшение области сокращает поле', () => {
        const field = createSnowField();
        field.resize(1440, 900);
        const ctx = fakeCtx();
        field.frame(ctx, 16, false);
        expect(ctx.stroke).toHaveBeenCalledTimes(field.count);
        field.resize(320, 568);
        expect(field.count).toBe(48);
        field.setDark(true);
        expect(field.count).toBe(24);
    });

    it('в светлой теме снега вдвое больше, чем в тёмной', () => {
        expect(snowflakeCountFor(1440, 900, false)).toBe(185);
        expect(snowflakeCountFor(1440, 900, true)).toBe(93);
        expect(snowflakeCountFor(3840, 2160, false)).toBe(280);
        const field = createSnowField();
        field.resize(1440, 900);
        const dark = field.count;
        field.frame(fakeCtx(), 16, false);
        expect(field.count).toBeGreaterThanOrEqual(2 * dark - 1);
    });
});
