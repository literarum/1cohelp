'use strict';

/**
 * Глобальный поиск в шапке: строка поиска и выдача — всегда одной ширины.
 *
 * Поле в шапке бывает узким (около 14rem): выдача по его ширине переносила заголовки на 4
 * строки, а выдача шире поля выпирала вправо за строку поиска. Теперь, пока выдача открыта,
 * строка поиска сама расширяется вправо — поверх кнопок шапки, не дальше края шапки — до
 * удобной для чтения ширины, а выдача стоит ровно под ней (left: 0; right: 0).
 *
 * Место в раскладке шапки при этом не меняется (ширина + отрицательный отступ справа), поэтому
 * кнопки шапки не прыгают. На узких экранах (выдача на всю ширину) и когда поле и так широкое
 * (поиск на отдельной строке шапки) ничего не меняется.
 */

/** Удобная ширина выдачи, rem. */
export const SEARCH_COMFORT_REM = 34;

/**
 * Ширина строки поиска с открытой выдачей.
 * @param {{ barLeft: number, barWidth: number, rowRight: number, comfort: number }} m
 *   barLeft/barWidth — поле в обычном виде, rowRight — правый край шапки (дальше нельзя),
 *   comfort — удобная ширина выдачи в px.
 */
export function expandedWidth({ barLeft, barWidth, rowRight, comfort }) {
    const room = Math.floor(rowRight - barLeft);
    return Math.max(Math.round(barWidth), Math.min(Math.round(comfort), room));
}

const STYLE_PROPS = ['flex', 'max-width', 'min-width', 'margin-right', 'width'];

/**
 * Подключить расширение строки поиска к выдаче.
 * @param {HTMLElement} wrap обёртка поля (.header-search-wrap: поле, кнопки, выдача)
 * @param {HTMLElement} results выдача (#searchResults)
 * @returns {() => void} отключение
 */
export function attachSearchExpand(wrap, results, { minViewport = 768 } = {}) {
    if (!wrap || !results || typeof MutationObserver === 'undefined') return () => {};
    const row = wrap.parentElement;
    let frame = 0;
    let expanded = false;

    const clear = () => {
        for (const p of STYLE_PROPS) wrap.style.removeProperty(p);
    };

    const collapse = () => {
        if (!expanded) return;
        expanded = false;
        wrap.classList.remove('is-search-expanded');
        clear();
    };

    const sync = () => {
        frame = 0;
        const open = !results.classList.contains('hidden') && window.innerWidth >= minViewport;
        if (!open || !row) {
            collapse();
            return;
        }
        // Обычный размер поля — без нашего расширения.
        clear();
        const bar = wrap.getBoundingClientRect();
        const rb = row.getBoundingClientRect();
        const pad = parseFloat(getComputedStyle(row).paddingRight) || 0;
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        const w = expandedWidth({
            barLeft: bar.left,
            barWidth: bar.width,
            rowRight: Math.min(rb.right - pad, window.innerWidth - 8),
            comfort: SEARCH_COMFORT_REM * rem,
        });
        if (w <= Math.round(bar.width) + 1) {
            collapse();
            return;
        }
        expanded = true;
        wrap.classList.add('is-search-expanded');
        wrap.style.setProperty('flex', `0 0 ${w}px`);
        wrap.style.setProperty('width', `${w}px`);
        wrap.style.setProperty('max-width', 'none');
        wrap.style.setProperty('min-width', '0');
        // Место в раскладке шапки — прежнее: соседние кнопки не сдвигаются.
        wrap.style.setProperty('margin-right', `${Math.round(bar.width) - w}px`);
    };

    const schedule = () => {
        if (!frame) frame = requestAnimationFrame(sync);
    };
    const mo = new MutationObserver(schedule);
    mo.observe(results, { attributes: true, attributeFilter: ['class'] });
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
        mo.disconnect();
        window.removeEventListener('resize', schedule);
        cancelAnimationFrame(frame);
        collapse();
    };
}
