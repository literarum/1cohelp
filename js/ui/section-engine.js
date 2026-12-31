'use strict';

/**
 * Единый движок переходов между разделами: какая панель видна, когда она появляется,
 * что и сколько раз анимируется. Разделы сами ничего не показывают, не прячут и не проявляют.
 *
 * Порядок перехода:
 *  1. Раздел, который строит список из базы (prepare), собирается, пока на экране прежний:
 *     «Загрузка…» и скачок высоты не видны. Ждём недолго (PREPARE_BUDGET), затем показываем как есть.
 *  2. Панели меняются за один кадр; прокрутка (onSwap) — в тот же момент.
 *  3. Появление одно на панель. Карточки, пришедшие вместе с ней, второй раз не проявляются;
 *     пришедшие позже в пустой раздел проявляются сразу, до первого кадра с ними.
 *  4. Новый переход отменяет прежний (isCurrent).
 */

import {
    animateFreshItems,
    animateSectionEntrance,
    cancelSectionEntrance,
    markItemsShown,
    SECTION_CARD_SELECTOR,
} from './motion.js';

/** Сколько прежний раздел остаётся на экране, пока собирается новый, мс. */
export const PREPARE_BUDGET = 140;

const PANEL_STYLES = ['opacity', 'visibility', 'pointer-events'];

function hidePanel(panel) {
    cancelSectionEntrance(panel);
    panel.classList.add('hidden');
    panel.classList.remove('is-hiding');
    for (const p of PANEL_STYLES) panel.style.removeProperty(p);
}

/** Видна ровно одна панель `.tab-content` — и после сбоев тоже. */
export function showOnlyPanel(panel) {
    if (!panel) return;
    for (const other of document.querySelectorAll('.tab-content'))
        if (other !== panel) hidePanel(other);
    panel.classList.remove('hidden', 'is-hiding');
    panel.style.opacity = '1';
    panel.style.visibility = 'visible';
    panel.style.pointerEvents = 'auto';
}

/** Карточки, которые появятся после показа панели. Наблюдатель срабатывает до отрисовки кадра. */
function watchLateItems(panel, wasEmpty, isEntering) {
    if (typeof MutationObserver !== 'function') return () => {};
    const settle = () => {
        if (isEntering() || !wasEmpty) markItemsShown(panel);
        else animateFreshItems(panel);
    };
    const observer = new MutationObserver(settle);
    observer.observe(panel, { childList: true, subtree: true });
    return () => {
        if (observer.takeRecords().length) settle();
        observer.disconnect();
    };
}

/**
 * Перейти в раздел.
 * @param {object} o
 * @param {HTMLElement} o.panel панель раздела
 * @param {(() => unknown) | null} [o.render] сборка содержимого
 * @param {boolean} [o.prepare] собрать до показа; false — раздел меряет себя и должен быть виден
 * @param {() => boolean} [o.isCurrent] переход ещё актуален
 * @param {() => void} [o.onSwap] выполняется в момент смены панелей
 * @returns {Promise<boolean>} true — раздел показан; false — переход отменён следующим
 */
export async function openSection({
    panel,
    render = null,
    prepare = false,
    isCurrent = () => true,
    onSwap,
}) {
    const build = () =>
        Promise.resolve()
            .then(render)
            .catch((error) => console.error('[section-engine] Раздел не построен:', error));

    let work = null;
    if (render && prepare) {
        work = build();
        let timer;
        await Promise.race([
            work,
            new Promise((resolve) => {
                timer = setTimeout(resolve, PREPARE_BUDGET);
            }),
        ]);
        clearTimeout(timer);
        if (!isCurrent()) return false;
    }

    showOnlyPanel(panel);
    onSwap?.();
    let entering = true;
    const wasEmpty = !panel.querySelector(SECTION_CARD_SELECTOR);
    const entrance = animateSectionEntrance(panel).finally(() => {
        entering = false;
    });
    markItemsShown(panel);
    if (render) {
        const stop = watchLateItems(panel, wasEmpty, () => entering);
        try {
            await (work || build());
        } finally {
            stop();
        }
    }
    await entrance;
    return isCurrent();
}
