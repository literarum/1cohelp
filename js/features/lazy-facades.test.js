/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const training = vi.hoisted(() => ({
    setTrainingDependencies: vi.fn(),
    initTrainingSystem: vi.fn(),
    renderTrainingPage: vi.fn(async () => 'rendered'),
}));
vi.mock('./training.js', () => training);

const health = vi.hoisted(() => ({
    setBackgroundHealthTestsDependencies: vi.fn(),
    initBackgroundHealthTestsSystem: vi.fn(() => {
        window.runManualFullDiagnostic = async (opts) => ({ real: true, opts });
    }),
}));
vi.mock('./background-health-tests.js', () => health);

describe('training-lazy', () => {
    beforeEach(() => vi.clearAllMocks());

    it('не загружает training.js до первой отрисовки, затем передаёт зависимости один раз', async () => {
        const lazy = await import('./training-lazy.js');
        lazy.setTrainingDependencies({ a: 1 });
        lazy.initTrainingSystem();
        expect(training.initTrainingSystem).not.toHaveBeenCalled();

        await expect(lazy.renderTrainingPage()).resolves.toBe('rendered');
        expect(training.setTrainingDependencies).toHaveBeenCalledWith({ a: 1 });
        expect(training.initTrainingSystem).toHaveBeenCalledTimes(1);

        await lazy.renderTrainingPage();
        expect(training.initTrainingSystem).toHaveBeenCalledTimes(1);
        expect(training.renderTrainingPage).toHaveBeenCalledTimes(2);
    });

    it('зависимости, заданные после загрузки, пробрасываются в модуль', async () => {
        const lazy = await import('./training-lazy.js');
        await lazy.loadTrainingModule();
        lazy.setTrainingDependencies({ b: 2 });
        await Promise.resolve();
        await Promise.resolve();
        expect(training.setTrainingDependencies).toHaveBeenLastCalledWith(
            expect.objectContaining({ a: 1, b: 2 }),
        );
    });
});

describe('background-health-tests-lazy', () => {
    it('заглушка ручной диагностики догружает модуль и вызывает настоящую функцию', async () => {
        delete window.runManualFullDiagnostic;
        const lazy = await import('./background-health-tests-lazy.js');
        let hide;
        const hidden = new Promise((r) => (hide = r));
        lazy.setBackgroundHealthTestsDependencies({
            loadingOverlayManager: { whenHidden: () => hidden },
        });
        lazy.initBackgroundHealthTestsSystem();
        expect(typeof window.runManualFullDiagnostic).toBe('function');
        expect(health.initBackgroundHealthTestsSystem).not.toHaveBeenCalled();

        const res = await window.runManualFullDiagnostic({ x: 1 });
        expect(res).toEqual({ real: true, opts: { x: 1 } });
        expect(health.setBackgroundHealthTestsDependencies).toHaveBeenCalledTimes(1);
        expect(health.initBackgroundHealthTestsSystem).toHaveBeenCalledTimes(1);
        hide();
    });
});
