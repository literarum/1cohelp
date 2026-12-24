'use strict';

/**
 * Единый движок клавиатуры приложения.
 *
 * Раньше каждый модуль сам слушал document, и порядок решала очередь регистрации: одно нажатие Esc
 * закрывало окно под вопросом или сразу два окна. Здесь слушатель один, а очередь — по правилам:
 *
 *  1. bindHotkey(id, run)     — сочетание из hotkeys-registry.js;
 *  2. pushEscape(run, opts)   — «слой» Esc и Backspace. Открытое меню, вопрос или поле получают
 *                               нажатие первыми и по одному. Дальше окна: Esc закрывает все,
 *                               Backspace вне поля ввода — верхнее (js/ui/close-windows.js);
 *  3. listenKeys(run, opts)   — остальное: стрелки в списке, Tab внутри окна и т. п.;
 *  4. onKeyActivity(run)      — «человек работает с клавиатурой» (наблюдение, без вмешательства);
 *  5. blockKeys()             — ничего из 1–3 не срабатывает (экран блокировки).
 *
 * Все функции возвращают отписку. Обработчики внутри конкретного поля или списка
 * (element.addEventListener) остаются у своих модулей. Сторож: hotkeys-guard.test.js.
 */

import { HOTKEYS } from './hotkeys-registry.js';

/** @type {Map<string, {run: Function, when?: Function}>} */
const bound = new Map();
/** @type {Record<string, Function[]>} */
const listeners = {
    'keydown:capture': [],
    'keydown:bubble': [],
    'keyup:capture': [],
    'keyup:bubble': [],
};
const activity = new Set();
const blockers = new Set();
/** @type {{run: Function, element: any, isOpen?: Function, asks?: Function, level: number, seq: number}[]} */
const layers = [];
let seq = 0;

// ---------------------------------------------------------------- установка

function install() {
    if (typeof document === 'undefined' || install.done) return;
    install.done = true;
    for (const type of ['keydown', 'keyup']) {
        window.addEventListener(type, (e) => dispatch(e, type, 'capture'), true);
        document.addEventListener(type, (e) => dispatch(e, type, 'bubble'));
    }
}
install.done = false;

function call(fn, e) {
    try {
        return fn(e);
    } catch (err) {
        console.error('[hotkeys] ошибка обработчика клавиши:', err);
        return undefined;
    }
}

function consume(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
}

function dispatch(e, type, phase) {
    if (type === 'keydown' && phase === 'capture') [...activity].forEach((fn) => call(fn, e));
    if (blockers.size) return;
    if (type === 'keydown' && phase === 'bubble' && runHotkeys(e, phase)) return;
    if (type === 'keydown' && phase === 'capture' && isCloseKey(e) && runInner(e)) return;

    // Перехватчики: кто открылся последним, тот первый. Обычные — в порядке подключения.
    const list = [...listeners[`${type}:${phase}`]];
    if (phase === 'capture') list.reverse();
    for (const fn of list) {
        call(fn, e);
        if (e.cancelBubble) return;
    }

    if (type !== 'keydown') return;
    if (phase === 'capture') runHotkeys(e, phase);
    else if (isCloseKey(e) && !e.defaultPrevented) runWindows(e);
}

const add = (list, item) => {
    install();
    list.push(item);
    return () => {
        const i = list.indexOf(item);
        if (i >= 0) list.splice(i, 1);
    };
};

// ---------------------------------------------------------------- сочетания

const NON_TEXT_INPUTS = new Set([
    'checkbox',
    'radio',
    'range',
    'button',
    'submit',
    'reset',
    'file',
    'color',
    'image',
]);

/** Фокус в поле, где набирают текст (флажок или ползунок набору не мешают). */
export function isTypingField(
    el = typeof document !== 'undefined' ? document.activeElement : null,
) {
    if (!el) return false;
    if (el.tagName === 'INPUT') return !NON_TEXT_INPUTS.has(el.type);
    return el.tagName === 'TEXTAREA' || el.isContentEditable === true;
}

/** @type {Map<string, string[]> | null} сочетание → id */
let index = null;

