'use strict';

/**
 * Фоновый «прогрев» лениво загружаемых модулей после старта.
 *
 * Тяжёлые разделы (XML-анализатор, тренажёр, дашборд аналитики) не загружаются на критическом
 * пути запуска. Чтобы первое открытие раздела было мгновенным, а сами файлы попали в кэш
 * Service Worker (работа офлайн), они подгружаются по одному, когда экран загрузки уже скрыт
 * и браузер простаивает (requestIdleCallback).
 *
 * @param {{ whenHidden?: () => Promise<unknown> } | null | undefined} overlayManager
 * @param {Array<() => Promise<unknown>>} loaders
 * @param {{ timeout?: number }} [options]
 * @returns {Promise<void>}
 */
export async function warmupAfterBoot(overlayManager, loaders, { timeout = 8000 } = {}) {
    if (typeof window === 'undefined') return;
    try {
        if (typeof overlayManager?.whenHidden === 'function') await overlayManager.whenHidden();
    } catch {
        /* оверлей недоступен — прогреваем по простою */
    }
    const idle = () =>
        new Promise((resolve) => {
            if (typeof window.requestIdleCallback === 'function') {
                window.requestIdleCallback(() => resolve(), { timeout });
            } else {
                setTimeout(resolve, 500);
            }
        });
    for (const load of loaders) {
        await idle();
        try {
            await load();
        } catch (err) {
            // Не критично: модуль загрузится при первом открытии раздела.
            console.warn('[idle-warmup] модуль не прогрет:', err);
        }
    }
}
