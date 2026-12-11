/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

function installSwMock({ waiting = null, controller = {} } = {}) {
    const update = vi.fn(() => Promise.resolve());
    const listeners = {};
    const registration = { update, addEventListener: vi.fn(), waiting };
    Object.defineProperty(navigator, 'serviceWorker', {
        value: {
            register: vi.fn(() => Promise.resolve(registration)),
            controller,
            addEventListener: vi.fn((type, fn) => {
                (listeners[type] ||= []).push(fn);
            }),
            removeEventListener: vi.fn(),
        },
        configurable: true,
    });
    return { update, registration, listeners };
}

async function loadModule() {
    vi.resetModules();
    delete window.__COPILOT_PWA_LIFECYCLE_REFRESH__;
    delete window.__COPILOT_PWA_CONTROLLER_WATCH__;
    return import('./pwa-register.js');
}

const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('initPwaShell: проверка новой версии', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    });
    afterEach(() => vi.useRealTimers());

    it('проверяет при запуске, периодически (пока вкладка видна) и при online', async () => {
        vi.useFakeTimers();
        const { update } = installSwMock();
        const { initPwaShell, PWA_UPDATE_CHECK_INTERVAL_MS } = await loadModule();
        initPwaShell();
        await flush();
        expect(update).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(PWA_UPDATE_CHECK_INTERVAL_MS);
        expect(update).toHaveBeenCalledTimes(2);

        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        vi.advanceTimersByTime(PWA_UPDATE_CHECK_INTERVAL_MS);
        expect(update).toHaveBeenCalledTimes(2);
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });

        window.dispatchEvent(new Event('online'));
        expect(update).toHaveBeenCalledTimes(3);
    });

    it('готовая версия при запуске без действий пользователя применяется сразу', async () => {
        const waiting = { postMessage: vi.fn() };
        const { listeners } = installSwMock({ waiting });
        const { initPwaShell } = await loadModule();
        initPwaShell();
        await flush();
        expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
        expect(listeners.controllerchange?.length).toBeGreaterThan(0);
        expect(document.getElementById('pwa-update-banner')).toBeNull();
    });

    it('после действий пользователя — баннер, без перезагрузки', async () => {
        const waiting = { postMessage: vi.fn() };
        installSwMock({ waiting });
        const { initPwaShell } = await loadModule();
        window.dispatchEvent(new Event('pointerdown'));
        initPwaShell();
        await flush();
        const banner = document.getElementById('pwa-update-banner');
        expect(banner).not.toBeNull();
        expect(banner.hidden).toBe(false);
        expect(waiting.postMessage).not.toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    });

    it('«Позже» скрывает плашку (стиль уважает hidden) и не возвращает её при следующей проверке', async () => {
        const waiting = { postMessage: vi.fn() };
        const { update } = installSwMock({ waiting });
        const { initPwaShell } = await loadModule();
        window.dispatchEvent(new Event('pointerdown'));
        initPwaShell();
        await flush();
        const banner = document.getElementById('pwa-update-banner');
        expect(getComputedStyle(banner).display).toBe('flex');
        document.getElementById('pwa-update-dismiss').click();
        expect(banner.hidden).toBe(true);
        expect(getComputedStyle(banner).display).toBe('none');
        const calls = update.mock.calls.length;
        window.dispatchEvent(new Event('focus'));
        window.dispatchEvent(new Event('online'));
        await flush();
        expect(update.mock.calls.length).toBeGreaterThanOrEqual(calls);
        expect(banner.hidden).toBe(true);
        expect(waiting.postMessage).not.toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    });

    it('смена controller из другой вкладки показывает «Перезагрузить»', async () => {
        const { listeners } = installSwMock();
        const { initPwaShell } = await loadModule();
        initPwaShell();
        await flush();
        listeners.controllerchange.forEach((fn) => fn());
        expect(document.getElementById('pwa-update-banner-text').textContent).toMatch(
            /другой вкладке/,
        );
        expect(document.getElementById('pwa-update-apply').textContent).toBe('Перезагрузить');
    });
});
