import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createNovaRenderer, novaBudget, vortexState, NOVA_EXIT_MS } from './nova-renderer.js';

describe('nova-renderer («Сверхновая»)', () => {
    beforeEach(() => localStorage.clear());

    it('бюджет частиц: по экрану и ядрам, с нижним порогом', () => {
        const big = novaBudget({ width: 1440, height: 900, cores: 8, reduced: false });
        const weak = novaBudget({ width: 1440, height: 900, cores: 4, reduced: false });
        const tiny = novaBudget({ width: 320, height: 480, cores: 2, reduced: true });
        expect(big.vortex).toBeGreaterThan(3000);
        expect(weak.vortex).toBeLessThan(big.vortex);
        expect(tiny.vortex).toBeGreaterThan(0.35 * big.vortex);
        expect(tiny.vortex).toBeLessThan(weak.vortex);
    });

    it('вихрь: частица падает к ядру, угол растёт непрерывно и ускоряется у центра', () => {
        const p = { a0: 0.02, v: 1, theta0: 0 };
        let prev = vortexState(p, 0);
        const steps = [];
        for (let t = 0.05; t < 10; t += 0.05) {
            const s = vortexState(p, t);
            if (s.a < prev.a) break; // новый цикл
            expect(s.r).toBeLessThanOrEqual(prev.r);
            expect(s.theta).toBeGreaterThanOrEqual(prev.theta);
            steps.push(s.theta - prev.theta);
            prev = s;
        }
        expect(steps.length).toBeGreaterThan(50);
        expect(steps[steps.length - 1]).toBeGreaterThan(steps[0] * 3);
    });

    it('без 2D-контекста: start/stop и finish по таймеру не зависают', async () => {
        vi.useFakeTimers();
        document.body.innerHTML = '<canvas id="c"></canvas>';
        const r = createNovaRenderer(document.getElementById('c'));
        expect(r.kind).toBe('nova');
        r.start();
        expect(r.isRunning).toBe(true);
        r.setProgress(55);
        r.setProgress('мусор');
        r.setTheme('light');
        const done = r.finish();
        expect(r.finish()).toBe(done);
        vi.advanceTimersByTime(NOVA_EXIT_MS);
        await expect(done).resolves.toBeUndefined();
        r.stop();
        expect(r.isRunning).toBe(false);
        vi.useRealTimers();
    });
});
