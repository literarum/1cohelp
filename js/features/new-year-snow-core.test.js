/** @vitest-environment node */
import { describe, it, expect, vi } from 'vitest';
import {
    createSnowField,
    createFramePacer,
    snowflakeCountFor,
    SNOW_MAX_FPS,
    SNOW_MAX_FPS_SOFTWARE,
} from './new-year-snow-core.js';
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

describe('new-year-snow-core: ограничитель кадров', () => {
    // кадры монитора за одну секунду
    const count = (pacer, hz) => {
        let n = 0;
        for (let i = 0; i < hz; i++) if (pacer.shouldDraw((i * 1000) / hz)) n++;
        return n;
    };

    it('60 Гц при потолке 60 — рисуется каждый кадр', () => {
        expect(count(createFramePacer(SNOW_MAX_FPS), 60)).toBe(60);
    });

    it('144 Гц и 120 Гц — не чаще ~72 к/с (раньше снег рисовался на каждый кадр монитора)', () => {
        expect(count(createFramePacer(SNOW_MAX_FPS), 144)).toBe(72);
        expect(count(createFramePacer(SNOW_MAX_FPS), 120)).toBe(60);
    });

    it('без аппаратного ускорения — 30 к/с на 60 Гц', () => {
        expect(SNOW_MAX_FPS_SOFTWARE).toBe(30);
        expect(count(createFramePacer(SNOW_MAX_FPS_SOFTWARE), 60)).toBe(30);
    });

    it('setMaxFps и reset', () => {
        const p = createFramePacer(60);
        p.setMaxFps(30);
        expect(count(p, 60)).toBe(30);
        p.reset();
        expect(p.shouldDraw(0)).toBe(true);
    });
});