function buildIndex() {
    index = new Map();
    for (const [id, h] of Object.entries(HOTKEYS)) {
        if (h.local) continue;
        for (const combo of h.keys) index.set(combo, [...(index.get(combo) || []), id]);
        if (h.letter) {
            const combo = h.keys[0].replace(/Key\w$/, `key:${h.letter}`);
            index.set(combo, [...(index.get(combo) || []), id]);
        }
    }
    return index;
}

const modifiers = (e) =>
    `${e.ctrlKey || e.metaKey ? 'Mod+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}`;

/** Какие сочетания реестра означает это нажатие. */
export function matchHotkeys(e) {
    const map = index || buildIndex();
    const mod = modifiers(e);
    const key = String(e.key || '').toLowerCase();
    // Экранные клавиатуры не сообщают code — берём букву.
    const code = e.code || (/^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : e.key);
    return [...new Set([...(map.get(mod + code) || []), ...(map.get(`${mod}key:${key}`) || [])])];
}

function runHotkeys(e, phase) {
    if (e.isComposing) return false;
    for (const id of matchHotkeys(e)) {
        const h = HOTKEYS[id];
        const b = bound.get(id);
        if (!b || (h.phase || 'bubble') !== phase) continue;
        if (!h.fields && isTypingField()) continue;
        if (b.when && !call(b.when, e)) continue;
        consume(e);
        // Удержанная клавиша не переключает тему десять раз подряд.
        if (e.repeat && !h.repeat) return true;
        call(b.run, e);
        return true;
    }
    return false;
}

/**
 * Назначить действие сочетанию из реестра.
 * @param {string} id запись HOTKEYS
 * @param {(e: KeyboardEvent) => void} run
 * @param {{when?: (e: KeyboardEvent) => any}} [opts] when — сейчас сочетание к месту; иначе
 *   нажатие уходит дальше нетронутым
 */
export function bindHotkey(id, run, opts = {}) {
    if (!HOTKEYS[id] || HOTKEYS[id].local) throw new Error(`Нет сочетания «${id}» в реестре`);
    install();
    const entry = { run, when: opts.when };
    bound.set(id, entry);
    return () => {
        if (bound.get(id) === entry) bound.delete(id);
    };
}

// ---------------------------------------------------------------- Esc и Backspace

const LEVELS = { window: 1, field: 2, question: 3, popup: 4 };

const elementOf = (l) => (typeof l.element === 'function' ? l.element() : l.element) || null;

export function isShown(el) {
    if (!el.isConnected || el.classList.contains('hidden') || el.dataset?.mwDocked === '1')
        return false;
    return getComputedStyle(el).display !== 'none';
}

/** Слои наложения от страницы к элементу. */
function stackOf(el) {
    const out = [];
    for (let n = el; n && n !== document.body; n = n.parentElement) {
        const cs = getComputedStyle(n);
        const z = parseInt(cs.zIndex, 10);
        if (Number.isFinite(z) && cs.position !== 'static') out.unshift({ n, z });
    }
    return out;
}

/** > 0 — a видно поверх b (z-index с учётом вложенности, затем порядок в документе). */
export function compareStack(a, b) {
    if (a === b) return 0;
    if (b.contains(a)) return 1;
    if (a.contains(b)) return -1;
    // Открытый <dialog> браузер рисует поверх всей страницы, z-index на него не действует.
    const da = !!a.closest('dialog[open]');
    if (da !== !!b.closest('dialog[open]')) return da ? 1 : -1;
    const x = stackOf(a);
    const y = stackOf(b);
    let i = 0;
    while (x[i] && y[i] && x[i].n === y[i].n) i++;
    const dz = (x[i]?.z ?? 0) - (y[i]?.z ?? 0);
    if (dz) return dz;
    return a.compareDocumentPosition(b) & 4 /* b следует за a */ ? -1 : 1;
}

/** Esc или Backspace, который не стирает текст. */
function isCloseKey(e) {
    if (e.isComposing) return false;
    if (e.key === 'Escape') return true;
    return (
        e.key === 'Backspace' &&
        !(e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) &&
        !isTypingField() &&
        !(e.target instanceof HTMLElement && isTypingField(e.target))
    );
}

