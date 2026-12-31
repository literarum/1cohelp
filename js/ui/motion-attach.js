'use strict';

/**
 * Движение, которое подключается само: модулям ничего вызывать не нужно.
 *
 *  - списки и сетки: оставшиеся элементы переезжают на новые места, новые проявляются,
 *    удалённые растворяются — как бы модуль ни обновил список (перестановкой или заново);
 *  - переключатели и вкладки: подложка выбранного пункта переезжает к новому.
 *
 * Положение «до» запоминается в начале действия пользователя (нажатие, клавиша), пока раскладка
 * страницы ещё не тронута. Поэтому фоновые обновления не анимируются, а цена — одно чтение
 * размеров на нажатие. Раскрытие блоков и смена панелей — на CSS (motion.css).
 *
 * Выключить для элемента: data-motion-static на нём или на предке.
 */

import { listenKeys } from '../services/hotkeys.js';
import { duration, easing, enter, motionLevel } from './motion-engine.js';

const LISTS = '[data-section-id], .set-list, [role="list"], [data-motion-list], ul, ol, tbody';
const SKIP =
    '[data-motion-static], [contenteditable="true"], .vg-container, .search-dropdown, #searchResults, [role="tree"], [role="listbox"], [role="log"]';
const SWITCHES = '[role="tablist"], [role="radiogroup"], [data-motion-switch]';
const CHOSEN =
    ':is([aria-selected="true"], [aria-checked="true"], [aria-pressed="true"], [aria-current="true"])';
/** Больше на экране не помещается: дальше анимировать некому. */
const MAX_LISTS = 12;
const MAX_ITEMS = 60;
/** Сколько после нажатия изменения считаются ответом на него (запись в базу, подтверждение). */
const ACTION_MS = 1500;
const ACTION_KEYS = new Set(['Enter', ' ', 'Delete', 'Backspace', 'ArrowUp', 'ArrowDown']);

/** @typedef {{ el: HTMLElement, x: number, y: number, w: number, h: number }} Spot */

/** @type {{ at: number, lists: Map<HTMLElement, { view?: string, spots: Map<string, Spot> }> }} */
let before = { at: 0, lists: new Map() };
/** @type {MutationObserver | null} */
let observer = null;
/** @type {{ host: Element, from: DOMRect, chosen: Element } | null} */
let choice = null;

const keyOf = (el) =>
    el.id || el.dataset.key || el.dataset.id || el.textContent.trim().slice(0, 80) || '';
const visible = (r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;

function spotsOf(list) {
    const base = list.getBoundingClientRect();
    const spots = new Map();
    if (!visible(base)) return spots;
    for (const el of [...list.children].slice(0, MAX_ITEMS)) {
        if (!(el instanceof HTMLElement) || el.dataset.motionGhost !== undefined) continue;
        const r = el.getBoundingClientRect();
        if (!r.width) continue;
        const key = keyOf(el);
        if (key && !spots.has(key))
            spots.set(key, {
                el,
                x: r.left - base.left,
                y: r.top - base.top,
                w: r.width,
                h: r.height,
            });
    }
    return spots;
}

/** Запомнить, где что стоит. */
export function remember(root = document) {
    observer?.disconnect();
    before = { at: performance.now(), lists: new Map() };
    if (motionLevel() !== 'full') return;
    for (const list of root.querySelectorAll(LISTS)) {
        if (before.lists.size >= MAX_LISTS) break;
        if (list.childElementCount < 2 || list.closest(SKIP)) continue;
        const spots = spotsOf(list);
        if (spots.size) before.lists.set(list, { view: list.dataset.view, spots });
    }
    for (const list of before.lists.keys()) observer?.observe(list, { childList: true });
}

/** Удалённый элемент растворяется на своём месте, остальные уже занимают его. */
function fadeAway(list, spot) {
    if (list.tagName === 'TBODY') return;
    const ghost = /** @type {HTMLElement} */ (spot.el.cloneNode(true));
    ghost.removeAttribute('id');
    ghost.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
    delete ghost.dataset.key;
    delete ghost.dataset.id;
    ghost.dataset.motionGhost = '';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    const anchored = getComputedStyle(list).position !== 'static';
    if (!anchored) list.style.position = 'relative';
    Object.assign(ghost.style, {
        position: 'absolute',
        left: `${spot.x - list.clientLeft + list.scrollLeft}px`,
        top: `${spot.y - list.clientTop + list.scrollTop}px`,
        width: `${spot.w}px`,
        height: `${spot.h}px`,
        margin: '0',
        pointerEvents: 'none',
    });
    list.append(ghost);
    const done = () => {
        ghost.remove();
        if (!anchored && !list.querySelector(':scope > [data-motion-ghost]'))
            list.style.removeProperty('position');
    };
    ghost
        .animate(
            [
                { opacity: 1, transform: 'none' },
                { opacity: 0, transform: 'scale(0.96)' },
            ],
            { duration: duration('base'), easing: easing('in'), fill: 'forwards' },
        )
        .finished.then(done, done);
}

/** Проиграть разницу между «до» и «после». @returns {number} сколько элементов сдвинулось */
export function playChanges(list) {
    const was = before.lists.get(list);
    if (!was || !list.isConnected || performance.now() - before.at > ACTION_MS) return 0;
    // Смену вида «карточки ↔ список» и перетаскивание анимируют их модули.
    if (was.view !== list.dataset.view || list.querySelector('.dragging, .sortable-ghost'))
        return 0;
    const now = spotsOf(list);
    const kept = [...now].filter(([key]) => was.spots.has(key));
    before.lists.set(list, { view: list.dataset.view, spots: now });
    // Другое содержимое, а не изменение прежнего.
    if (!kept.length || kept.length < Math.min(now.size, was.spots.size) / 2) return 0;
    let moved = 0;
    for (const [key, spot] of kept) {
        const old = was.spots.get(key);
        const dx = old.x - spot.x;
        const dy = old.y - spot.y;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
        spot.el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], {
            duration: duration('slow'),
            easing: easing('emphasized'),
        });
        moved += 1;
    }
    for (const [key, spot] of now)
        if (!was.spots.has(key) && !spot.el.getAnimations().length) enter(spot.el, 'scale');
    const gone = [...was.spots].filter(([key]) => !now.has(key));
    if (gone.length <= 6) for (const [, spot] of gone) fadeAway(list, spot);
    return moved;
}

