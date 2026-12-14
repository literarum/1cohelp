'use strict';

/**
 * Показ таймера в верхней панели (настройка «Таймер в верхней панели», showHeaderTimer).
 *
 * Скрытие — классом на <html>: CSS убирает блок #appTimer и разделитель перед ним
 * (#appTimerDivider), так что соседние кнопки шапки смыкаются без «дыры» и лишней черты.
 * Скрытый таймер не работает: идущий отсчёт ставится на паузу (иначе окно «Вернитесь к клиенту»
 * всплывало бы от невидимого таймера), горячие клавиши и пункты меню таймера не действуют.
 */

export const HEADER_TIMER_OFF_CLASS = 'header-timer-off';

/** @type {Set<() => void>} */
const hiddenListeners = new Set();

/** Таймер в шапке показан (по умолчанию — да). */
export function isHeaderTimerShown(doc = typeof document !== 'undefined' ? document : null) {
    return !doc?.documentElement?.classList.contains(HEADER_TIMER_OFF_CLASS);
}

/** Значение настройки: показывать, если явно не выключено. */
export function headerTimerWanted(settings) {
    return settings?.showHeaderTimer !== false;
}

/**
 * Подписка на момент скрытия таймера (timer.js ставит отсчёт на паузу).
 * @param {() => void} fn
 * @returns {() => void} отписка
 */
export function onHeaderTimerHidden(fn) {
    hiddenListeners.add(fn);
    return () => hiddenListeners.delete(fn);
}

/**
 * Показывает или скрывает таймер в шапке.
 * @param {boolean} show
 */
export function applyHeaderTimerVisibility(
    show,
    doc = typeof document !== 'undefined' ? document : null,
) {
    const root = doc?.documentElement;
    if (!root) return;
    const wasShown = !root.classList.contains(HEADER_TIMER_OFF_CLASS);
    root.classList.toggle(HEADER_TIMER_OFF_CLASS, !show);
    const timer = doc.getElementById('appTimer');
    if (timer) {
        if (show) timer.removeAttribute('aria-hidden');
        else timer.setAttribute('aria-hidden', 'true');
    }
    if (wasShown && !show) {
        // Фокус не должен остаться на исчезнувшей кнопке таймера.
        if (timer && timer.contains(doc.activeElement)) doc.activeElement.blur?.();
        hiddenListeners.forEach((fn) => {
            try {
                fn();
            } catch (err) {
                console.warn('[header-timer] обработчик скрытия:', err);
            }
        });
    }
}
