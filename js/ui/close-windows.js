'use strict';

/**
 * Закрытие окон с клавиатуры и кнопкой «Закрыть все окна».
 *
 *  - Esc — все окна разом, свёрнутые тоже. Сначала закрываются окна, где терять нечего, потом по
 *    одному спрашивают окна с несохранёнными изменениями. «Остаться» останавливает закрытие.
 *  - Backspace вне поля ввода — одно окно, которое видно сверху.
 *
 * Меню, поля и вопросы получают нажатие раньше окон — см. js/services/hotkeys.js.
 */

import {
    compareStack,
    isQuestionOpen,
    isShown,
    openWindowLayers,
    setWindowKeys,
} from '../services/hotkeys.js';
import { getManagedWindows, setCloseAllHandler } from './modal-windows.js';
import { shouldConfirmBeforeClose } from './unsaved-changes-registry.js';

/** Сколько ждать после ответа на вопрос, пока окно закроется (сохранение, анимация). */
const SETTLE_MS = 900;
const POLL_MS = 50;
/** Закрытое окно возвращает фокус не сразу: вопрос после него, иначе печатали бы под вопросом. */
const REFOCUS_MS = 40;

let deps = {
    /** @type {() => HTMLElement[]} */
    getVisibleModals: () => [],
    /** @type {(el: HTMLElement) => void} окно без своего слоя */
    closeWindow: (el) => el.classList.add('hidden'),
    /** @type {() => boolean} Backspace, когда окон нет */
    backOnPage: () => false,
    afterClose: () => {},
};

/** Окно уже исчезает (идёт анимация) — для клавиш его больше нет. */
const isLeaving = (el) => !!el._animatedModalCloseOnTransitionEnd;

/**
 * Все открытые окна, верхние первыми.
 * @returns {{el: HTMLElement|null, close: () => void, asks: boolean, docked?: boolean, pinned?: boolean}[]}
 */
function openWindows() {
    const managed = new Map(getManagedWindows().map((w) => [w.el, w]));
    const byEl = new Map();
    const out = [];
    for (const { el, layer } of openWindowLayers()) {
        if (el && isLeaving(el)) continue;
        if (el && byEl.has(el)) {
            byEl.get(el).layers.push(layer);
            continue;
        }
        const item = { el, layers: [layer] };
        if (el) byEl.set(el, item);
        out.push(item);
    }
    for (const el of deps.getVisibleModals()) {
        if (byEl.has(el) || managed.get(el)?.close || isLeaving(el)) continue;
        // Часть уже учтённого окна или обёртка вокруг него — не отдельное окно.
        if (out.some((x) => x.el && (x.el.contains(el) || el.contains(x.el)))) continue;
        const item = { el, layers: [] };
        byEl.set(el, item);
        out.push(item);
    }
    const list = out.map(({ el, layers }) => ({
        el,
        pinned: !!managed.get(el)?.pinned,
        asks: layers.some((l) => l.asks?.()) || shouldConfirmBeforeClose(el),
        close: () => {
            for (const l of layers) if (l.run() !== false) return;
            if (el) deps.closeWindow(el);
        },
    }));
    for (const [el, w] of managed) {
        if (w.close) list.push({ ...w, el, asks: shouldConfirmBeforeClose(el) });
    }
    return list.sort((a, b) => (a.el && b.el ? compareStack(b.el, a.el) : 0));
}

function closeOne(item) {
    try {
        item.close();
    } catch (e) {
        console.error('[close-windows] окно не закрылось:', e);
    }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Дождаться ответа на вопрос. @returns {Promise<boolean>} окно закрылось */
async function settled(el, isCurrent) {
    let left = SETTLE_MS;
    while (left > 0 && isCurrent()) {
        if (!el || !isShown(el) || isLeaving(el)) return true;
        await wait(POLL_MS);
        if (isQuestionOpen()) left = SETTLE_MS;
        else left -= POLL_MS;
    }
    return false;
}

/** Закрыть, что закрывается без вопроса. @returns {number} сколько окон закрыто */
function closeQuiet(seen) {
    let n = 0;
    for (;;) {
        // Закрытие одного окна может показать другое, поэтому список каждый раз свежий.
        const list = openWindows().filter((w) => !seen.has(w.el || w.close));
        const next = list.find(
            (w) =>
                !w.asks &&
                !(w.el && list.some((x) => x.asks && x.el && x !== w && w.el.contains(x.el))),
        );
        if (!next || n > 200) return n;
        seen.add(next.el || next.close);
        closeOne(next);
        n++;
    }
}

let run = 0;
let closingAll = 0;

/** Идёт ли закрытие всех окон: в этот момент новые окна открывать нельзя. */
export const isClosingAll = () => closingAll > 0;

/** Закрыть все окна. @returns {boolean} было что закрывать */
export function closeAll() {
    const id = ++run;
    const isCurrent = () => id === run;
    const seen = new Set();
    closingAll++;
    const quiet = closeQuiet(seen);
    const rest = () => openWindows().filter((w) => w.asks && !seen.has(w.el));
    const any = quiet > 0 || rest().length > 0;
    if (any) deps.afterClose();
    void (async () => {
        if (quiet) await wait(REFOCUS_MS);
        for (let next = rest()[0]; next && isCurrent(); next = rest()[0]) {
            seen.add(next.el);
            closeOne(next);
            if (!(await settled(next.el, isCurrent)) || !isCurrent()) return;
            if (closeQuiet(seen)) await wait(REFOCUS_MS);
            deps.afterClose();
        }
    })()
        // Исчезновение окон замечают чуть позже самого закрытия.
        .finally(() => wait(REFOCUS_MS).then(() => closingAll--));
    return any;
}

/** Шаг назад: закрыть верхнее окно. @returns {boolean} нажатие использовано */
export function stepBack() {
    run++;
    const top = openWindows().find(
        (w) =>
            !w.docked &&
            // Закреплённая сбоку панель — не «сверху», если работают не в ней.
            (!w.pinned || w.el?.contains(document.activeElement)),
    );
    if (!top) return deps.backOnPage();
    closeOne(top);
    deps.afterClose();
    return true;
}

/** Открыто ли хоть одно окно на экране. */
export function hasOpenWindow() {
    return openWindows().some((w) => !w.docked && !w.pinned);
}

export function setupCloseWindows(dependencies) {
    deps = { ...deps, ...dependencies };
    setWindowKeys({ closeAll, stepBack });
    setCloseAllHandler(closeAll);
}
