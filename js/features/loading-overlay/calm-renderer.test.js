/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createCalmRenderer, CALM_EXIT_MS } from './calm-renderer.js';
import { createOverlayRenderer } from './renderer-factory.js';
import { bootHoldMs, CALM_MIN_VISIBLE_MS, MIN_VISIBLE_MS, NOVA_MIN_VISIBLE_MS } from './manager.js';

describe('экран загрузки calm', () => {
    afterEach(() => {
        vi.useRealTimers();
        localStorage.clear();
    });

    it('контракт отрисовщика совпадает с «Космосом» и finish завершается', async () => {
        vi.useFakeTimers();
        document.body.innerHTML = '<div id="custom-loading-overlay"><canvas id="c"></canvas></div>';
        const r = createCalmRenderer(document.getElementById('c'));
        r.start();
        expect(r.isRunning).toBe(true);
        expect(document.getElementById('custom-loading-overlay').classList.contains('lo-calm-running')).toBe(true);
        r.setTheme('light');
        let done = false;
        r.finish().then(() => (done = true));
        await vi.advanceTimersByTimeAsync(CALM_EXIT_MS + 5);
        expect(done).toBe(true);
        r.stop();
        expect(r.isRunning).toBe(false);
    });

    it('фабрика по умолчанию выдаёт «Сверхновую», calm — по выбору', () => {
        document.body.innerHTML = '<canvas id="c"></canvas>';
        expect(createOverlayRenderer(document.getElementById('c')).kind).toBe('nova');
        expect(createOverlayRenderer(document.getElementById('c'), 'calm').kind).toBe('calm');
    });

    it('удержание: calm — без искусственной задержки, nova — ≈4 с, cosmic — 7 с, quick — 0', () => {
        expect(bootHoldMs({ style: 'nova', duration: 'full' })).toBe(NOVA_MIN_VISIBLE_MS);
        expect(NOVA_MIN_VISIBLE_MS).toBeGreaterThan(3000);
        expect(NOVA_MIN_VISIBLE_MS).toBeLessThan(MIN_VISIBLE_MS);
        expect(bootHoldMs({ style: 'nova', duration: 'quick' })).toBe(0);
        expect(bootHoldMs({ style: 'calm', duration: 'full' })).toBe(CALM_MIN_VISIBLE_MS);
        expect(CALM_MIN_VISIBLE_MS).toBeLessThan(1000);
        expect(bootHoldMs({ style: 'cosmic', duration: 'full' })).toBe(MIN_VISIBLE_MS);
        expect(bootHoldMs({ style: 'cosmic', duration: 'quick' })).toBe(0);
        expect(bootHoldMs({ style: 'calm', duration: 'full' }, 0)).toBe(0);
    });
});