/** Открытые слои, верхние первыми. */
function openLayers(test, e) {
    return layers
        .filter(test)
        .map((l) => ({ l, el: elementOf(l) }))
        .filter(({ l, el }) => (!el || isShown(el)) && (!l.isOpen || call(l.isOpen, e)))
        .sort(
            (a, b) =>
                b.l.level - a.l.level ||
                (a.el && b.el ? compareStack(b.el, a.el) : 0) ||
                b.l.seq - a.l.seq,
        );
}

/** Меню, вопрос или поле: нажатие достаётся одному. */
function runInner(e) {
    for (const { l } of openLayers((x) => x.level > LEVELS.window, e)) {
        // Backspace — для окон, меню и вопросов; поле поиска им не очищают.
        if (e.key === 'Backspace' && l.level === LEVELS.field) continue;
        // Удержанный Esc не должен тут же ответить на вопрос, который сам и вызвал.
        const passed = !e.repeat && call(l.run, e) === false;
        if (passed) continue;
        consume(e);
        return true;
    }
    return false;
}

function runWindows(e) {
    if (e.repeat) return;
    if (call(e.key === 'Escape' ? windowKeys.closeAll : windowKeys.stepBack, e)) consume(e);
}

/** Окна со своим слоем, верхние первыми. */
export function openWindowLayers() {
    return openLayers((l) => l.level === LEVELS.window).map(({ l, el }) => ({
        el,
        layer: { run: () => call(l.run), asks: l.asks },
    }));
}

/** Ждёт ли ответа вопрос («Выйти без сохранения?» и подобные). */
export function isQuestionOpen() {
    return openLayers((l) => l.level === LEVELS.question).length > 0;
}

const layerWindowKeys = {
    closeAll: () => {
        const open = openWindowLayers();
        open.forEach(({ layer }) => layer.run());
        return open.length > 0;
    },
    stepBack: () => openWindowLayers().some(({ layer }) => layer.run() !== false),
};
let windowKeys = layerWindowKeys;

/**
 * Как закрывать окна: Esc — все, Backspace — верхнее. Обработчик возвращает true, если нажатие
 * использовано. null — только окна со своим слоем.
 */
export function setWindowKeys(keys) {
    windowKeys = keys || layerWindowKeys;
}

/**
 * Слой: пока элемент виден (и isOpen не против), Esc и Backspace могут его закрыть.
 * @param {(e?: KeyboardEvent) => any} run false — «не моё», нажатие получит следующий
 * @param {{element?: HTMLElement | (() => HTMLElement | null) | null, isOpen?: (e?: KeyboardEvent) => any,
 *   level?: 'window'|'field'|'question'|'popup', asks?: () => any}} [opts]
 *   level 'question' — вопрос, который ждёт ответа: Esc отвечает «нет» и окна не трогает;
 *   asks — перед закрытием окно спросит (есть несохранённое)
 */
export function pushEscape(run, opts = {}) {
    return add(layers, {
        run,
        element: opts.element || null,
        isOpen: opts.isOpen,
        asks: opts.asks,
        level: LEVELS[opts.level || 'window'],
        seq: ++seq,
    });
}

// ---------------------------------------------------------------- остальное

/**
 * Прочие клавиши на уровне всей страницы. Остановить остальных — e.stopPropagation().
 * Esc здесь не обрабатывают: для него pushEscape.
 * @param {(e: KeyboardEvent) => void} run
 * @param {{phase?: 'capture'|'bubble', type?: 'keydown'|'keyup'}} [opts]
 */
export function listenKeys(run, opts = {}) {
    const list = listeners[`${opts.type || 'keydown'}:${opts.phase || 'bubble'}`];
    const i = list.indexOf(run);
    if (i >= 0) list.splice(i, 1);
    return add(list, run);
}

/** Любое нажатие клавиши (для отметок «человек активен»). @param {{once?: boolean}} [opts] */
export function onKeyActivity(run, opts = {}) {
    install();
    const off = () => activity.delete(entry);
    const entry = opts.once
        ? (e) => {
              off();
              run(e);
          }
        : (e) => run(e);
    activity.add(entry);
    return off;
}

/** Пока не отпущено, приложение на клавиши не отвечает (поле самого экрана блокировки работает). */
export function blockKeys() {
    const token = {};
    blockers.add(token);
    return () => blockers.delete(token);
}