function rememberChoice(target) {
    choice = null;
    const host = target.closest?.(SWITCHES);
    if (!host || host.closest(SKIP) || motionLevel() !== 'full') return;
    const chosen = host.querySelector(CHOSEN);
    if (chosen) choice = { host, chosen, from: chosen.getBoundingClientRect() };
}

/** Подложка выбранного пункта переезжает от прежнего к новому. */
export function slideChoice() {
    if (!choice) return false;
    const { host, chosen: old, from } = choice;
    const next = host.querySelector(CHOSEN);
    if (!next || next === old || !host.isConnected) return false;
    choice = null;
    const to = next.getBoundingClientRect();
    const style = getComputedStyle(next);
    if (!to.width || !from.width || /^(transparent|rgba\(.*, 0\))$/.test(style.backgroundColor))
        return false;
    const base = host.getBoundingClientRect();
    const thumb = document.createElement('span');
    thumb.dataset.motionGhost = '';
    thumb.setAttribute('aria-hidden', 'true');
    Object.assign(thumb.style, {
        position: 'absolute',
        zIndex: '-1',
        left: `${to.left - base.left - host.clientLeft + host.scrollLeft}px`,
        top: `${to.top - base.top - host.clientTop + host.scrollTop}px`,
        width: `${to.width}px`,
        height: `${to.height}px`,
        borderRadius: style.borderRadius,
        background: style.backgroundColor,
        boxShadow: style.boxShadow,
        pointerEvents: 'none',
        transformOrigin: '0 0',
    });
    host.classList.add('motion-switching');
    host.append(thumb);
    const timing = { duration: duration('base'), easing: easing('out') };
    next.animate(
        [
            { background: 'transparent', boxShadow: 'none' },
            { background: 'transparent', boxShadow: 'none' },
        ],
        timing,
    );
    const done = () => {
        thumb.remove();
        if (!host.querySelector(':scope > [data-motion-ghost]'))
            host.classList.remove('motion-switching');
    };
    thumb
        .animate(
            [
                {
                    transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`,
                },
                { transform: 'none' },
            ],
            timing,
        )
        .finished.then(done, done);
    return true;
}

/** Подключить один раз при запуске приложения. */
export function attachMotion() {
    if (observer || typeof MutationObserver !== 'function' || !Element.prototype.animate) return;
    observer = new MutationObserver((records) => {
        for (const list of new Set(records.map((r) => r.target)))
            playChanges(/** @type {HTMLElement} */ (list));
        observer.takeRecords(); // собственные «призраки» — не изменения списка
    });
    const start = (e) => {
        if (e.type === 'keydown' && (!ACTION_KEYS.has(e.key) || isTyping(e.target))) return;
        remember();
        rememberChoice(e.target);
    };
    document.addEventListener('pointerdown', start, { capture: true, passive: true });
    listenKeys(start, { phase: 'capture' });
    const follow = () => choice && requestAnimationFrame(slideChoice);
    document.addEventListener('click', follow);
    listenKeys(follow, { type: 'keyup' });
}

const isTyping = (el) =>
    el instanceof HTMLElement &&
    (el.isContentEditable || (el.matches('input, textarea') && !el.matches('[type="checkbox"]')));
