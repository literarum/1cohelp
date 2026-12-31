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

describe('ручная проверка: видна настоящая причина', () => {
    const URL_SW = 'http://localhost/sw.js';
    const worker = (state) => {
        const w = new EventTarget();
        w.state = state;
        return w;
    };
    function registration({ update = async () => {}, installing = null, waiting = null } = {}) {
        const { registration: reg } = installSwMock({ waiting });
        Object.assign(reg, {
            update,
            installing,
            active: { scriptURL: URL_SW },
            removeEventListener: vi.fn(),
        });
        navigator.serviceWorker.getRegistration = async () => reg;
        return reg;
    }
    const broken = async () => {
        throw new TypeError('Failed to update a ServiceWorker');
    };
    const reply = (status, type) => async () =>
        new Response('', { status, headers: { 'content-type': type } });
    const check = async () => {
        const m = await loadModule();
        const result = await m.checkForAppUpdateNow();
        return { ...result, ...m.describeUpdateCheck(result) };
    };
    beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => {}));
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it.each([
        ['refused', reply(403, 'text/html'), /закрыт \(код 403\)/],
        ['refused', reply(503, 'text/html'), /временно не работает \(код 503\)/],
        ['replaced', reply(200, 'text/html'), /другая страница/],
        ['failed', reply(200, 'text/javascript'), /временным/],
        ['unreachable', broken, /не отвечает/],
    ])('%s', async (status, fetch, text) => {
        registration({ update: broken });
        vi.stubGlobal('fetch', fetch);
        const r = await check();
        expect(r.status).toBe(status);
        expect(r.short).toBe('Не удалось проверить');
        expect(r.note).toMatch(text);
    });

    it('без интернета сайт не опрашивается', async () => {
        registration({ update: broken });
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);
        vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
        expect((await check()).status).toBe('offline');
        expect(fetch).not.toHaveBeenCalled();
    });

    it('версия, скачанная не целиком, не выдаётся за «последнюю»', async () => {
        const w = worker('installing');
        registration({ installing: w });
        setTimeout(() => {
            w.state = 'redundant';
            w.dispatchEvent(new Event('statechange'));
        }, 5);
        const r = await check();
        expect(r.status).toBe('incomplete');
        expect(r.short).not.toMatch(/последняя/);
    });

    it('долгая загрузка — «скачивается», а не «последняя версия»', async () => {
        vi.useFakeTimers();
        registration({ installing: worker('installing') });
        const m = await loadModule();
        const result = m.checkForAppUpdateNow();
        await vi.advanceTimersByTimeAsync(61000);
        expect(await result).toEqual({ status: 'downloading' });
    });

    it('новой версии нет; готовая предлагается, даже если связи уже нет', async () => {
        registration();
        expect((await check()).status).toBe('none');
        registration({ update: broken, waiting: { postMessage: vi.fn() } });
        expect((await check()).status).toBe('ready');
    });
});
