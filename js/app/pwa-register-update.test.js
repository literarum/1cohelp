/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { initPwaShell, PWA_UPDATE_CHECK_INTERVAL_MS } from './pwa-register.js';

describe('initPwaShell: проверка новой версии', () => {
    afterEach(() => vi.useRealTimers());

    it('периодически вызывает registration.update(), пока вкладка видна, и при online', async () => {
        vi.useFakeTimers();
        const update = vi.fn(() => Promise.resolve());
        const registration = { update, addEventListener: vi.fn(), waiting: null };
        Object.defineProperty(navigator, 'serviceWorker', {
            value: {
                register: vi.fn(() => Promise.resolve(registration)),
                controller: {},
                addEventListener: vi.fn(),
            },
            configurable: true,
        });
        initPwaShell();
        await vi.waitFor(() => expect(navigator.serviceWorker.register).toHaveBeenCalled());
        await Promise.resolve();
        await Promise.resolve();
        expect(update).not.toHaveBeenCalled();

        vi.advanceTimersByTime(PWA_UPDATE_CHECK_INTERVAL_MS);
        expect(update).toHaveBeenCalledTimes(1);

        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        vi.advanceTimersByTime(PWA_UPDATE_CHECK_INTERVAL_MS);
        expect(update).toHaveBeenCalledTimes(1);
        Object.defineProperty(document, 'visibilityState', {
            value: 'visible',
            configurable: true,
        });

        window.dispatchEvent(new Event('online'));
        expect(update).toHaveBeenCalledTimes(2);
    });
});
