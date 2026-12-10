'use strict';

/**
 * Лёгкий фасад фоновой диагностики. Модуль background-health-tests.js с зависимостями
 * (~280 КБ: диагностика, проверки поиска, интерфейса, Google Docs) раньше загружался
 * и разбирался при каждом запуске, на критическом пути. Теперь он подгружается после того,
 * как экран загрузки скрыт и браузер свободен; сами проверки, как и прежде, стартуют
 * через 1,5 с после инициализации.
 *
 * Ручной запуск (настройки, палитра команд, окно диагностики) работает сразу: заглушка
 * window.runManualFullDiagnostic догружает модуль и вызывает настоящую функцию.
 */

/** @type {Record<string, unknown>} */
let deps = {};
/** @type {Promise<void> | null} */
let loading = null;

/** Загрузить модуль, передать зависимости и инициализировать (один раз). */
export function loadBackgroundHealthTests() {
    if (!loading) {
        loading = import('./background-health-tests.js')
            .then((m) => {
                m.setBackgroundHealthTestsDependencies(deps);
                m.initBackgroundHealthTestsSystem();
            })
            .catch((err) => {
                loading = null;
                console.error('[health-lazy] Не удалось загрузить фоновую диагностику:', err);
                throw err;
            });
    }
    return loading;
}

/** @param {Record<string, unknown>} next */
export function setBackgroundHealthTestsDependencies(next) {
    deps = { ...next };
}

function afterBootIdle(run) {
    const whenHidden = /** @type {any} */ (deps.loadingOverlayManager)?.whenHidden;
    const hidden =
        typeof whenHidden === 'function'
            ? Promise.resolve(whenHidden.call(deps.loadingOverlayManager)).catch(() => {})
            : Promise.resolve();
    hidden.then(() => {
        if (typeof window.requestIdleCallback === 'function') {
            window.requestIdleCallback(() => run(), { timeout: 3000 });
        } else {
            setTimeout(run, 300);
        }
    });
}

const stub = (options) =>
    loadBackgroundHealthTests().then(() => {
        const real = window.runManualFullDiagnostic;
        if (typeof real !== 'function' || real === stub) {
            throw new Error('Диагностика недоступна');
        }
        return real(options);
    });

/** Вызывается при инициализации приложения: планирует загрузку после старта. */
export function initBackgroundHealthTestsSystem() {
    if (typeof window === 'undefined') return;
    if (typeof window.runManualFullDiagnostic !== 'function') {
        window.runManualFullDiagnostic = stub;
    }
    afterBootIdle(() => {
        loadBackgroundHealthTests().catch(() => {});
    });
}
