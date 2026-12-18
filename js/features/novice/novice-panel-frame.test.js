import { describe, it, expect } from 'vitest';
import { clampRect, resizeRect, clampDockWidth, reserveSpace } from './novice-panel-frame.js';

describe('окно помощника: геометрия', () => {
    it('clampRect держит окно в пределах экрана и не меньше минимума', () => {
        expect(clampRect({ x: -50, y: -20, w: 100, h: 100 }, 1920, 1080)).toEqual({
            x: 8,
            y: 8,
            w: 300,
            h: 320,
        });
        const r = clampRect({ x: 1900, y: 1000, w: 400, h: 500 }, 1920, 1080);
        expect(r.x + r.w).toBeLessThanOrEqual(1912);
        expect(r.y + r.h).toBeLessThanOrEqual(1072);
        expect(clampRect({ x: 0, y: 0, w: 5000, h: 5000 }, 1280, 720)).toEqual({
            x: 8,
            y: 8,
            w: 1264,
            h: 704,
        });
    });

    it('resizeRect: правый нижний угол растит окно, левый край сдвигает x', () => {
        const start = { x: 500, y: 100, w: 400, h: 600 };
        expect(resizeRect(start, 'se', 50, 40, 1920, 1080)).toEqual({
            x: 500,
            y: 100,
            w: 450,
            h: 640,
        });
        expect(resizeRect(start, 'w', -100, 0, 1920, 1080)).toEqual({
            x: 400,
            y: 100,
            w: 500,
            h: 600,
        });
        // Левый край нельзя утянуть правее минимальной ширины: правый край стоит на месте.
        const narrow = resizeRect(start, 'w', 1000, 0, 1920, 1080);
        expect(narrow.w).toBe(300);
        expect(narrow.x + narrow.w).toBe(900);
        // Верхний край не уходит за экран.
        expect(resizeRect(start, 'n', 0, -500, 1920, 1080).y).toBe(8);
        // Правый край не выходит за экран.
        expect(resizeRect(start, 'e', 5000, 0, 1920, 1080).w).toBe(1920 - 8 - 500);
    });

    it('clampDockWidth: от минимума до 60% экрана', () => {
        expect(clampDockWidth(100, 1920)).toBe(300);
        expect(clampDockWidth(5000, 1920)).toBe(1152);
        expect(clampDockWidth(480, 1920)).toBe(480);
    });
});

describe('закреплённый помощник: место на странице', () => {
    it('сдвигает страницу, только если ей остаётся не меньше 1024 px', () => {
        const root = document.documentElement;
        reserveSpace(384, 1440);
        expect(root.classList.contains('novice-docked')).toBe(true);
        expect(root.style.getPropertyValue('--nv-dock-w')).toBe('384px');
        reserveSpace(384, 1280);
        expect(root.classList.contains('novice-docked')).toBe(false);
        expect(root.style.getPropertyValue('--nv-dock-w')).toBe('');
        reserveSpace(null, 2560);
        expect(root.classList.contains('novice-docked')).toBe(false);
    });
});
