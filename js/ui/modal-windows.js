'use strict';

/**
 * Окна вместо модалок: любое модальное окно приложения можно перетащить, изменить его размер,
 * свернуть в док и держать на экране до трёх окон сразу — как окна в iPadOS/macOS.
 *
 * Работает поверх существующих модалок (div[role=dialog].fixed.inset-0), ничего в них не меняя:
 *  • Центрированное окно (как раньше) — с затемнением, модальное.
 *  • «Открепить» (или потянуть за заголовок/ручку, или изменить размер) — окно становится плавающим:
 *    затемнение плавно исчезает, страница под окном снова доступна, окон может быть несколько.
 *    Пока на экране есть плавающие окна, новые окна тоже открываются плавающими и встают рядом.
 *  • «Свернуть» — окно улетает в док внизу экрана (чип с иконкой окна и заголовком).
 *    Состояние формы при этом сохраняется: окно просто скрыто, а не закрыто.
 *  • «Копия рядом» — для окон с информацией: замороженная копия содержимого в отдельном окне,
 *    чтобы, например, держать две закладки или два алгоритма рядом.
 *  • Больше трёх плавающих окон не бывает: самое давнее неактивное уходит в док.
 *
 * Не трогаем окна подтверждения (они должны оставаться модальными), палитру команд,
 * просмотрщик изображений и студию оформления (у неё свой режим дока). На сенсорных телефонах
 * окна остаются «шторками» снизу — перетаскивание там только мешало бы.
 */

import { motionMs, MOTION_EASE } from '../utils/motion-pref.js';

export const MAX_FLOATING_WINDOWS = 3;
const MIN_W = 320;
const MIN_H = 200;
const EDGE = 8;
const TOP_GAP = 40; // место для панели управления над окном
const Z_BASE = 56; // выше шапки/панелей (z-50), ниже подтверждений (z-100+)
const STORAGE_KEY = 'copilot.modalWindows.v1';
const EASE = MOTION_EASE.out;
const EASE_IN = MOTION_EASE.in;

/** Окна, которые остаются строго модальными или имеют собственный режим. */
export const NON_WINDOW_IDS = Object.freeze([
    'commandPaletteModal',
    'appConfirmModal',
    'unsavedConfirmModal',
    'backupReminderDeferModal',
    'confirmClearDataModal',
    'timerReturnToClientModal',
    'clientAnalyticsClearAllModal',
    'appCustomizationModal',
    'noInnModal',
    'screenshotLightbox',
]);

/** Окна «для чтения»: для них есть кнопка «Копия рядом». */
const INFO_IDS = new Set([
    'algorithmModal',
    'bookmarkDetailModal',
    'reglamentDetailModal',
    'clientAnalyticsDetailModal',
    'hotkeysModal',
    'healthReportModal',
]);

// «Шторки» вместо окон — только на сенсорных телефонах. С мышью/тачпадом окна перетаскиваются
// при любой ширине (в т.ч. когда браузер занимает половину экрана) — включать ничего не нужно.
const MOBILE_MQ = '(pointer: coarse) and (max-width: 767px), (pointer: coarse) and (max-height: 500px)';

const state = new Map(); // overlay → { floating, rect, panel, frame, bar, chip, lastActive, … }
let stack = []; // плавающие окна, от нижнего к верхнему
let dock = null;
let started = false;
let activeCounter = 0;
let cloneCounter = 0;
let memory = loadMemory();

// ---------------------------------------------------------------------------
// Утилиты
// ---------------------------------------------------------------------------

function isMobileNow() {
    try {
        return !!window.matchMedia && window.matchMedia(MOBILE_MQ).matches;
    } catch {
        return false;
    }
}

function vw() {
    return document.documentElement.clientWidth || window.innerWidth || 1280;
}
function vh() {
    return document.documentElement.clientHeight || window.innerHeight || 800;
}

function loadMemory() {
    try {
        const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
        return raw && typeof raw === 'object' ? raw : {};
    } catch {
        return {};
    }
}

function saveMemory() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(memory));
    } catch {
        /* приватный режим — без запоминания */
    }
}

function rememberRect(overlay, rect) {
    if (!overlay.id || overlay.hasAttribute('data-mw-clone')) return;
    memory[overlay.id] = {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        w: Math.round(rect.w),
        h: Math.round(rect.h),
    };
    saveMemory();
}

function forgetRect(overlay) {
    if (overlay.id && memory[overlay.id]) {
        delete memory[overlay.id];
        saveMemory();
    }
}

export function isDialogOverlay(el) {
    return (
        el instanceof HTMLElement &&
        el.getAttribute('role') === 'dialog' &&
        el.classList.contains('fixed') &&
        el.classList.contains('inset-0')
    );
}

function isVisible(overlay) {
    return !!overlay && overlay.isConnected && !overlay.classList.contains('hidden');
}

/** Окно поддерживает оконный режим (без учёта размера экрана). */
export function isWindowableOverlay(overlay) {
    if (!isDialogOverlay(overlay)) return false;
    if (NON_WINDOW_IDS.includes(overlay.id)) return false;
    if (overlay.hasAttribute('data-mw-off')) return false;
    if (overlay.classList.contains('critical-confirm')) return false;
    if (overlay.classList.contains('command-palette-overlay')) return false;
    return true;
}

function canWindow(overlay) {
    return isWindowableOverlay(overlay) && !isMobileNow() && !!findPanel(overlay);
}

function alphaOf(color) {
    if (!color || color === 'transparent') return 0;
    const m = /rgba?\(([^)]+)\)/.exec(color);
    if (!m) return 1;
    const parts = m[1].split(/[,/\s]+/).filter(Boolean);
    if (parts.length < 4) return 1;
    const a = parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
    return Number.isFinite(a) ? a : 1;
}

function isOwnNode(el) {
    return (
        el.tagName === 'MW-FRAME' ||
        el.classList?.contains('modal-sheet-handle') ||
        el.classList?.contains('mw-backdrop-fade')
    );
}

/**
 * Карточка окна внутри затемнения: первая непрозрачная коробка по цепочке обёрток
 * (обёртки центрирования прозрачные). Результат кэшируется на элементе.
 */
export function findPanel(overlay) {
    if (!overlay) return null;
    if (overlay._mwPanel && overlay.contains(overlay._mwPanel)) return overlay._mwPanel;
    let el = overlay;
    for (let depth = 0; depth < 4; depth += 1) {
        const kids = Array.from(el.children).filter(
            (c) =>
                !isOwnNode(c) &&
                !['SCRIPT', 'TEMPLATE', 'STYLE'].includes(c.tagName) &&
                !c.classList.contains('hidden'),
        );
        if (!kids.length) return null;
        const flowKids = kids.filter((c) => {
            const pos = getComputedStyle(c).position;
            return pos !== 'absolute' && pos !== 'fixed';
        });
        const pool = flowKids.length ? flowKids : kids;
        const opaque = pool.find((c) => {
            const cs = getComputedStyle(c);
            return (
                alphaOf(cs.backgroundColor) > 0.35 ||
                c.classList.contains('modal-inner-container') ||
                /\bbg-(white|gray-[89]00)\b/.test(c.className)
            );
        });
        if (opaque) {
            overlay._mwPanel = opaque;
            return opaque;
        }
        if (pool.length !== 1) return null;
        el = pool[0];
    }
    return null;
}

function titleOf(overlay) {
    const labelled = overlay.getAttribute('aria-labelledby');
    const byId = labelled && document.getElementById(labelled.split(/\s+/)[0]);
    const fromHeading = overlay.querySelector('h1, h2, h3');
    const text =
        (byId?.textContent || '').trim() ||
        (fromHeading?.textContent || '').trim() ||
        overlay.getAttribute('aria-label') ||
        'Окно';
    return text.replace(/\s+/g, ' ').slice(0, 80);
}

function iconOf(overlay) {
    const i = overlay.querySelector('h1 i.fas, h2 i.fas, h3 i.fas, h2 i.fa-solid, h3 i.fa-solid');
    const cls = i ? Array.from(i.classList).find((c) => c.startsWith('fa-') && c !== 'fa-solid') : null;
    return cls || 'fa-window-maximize';
}


function st(overlay) {
    let s = state.get(overlay);
    if (!s) {
        s = { floating: false, rect: null, panel: null, frame: null, chain: [], scroll: null };
        state.set(overlay, s);
    }
    return s;
}

export function isFloating(overlay) {
    return !!state.get(overlay)?.floating;
}

export function isDocked(overlay) {
    return overlay?.dataset?.mwDocked === '1';
}

function visibleFloating() {
    return stack.filter((o) => isVisible(o) && isFloating(o));
}

function clampRect(r) {
    const W = vw();
    const H = vh();
    const w = Math.max(MIN_W, Math.min(r.w, W - EDGE * 2));
    const h = Math.max(MIN_H, Math.min(r.h, H - TOP_GAP - EDGE));
    const x = Math.min(Math.max(r.x, EDGE - w + 120), W - 120);
    const y = Math.min(Math.max(r.y, TOP_GAP), H - 56);
    return { x, y, w, h };
}

function rectOfPanel(panel) {
    const r = panel.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
}

// ---------------------------------------------------------------------------
// Плавающий режим
// ---------------------------------------------------------------------------

/** Главная прокручиваемая область окна и цепочка обёрток до неё (их растягиваем по высоте). */
function prepareFlexChain(overlay, panel) {
    const s = st(overlay);
    let best = null;
    let bestArea = 0;
    const panelArea = panel.clientWidth * panel.clientHeight || 1;
    panel.querySelectorAll('*').forEach((el) => {
        if (['TEXTAREA', 'SELECT', 'INPUT', 'PRE', 'TABLE', 'CODE'].includes(el.tagName)) return;
        if (el.closest('mw-frame')) return;
        const oy = getComputedStyle(el).overflowY;
        if (oy !== 'auto' && oy !== 'scroll') return;
        const area = el.clientWidth * el.clientHeight;
        if (area > bestArea && area > panelArea * 0.18) {
            best = el;
            bestArea = area;
        }
    });
    s.chain = [];
    s.scroll = best;
    if (best) {
        for (let el = best.parentElement; el && el !== panel; el = el.parentElement) {
            el.classList.add('mw-chain');
            s.chain.push(el);
        }
        best.classList.add('mw-scroll');
    } else {
        panel.classList.add('mw-selfscroll');
    }
}

function releaseFlexChain(overlay) {
    const s = st(overlay);
    s.chain.forEach((el) => el.classList.remove('mw-chain'));
    s.scroll?.classList.remove('mw-scroll');
    s.panel?.classList.remove('mw-selfscroll');
    s.chain = [];
    s.scroll = null;
}

function applyRect(overlay, rect) {
    const s = st(overlay);
    s.rect = rect;
    const p = s.panel;
    if (!p) return;
    p.style.setProperty('--mw-x', `${Math.round(rect.x)}px`);
    p.style.setProperty('--mw-y', `${Math.round(rect.y)}px`);
    p.style.setProperty('--mw-w', `${Math.round(rect.w)}px`);
    p.style.setProperty('--mw-h', `${Math.round(rect.h)}px`);
    syncFrame(overlay, rect);
}

function enterFloating(overlay, rect, { animateBackdrop = true } = {}) {
    const s = st(overlay);
    const panel = findPanel(overlay);
    if (!panel) return false;
    s.panel = panel;
    if (s.floating) {
        applyRect(overlay, clampRect(rect));
        return true;
    }
    const prevBg = getComputedStyle(overlay).backgroundColor;
    prepareFlexChain(overlay, panel);
    panel.classList.add('mw-panel');
    overlay.classList.add('mw-floating');
    s.floating = true;
    s.ariaModal = overlay.getAttribute('aria-modal');
    // Плавающее окно — немодальный диалог: страница под ним доступна.
    overlay.setAttribute('aria-modal', 'false');
    applyRect(overlay, clampRect(rect));
    if (!stack.includes(overlay)) {
        stack.push(overlay);
        restack();
    }
    if (animateBackdrop && alphaOf(prevBg) > 0 && motionMs(1)) {
        // Затемнение растворяется отдельным слоем (фон самого окна прозрачен через !important).
        const fade = document.createElement('div');
        fade.className = 'mw-backdrop-fade';
        fade.style.backgroundColor = prevBg;
        overlay.prepend(fade);
        const a = fade.animate?.([{ opacity: 1 }, { opacity: 0 }], { duration: motionMs(220), easing: EASE });
        if (a) a.onfinish = () => fade.remove();
        else fade.remove();
        setTimeout(() => fade.remove(), 400);
    }
    enforceLimit(overlay);
    bringToFront(overlay);
    syncDockUi();
    syncFreeScroll();
    syncBarState(overlay);
    return true;
}

function exitFloating(overlay) {
    const s = st(overlay);
    if (!s.floating) return;
    s.floating = false;
    overlay.classList.remove('mw-floating', 'mw-front');
    overlay.style.zIndex = '';
    if (s.ariaModal != null) overlay.setAttribute('aria-modal', s.ariaModal);
    const p = s.panel;
    if (p) {
        p.classList.remove('mw-panel');
        ['--mw-x', '--mw-y', '--mw-w', '--mw-h'].forEach((k) => p.style.removeProperty(k));
    }
    releaseFlexChain(overlay);
    stack = stack.filter((o) => o !== overlay);
    restack();
    syncDockUi();
    syncFreeScroll();
    syncBarState(overlay);
    requestAnimationFrame(() => syncFrame(overlay));
}

/** Сделать окно плавающим на текущем месте (кнопка «Открепить», переход по ссылке). */
export function detachModal(overlay, rect) {
    if (!canWindow(overlay) || !isVisible(overlay)) return false;
    const panel = findPanel(overlay);
    const r = rect || rectOfPanel(panel);
    const ok = enterFloating(overlay, r);
    if (ok) rememberRect(overlay, st(overlay).rect);
    return ok;
}

/** Вернуть окно в центр, модальным (кнопка «По центру», двойной щелчок по заголовку). */
export function centerModal(overlay) {
    const s = st(overlay);
    if (!s.floating) return;
    const panel = s.panel;
    const before = panel ? rectOfPanel(panel) : null;
    forgetRect(overlay);
    exitFloating(overlay);
    if (panel && before && motionMs(1)) {
        const after = rectOfPanel(panel);
        flip(panel, before, after, 260);
    }
}

function flip(el, from, to, duration) {
    if (!el.animate || !from || !to || !to.w || !to.h) return null;
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    const sx = from.w / to.w;
    const sy = from.h / to.h;
    return el.animate(
        [
            { transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
            { transformOrigin: '0 0', transform: 'none' },
        ],
        { duration: motionMs(duration), easing: EASE },
    );
}

/** Плавно перевести плавающее окно в новый прямоугольник. */
function animateTo(overlay, rect, duration = 280) {
    const s = st(overlay);
    if (!s.floating || !s.panel) return;
    const from = s.rect;
    const to = clampRect(rect);
    applyRect(overlay, to);
    rememberRect(overlay, to);
    if (!motionMs(1) || !s.panel.animate || !from) return;
    s.panel.animate(
        [
            { left: `${from.x}px`, top: `${from.y}px`, width: `${from.w}px`, height: `${from.h}px` },
            { left: `${to.x}px`, top: `${to.y}px`, width: `${to.w}px`, height: `${to.h}px` },
        ],
        { duration: motionMs(duration), easing: EASE },
    );
}

function restack() {
    stack = stack.filter((o) => o.isConnected);
    stack.forEach((o, i) => {
        o.style.zIndex = String(Z_BASE + i);
        o.classList.toggle('mw-front', i === stack.length - 1);
    });
}

export function bringToFront(overlay) {
    const s = state.get(overlay);
    if (!s) return;
    s.lastActive = ++activeCounter;
    if (!s.floating) return;
    if (stack[stack.length - 1] === overlay) {
        overlay.classList.add('mw-front');
        return;
    }
    stack = stack.filter((o) => o !== overlay);
    stack.push(overlay);
    restack();
}

/** Не больше трёх плавающих окон: самое давнее неактивное уходит в док. */
function enforceLimit(keep) {
    const list = visibleFloating();
    if (list.length <= MAX_FLOATING_WINDOWS) return;
    const victims = list
        .filter((o) => o !== keep)
        .sort((a, b) => (st(a).lastActive || 0) - (st(b).lastActive || 0));
    const extra = list.length - MAX_FLOATING_WINDOWS;
    for (let i = 0; i < extra && i < victims.length; i += 1) {
        minimizeModal(victims[i], { reason: 'limit' });
    }
}

/** Место для нового окна: где оно меньше всего перекрывает уже открытые. */
function placeNewWindow(size, exclude) {
    const W = vw();
    const H = vh();
    const w = Math.min(size.w, W - EDGE * 2);
    const h = Math.min(size.h, H - TOP_GAP - EDGE);
    const y0 = Math.max(TOP_GAP, Math.round((H - h) / 2));
    const others = visibleFloating()
        .filter((o) => o !== exclude)
        .map((o) => st(o).rect)
        .filter(Boolean);
    const front = others[others.length - 1];
    const candidates = [
        { x: W - w - 16, y: y0 },
        { x: 16, y: y0 },
        { x: Math.round((W - w) / 2), y: y0 },
    ];
    if (front) candidates.push({ x: front.x + 32, y: front.y + 32 });
    const overlap = (c) =>
        others.reduce((sum, r) => {
            const ox = Math.max(0, Math.min(c.x + w, r.x + r.w) - Math.max(c.x, r.x));
            const oy = Math.max(0, Math.min(c.y + h, r.y + r.h) - Math.max(c.y, r.y));
            return sum + ox * oy;
        }, 0);
    let best = candidates[0];
    let bestScore = Infinity;
    for (const c of candidates) {
        const score = overlap(c);
        if (score < bestScore - 1) {
            best = c;
            bestScore = score;
        }
    }
    return clampRect({ x: best.x, y: best.y, w, h });
}

/** Разложить плавающие окна рядом колонками. */
export function tileWindows() {
    const list = visibleFloating();
    if (!list.length) return;
    const W = vw();
    const H = vh();
    const gap = 12;
    const n = list.length;
    const w = Math.floor((W - gap * (n + 1)) / n);
    const h = H - TOP_GAP - 72; // снизу оставляем место доку
    list.sort((a, b) => (st(a).rect?.x || 0) - (st(b).rect?.x || 0)).forEach((o, i) => {
        animateTo(o, { x: gap + i * (w + gap), y: TOP_GAP, w, h }, 320);
    });
}

// ---------------------------------------------------------------------------
// Рамка: ручки изменения размера и панель управления над окном
// ---------------------------------------------------------------------------

const DIRS = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

function button(cls, icon, label, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `mw-btn ${cls}`;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.innerHTML = `<i class="fas ${icon}" aria-hidden="true"></i>`;
    b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick(e);
    });
    return b;
}

function ensureFrame(overlay) {
    const s = st(overlay);
    if (s.frame && s.frame.isConnected && s.frame.parentElement === overlay) return s.frame;
    const frame = document.createElement('mw-frame');
    frame.className = 'mw-frame';
    DIRS.forEach((dir) => {
        const h = document.createElement('span');
        h.className = `mw-h mw-h-${dir}`;
        h.dataset.dir = dir;
        h.setAttribute('aria-hidden', 'true');
        h.addEventListener('pointerdown', (e) => startResize(e, overlay, dir));
        frame.append(h);
    });
    const bar = document.createElement('div');
    bar.className = 'mw-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Управление окном');

    const grip = document.createElement('button');
    grip.type = 'button';
    grip.className = 'mw-grip';
    grip.title = 'Перетащите, чтобы переместить окно. Стрелки — сдвиг, Shift+стрелки — размер';
    grip.setAttribute('aria-label', 'Переместить окно (стрелки — сдвиг, Shift+стрелки — размер)');
    grip.innerHTML = '<span></span><span></span><span></span>';
    grip.addEventListener('pointerdown', (e) => startDrag(e, overlay, true));
    grip.addEventListener('keydown', (e) => onGripKey(e, overlay));
    grip.addEventListener('dblclick', () => toggleCenter(overlay));

    const detach = button('mw-detach', 'fa-up-right-from-square', 'Открепить окно — можно работать с приложением рядом', () =>
        toggleCenter(overlay),
    );
    const copy = button('mw-copy', 'fa-clone', 'Копия рядом — закрепить содержимое в отдельном окне', () =>
        cloneModalWindow(overlay),
    );
    const min = button('mw-min', 'fa-minus', 'Свернуть в док', () => minimizeModal(overlay));
    bar.append(grip, detach, copy, min);
    if (overlay.hasAttribute('data-mw-clone')) {
        copy.remove();
        detach.remove();
        bar.append(
            button('mw-close', 'fa-xmark', 'Закрыть копию окна', () => closeCloneWindow(overlay)),
        );
    }
    frame.append(bar);
    overlay.append(frame);
    s.frame = frame;
    s.bar = bar;
    syncBarState(overlay);
    return frame;
}

function syncBarState(overlay) {
    const s = state.get(overlay);
    if (!s?.bar) return;
    const detach = s.bar.querySelector('.mw-detach');
    if (detach) {
        const label = s.floating
            ? 'Вернуть окно в центр (модальным)'
            : 'Открепить окно — можно работать с приложением рядом';
        detach.title = label;
        detach.setAttribute('aria-label', label);
        detach.querySelector('i').className = `fas ${s.floating ? 'fa-arrows-to-dot' : 'fa-up-right-from-square'}`;
    }
    const copy = s.bar.querySelector('.mw-copy');
    if (copy) copy.hidden = !INFO_IDS.has(overlay.id);
}

function syncFrame(overlay, rect) {
    const s = state.get(overlay);
    if (!s?.frame || !s.panel) return;
    const r = rect || rectOfPanel(s.panel);
    const f = s.frame;
    f.style.left = `${r.x}px`;
    f.style.top = `${r.y}px`;
    f.style.width = `${r.w}px`;
    f.style.height = `${r.h}px`;
    f.classList.toggle('mw-bar-inside', r.y < 34);
}

/** Пока окно анимируется при появлении, рамка следует за ним кадр за кадром. */
function followFor(overlay, ms) {
    const until = performance.now() + ms;
    const tick = () => {
        if (!isVisible(overlay)) return;
        if (!isFloating(overlay)) syncFrame(overlay);
        if (performance.now() < until) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}

function toggleCenter(overlay) {
    if (isFloating(overlay)) centerModal(overlay);
    else detachModal(overlay);
}

function onGripKey(e, overlay) {
    const keys = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (!keys[e.key]) return;
    e.preventDefault();
    e.stopPropagation();
    if (!isFloating(overlay)) detachModal(overlay);
    const s = st(overlay);
    const [dx, dy] = keys[e.key];
    const step = 24;
    const r = { ...s.rect };
    if (e.shiftKey) {
        r.w += dx * step;
        r.h += dy * step;
    } else {
        r.x += dx * step;
        r.y += dy * step;
    }
    const c = clampRect(r);
    applyRect(overlay, c);
    rememberRect(overlay, c);
}

// ---------------------------------------------------------------------------
// Перетаскивание и изменение размера
// ---------------------------------------------------------------------------

const INTERACTIVE =
    'button, a, input, textarea, select, label, summary, [contenteditable=""], [contenteditable="true"], [role="button"], [role="tab"], [role="switch"], [role="slider"], [draggable="true"], .no-drag, .sortable-handle';

/** Шапка окна (первый собственный блок карточки), если она не слишком высокая. */
function dragHeaderOf(overlay) {
    const s = st(overlay);
    const panel = s.panel || findPanel(overlay);
    if (!panel) return null;
    const header = Array.from(panel.children).find((c) => !isOwnNode(c));
    if (!header) return null;
    return header.getBoundingClientRect().height <= 180 ? header : null;
}

/**
 * Помечает шапку окна как зону перетаскивания: курсор-«рука» показывает, что окно можно
 * переместить сразу, ничего не включая (см. .mw-drag-header в modal-windows.css).
 */
function markDragHeader(overlay) {
    const header = dragHeaderOf(overlay);
    if (header) header.classList.add('mw-drag-header');
}

/** Зона перетаскивания: шапка окна (первый блок) или верхние 44px, без кнопок и полей. */
function isDragZone(overlay, target, clientY) {
    const s = st(overlay);
    const panel = s.panel || findPanel(overlay);
    if (!panel || !panel.contains(target)) return false;
    if (target.closest(INTERACTIVE)) return false;
    if (overlay.classList.contains('is-fullscreen')) return false;
    const pr = panel.getBoundingClientRect();
    const header = Array.from(panel.children).find((c) => !isOwnNode(c));
    if (header && header.contains(target) && header.getBoundingClientRect().height <= 180)
        return true;
    return clientY - pr.top <= 44;
}

let gesture = null;

function startDrag(e, overlay, fromGrip = false) {
    if (e.button !== 0 || !canWindow(overlay)) return;
    if (overlay.classList.contains('is-fullscreen')) return;
    e.preventDefault();
    const s = st(overlay);
    s.panel = findPanel(overlay);
    const startRect = s.floating ? { ...s.rect } : rectOfPanel(s.panel);
    gesture = {
        kind: 'drag',
        overlay,
        startX: e.clientX,
        startY: e.clientY,
        startRect,
        moved: false,
        fromGrip,
        pointerId: e.pointerId,
    };
    bringToFront(overlay);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp, { once: true });
    window.addEventListener('pointercancel', onPointerUp, { once: true });
}

function startResize(e, overlay, dir) {
    if (e.button !== 0 || !canWindow(overlay)) return;
    e.preventDefault();
    e.stopPropagation();
    const s = st(overlay);
    s.panel = findPanel(overlay);
    const startRect = s.floating ? { ...s.rect } : rectOfPanel(s.panel);
    gesture = {
        kind: 'resize',
        dir,
        overlay,
        startX: e.clientX,
        startY: e.clientY,
        startRect,
        moved: false,
    };
    bringToFront(overlay);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp, { once: true });
    window.addEventListener('pointercancel', onPointerUp, { once: true });
}

let rafPending = false;
let lastMove = null;

function onPointerMove(e) {
    if (!gesture) return;
    lastMove = e;
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
        rafPending = false;
        if (!gesture || !lastMove) return;
        const g = gesture;
        const dx = lastMove.clientX - g.startX;
        const dy = lastMove.clientY - g.startY;
        if (!g.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
        if (!g.moved) {
            g.moved = true;
            document.documentElement.classList.add(g.kind === 'drag' ? 'mw-dragging' : 'mw-resizing');
            if (!isFloating(g.overlay)) enterFloating(g.overlay, g.startRect);
        }
        const r0 = g.startRect;
        let r;
        if (g.kind === 'drag') {
            r = { x: r0.x + dx, y: r0.y + dy, w: r0.w, h: r0.h };
            r = snap(r);
        } else {
            r = { ...r0 };
            if (g.dir.includes('e')) r.w = Math.max(MIN_W, r0.w + dx);
            if (g.dir.includes('s')) r.h = Math.max(MIN_H, r0.h + dy);
            if (g.dir.includes('w')) {
                r.w = Math.max(MIN_W, r0.w - dx);
                r.x = r0.x + (r0.w - r.w);
            }
            if (g.dir.includes('n')) {
                r.h = Math.max(MIN_H, r0.h - dy);
                r.y = r0.y + (r0.h - r.h);
            }
        }
        applyRect(g.overlay, clampRect(r));
    });
}

/** Магнитные края экрана: окно «прилипает», если подвести его ближе 12px. */
function snap(r) {
    const W = vw();
    const H = vh();
    const out = { ...r };
    if (Math.abs(out.x - EDGE) < 12) out.x = EDGE;
    if (Math.abs(out.x + out.w - (W - EDGE)) < 12) out.x = W - EDGE - out.w;
    if (Math.abs(out.y - TOP_GAP) < 12) out.y = TOP_GAP;
    if (Math.abs(out.y + out.h - (H - EDGE)) < 12) out.y = H - EDGE - out.h;
    return out;
}

function onPointerUp() {
    window.removeEventListener('pointermove', onPointerMove);
    const g = gesture;
    gesture = null;
    lastMove = null;
    document.documentElement.classList.remove('mw-dragging', 'mw-resizing');
    if (!g) return;
    if (g.moved && isFloating(g.overlay)) rememberRect(g.overlay, st(g.overlay).rect);
}

function onPanelPointerDown(e) {
    const overlay = e.target.closest?.('div[role="dialog"].fixed.inset-0');
    if (!overlay || !state.has(overlay)) return;
    bringToFront(overlay);
    if (e.target.closest('mw-frame')) return;
    if (e.button !== 0 || !canWindow(overlay)) return;
    // Палец (сенсорный ноутбук/планшет в широком режиме) — только за шапку: там touch-action: none,
    // иначе жест ушёл бы в прокрутку страницы.
    if (e.pointerType === 'touch' && !e.target.closest('.mw-drag-header')) return;
    // Alt+перетаскивание — за любое место окна (кроме полей ввода), иначе — за шапку.
    const altAnywhere =
        e.altKey &&
        (st(overlay).panel || findPanel(overlay))?.contains(e.target) &&
        !e.target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]');
    if (!altAnywhere && !isDragZone(overlay, e.target, e.clientY)) return;
    startDrag(e, overlay);
}

function onPanelDblClick(e) {
    const overlay = e.target.closest?.('div[role="dialog"].fixed.inset-0');
    if (!overlay || !state.has(overlay) || !canWindow(overlay)) return;
    if (!isDragZone(overlay, e.target, e.clientY)) return;
    if (window.getSelection) window.getSelection()?.removeAllRanges();
    toggleCenter(overlay);
}

// ---------------------------------------------------------------------------
// Док
// ---------------------------------------------------------------------------

function ensureDock() {
    if (dock && dock.isConnected) return dock;
    dock = document.createElement('div');
    dock.id = 'mwDock';
    dock.className = 'mw-dock';
    dock.setAttribute('role', 'toolbar');
    dock.setAttribute('aria-label', 'Свёрнутые окна');
    dock.hidden = true;
    const chips = document.createElement('div');
    chips.className = 'mw-dock-chips';
    const tools = document.createElement('div');
    tools.className = 'mw-dock-tools';
    tools.append(
        button('mw-tile', 'fa-table-columns', 'Разложить окна рядом', () => tileWindows()),
    );
    dock.append(chips, tools);
    document.body.append(dock);
    return dock;
}

function syncDockUi() {
    const d = ensureDock();
    const chips = d.querySelector('.mw-dock-chips');
    const hasChips = chips.children.length > 0;
    const floatingCount = visibleFloating().length;
    d.querySelector('.mw-dock-tools').hidden = floatingCount < 2;
    const show = hasChips || floatingCount >= 2;
    if (show && d.hidden) {
        d.hidden = false;
        if (motionMs(1) && d.animate)
            d.animate(
                [
                    { opacity: 0, transform: 'translate(-50%, 16px) scale(0.96)' },
                    { opacity: 1, transform: 'translate(-50%, 0) scale(1)' },
                ],
                { duration: motionMs(240), easing: EASE },
            );
    } else if (!show && !d.hidden) {
        d.hidden = true;
    }
    d.classList.toggle('mw-dock--tools-only', !hasChips);
}

function makeChip(overlay) {
    const title = titleOf(overlay);
    const chip = document.createElement('div');
    chip.className = 'mw-chip';
    chip.dataset.for = overlay.id || '';
    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'mw-chip-main';
    main.title = `Развернуть окно «${title}»`;
    main.setAttribute('aria-label', `Развернуть окно «${title}»`);
    main.innerHTML = `<span class="mw-chip-win" aria-hidden="true"><span class="mw-chip-dots"><i></i><i></i><i></i></span><i class="fas ${iconOf(
        overlay,
    )}"></i></span><span class="mw-chip-text"><span class="mw-chip-kicker">Окно</span><span class="mw-chip-title"></span></span>`;
    main.querySelector('.mw-chip-title').textContent = title;
    main.addEventListener('click', () => restoreModal(overlay));
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'mw-chip-close';
    close.title = `Закрыть окно «${title}»`;
    close.setAttribute('aria-label', `Закрыть окно «${title}»`);
    close.innerHTML = '<i class="fas fa-xmark" aria-hidden="true"></i>';
    close.addEventListener('click', (e) => {
        e.stopPropagation();
        closeDocked(overlay);
    });
    chip.append(main, close);
    return chip;
}

function removeChip(overlay, animate = true) {
    const s = state.get(overlay);
    const chip = s?.chip;
    if (!chip) return;
    s.chip = null;
    const done = () => {
        chip.remove();
        syncDockUi();
    };
    if (animate && motionMs(1) && chip.animate) {
        chip.animate(
            [
                { opacity: 1, transform: 'scale(1)' },
                { opacity: 0, transform: 'scale(0.9)' },
            ],
            { duration: motionMs(160), easing: EASE_IN },
        ).onfinish = done;
    } else done();
}

/** Свернуть окно в док. Окно не закрывается: введённые данные и состояние сохраняются. */
export function minimizeModal(overlay, { reason } = {}) {
    if (!canWindow(overlay) || !isVisible(overlay) || isDocked(overlay)) return false;
    const s = st(overlay);
    s.panel = findPanel(overlay);
    const d = ensureDock();
    const chip = makeChip(overlay);
    d.querySelector('.mw-dock-chips').append(chip);
    s.chip = chip;
    s.dockedFloating = s.floating;
    s.dockedRect = s.floating ? { ...s.rect } : null;
    syncDockUi();
    const from = rectOfPanel(s.panel);
    const cr = chip.getBoundingClientRect();
    const finish = () => {
        overlay.dataset.mwDocked = '1';
        if (s.floating) {
            s.floating = false;
            overlay.classList.remove('mw-floating', 'mw-front');
            overlay.style.zIndex = '';
            if (s.ariaModal != null) overlay.setAttribute('aria-modal', s.ariaModal);
            s.panel.classList.remove('mw-panel');
            releaseFlexChain(overlay);
            stack = stack.filter((o) => o !== overlay);
            restack();
        }
        overlay.classList.add('hidden');
        s.panel.getAnimations?.().forEach((a) => a.cancel());
        overlay.getAnimations?.().forEach((a) => a.cancel());
        syncDockUi();
        syncFreeScroll();
        if (chip.animate && motionMs(1))
            chip.animate(
                [
                    { transform: 'scale(1)' },
                    { transform: 'scale(1.06)' },
                    { transform: 'scale(1)' },
                ],
                { duration: motionMs(260), easing: EASE },
            );
    };
    if (motionMs(1) && s.panel.animate && from.w && from.h) {
        const dx = cr.left - from.x;
        const dy = cr.top - from.y;
        const a = s.panel.animate(
            [
                { transformOrigin: '0 0', transform: 'none', opacity: 1 },
                {
                    transformOrigin: '0 0',
                    transform: `translate(${dx}px, ${dy}px) scale(${cr.width / from.w}, ${cr.height / from.h})`,
                    opacity: 0,
                },
            ],
            { duration: motionMs(300), easing: 'cubic-bezier(0.5, 0, 0.75, 0)', fill: 'forwards' },
        );
        if (!s.floating && overlay.animate) {
            overlay.animate([{ opacity: 1 }, { opacity: 0 }], {
                duration: motionMs(300),
                easing: EASE_IN,
                fill: 'forwards',
            });
        }
        a.onfinish = finish;
    } else finish();
    if (reason === 'limit') {
        announce(`Окно «${titleOf(overlay)}» свёрнуто в док: одновременно открыто не больше трёх окон.`);
    } else if (reason === 'link') {
        announce(`Окно «${titleOf(overlay)}» свёрнуто в док внизу: переход по ссылке.`);
    }
    return true;
}

/** Развернуть окно из дока на прежнее место. */
export function restoreModal(overlay) {
    const s = state.get(overlay);
    if (!s || !isDocked(overlay)) return false;
    if (!overlay.isConnected) {
        removeChip(overlay, false);
        return false;
    }
    const chipRect = s.chip?.getBoundingClientRect();
    s.restoring = true;
    delete overlay.dataset.mwDocked;
    overlay.classList.remove('hidden');
    // onShown (через событие хореографа) уже мог сработать синхронно — подстрахуемся.
    afterShown(overlay);
    s.restoring = false;
    removeChip(overlay);
    const panel = s.panel || findPanel(overlay);
    if (panel && chipRect && motionMs(1) && panel.animate) {
        const to = rectOfPanel(panel);
        if (to.w && to.h) {
            panel.animate(
                [
                    {
                        transformOrigin: '0 0',
                        transform: `translate(${chipRect.left - to.x}px, ${chipRect.top - to.y}px) scale(${chipRect.width / to.w}, ${chipRect.height / to.h})`,
                        opacity: 0,
                    },
                    { transformOrigin: '0 0', transform: 'none', opacity: 1 },
                ],
                { duration: motionMs(340), easing: EASE },
            );
        }
    }
    followFor(overlay, 400);
    return true;
}

function closeDocked(overlay) {
    const s = state.get(overlay);
    if (!s) return;
    if (overlay.hasAttribute('data-mw-clone')) {
        removeChip(overlay);
        overlay.remove();
        return;
    }
    // Разворачиваем без анимации и нажимаем штатную кнопку закрытия: так отработают все
    // проверки окна (например, «есть несохранённые изменения»).
    s.restoring = true;
    delete overlay.dataset.mwDocked;
    overlay.classList.remove('hidden');
    afterShown(overlay);
    s.restoring = false;
    removeChip(overlay, false);
    const btn = findCloseButton(overlay);
    if (btn) btn.click();
    else overlay.classList.add('hidden');
}

const CLOSE_SELECTORS = [
    '[data-modal-close]',
    'button[id^="close"][id$="Btn"]',
    'button[id$="CloseBtn"]',
    'button[id*="lose" i]',
    'button[aria-label*="акрыть" i]:not(.mw-chip-close)',
];

function findCloseButton(overlay) {
    for (const sel of CLOSE_SELECTORS) {
        const el = overlay.querySelector(sel);
        if (el && !el.disabled && !el.closest('mw-frame')) return el;
    }
    return null;
}

let liveRegion = null;
function announce(text) {
    if (!liveRegion || !liveRegion.isConnected) {
        liveRegion = document.createElement('div');
        liveRegion.className = 'sr-only';
        liveRegion.setAttribute('role', 'status');
        liveRegion.setAttribute('aria-live', 'polite');
        document.body.append(liveRegion);
    }
    liveRegion.textContent = '';
    setTimeout(() => {
        liveRegion.textContent = text;
    }, 30);
    try {
        window.showNotification?.(text, 'info');
    } catch {
        /* ignore */
    }
}

// ---------------------------------------------------------------------------
// Копия окна
// ---------------------------------------------------------------------------

/**
 * Замороженная копия содержимого окна в отдельном плавающем окне.
 * Кнопки и поля в копии не нужны (их обработчики остались у оригинала) — убираем их;
 * текст, ссылки (в том числе внутренние ссылки приложения) и изображения остаются.
 */
export function cloneModalWindow(overlay) {
    if (!canWindow(overlay) || !isVisible(overlay)) return null;
    const panel = findPanel(overlay);
    if (!panel) return null;
    const copy = panel.cloneNode(true);
    // Изображения из blob: живут, пока открыт оригинал, — копируем пиксели.
    const srcImgs = panel.querySelectorAll('img');
    copy.querySelectorAll('img').forEach((img, i) => {
        const src = srcImgs[i];
        if (!src || !/^blob:/.test(src.currentSrc || src.src || '')) return;
        try {
            if (!src.complete || !src.naturalWidth) return;
            const c = document.createElement('canvas');
            c.width = src.naturalWidth;
            c.height = src.naturalHeight;
            c.getContext('2d').drawImage(src, 0, 0);
            img.src = c.toDataURL('image/png');
        } catch {
            /* ignore */
        }
    });
    copy.querySelectorAll('button, input, select, textarea, mw-frame, .modal-sheet-handle').forEach(
        (el) => el.remove(),
    );
    copy.querySelectorAll('[contenteditable]').forEach((el) => el.removeAttribute('contenteditable'));
    copy.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
    copy.removeAttribute('id');
    copy.classList.remove('mw-panel', 'mw-selfscroll');
    copy.querySelectorAll('.mw-chain, .mw-scroll').forEach((el) =>
        el.classList.remove('mw-chain', 'mw-scroll'),
    );
    ['--mw-x', '--mw-y', '--mw-w', '--mw-h'].forEach((k) => copy.style.removeProperty(k));
    copy.classList.add('mw-clone-panel');

    cloneCounter += 1;
    const title = titleOf(overlay);
    const shell = document.createElement('div');
    shell.id = `mwCopy${cloneCounter}Modal`;
    shell.className = 'fixed inset-0 hidden mw-clone-overlay flex items-center justify-center p-4';
    shell.setAttribute('role', 'dialog');
    shell.setAttribute('aria-modal', 'false');
    shell.setAttribute('aria-label', `Копия: ${title}`);
    shell.setAttribute('data-mw-clone', '');
    const badge = document.createElement('div');
    badge.className = 'mw-clone-badge';
    badge.innerHTML = '<i class="fas fa-clone" aria-hidden="true"></i> Копия';
    copy.prepend(badge);
    shell.append(copy);

    const srcState = st(overlay);
    const srcRect = srcState.floating ? srcState.rect : rectOfPanel(panel);
    // Оригинал тоже становится окном — иначе его затемнение закрыло бы страницу под копией.
    if (!srcState.floating) enterFloating(overlay, srcRect);
    document.body.append(shell);
    const cs = st(shell);
    cs.panel = copy;
    shell._mwPanel = copy;
    shell.classList.remove('hidden');
    afterShown(shell, { size: { w: srcRect.w, h: srcRect.h } });
    tileWindows();
    return shell;
}

function closeCloneWindow(overlay) {
    const s = state.get(overlay);
    const panel = s?.panel;
    const done = () => {
        stack = stack.filter((o) => o !== overlay);
        state.delete(overlay);
        overlay.remove();
        restack();
        syncDockUi();
        syncFreeScroll();
    };
    if (panel && motionMs(1) && panel.animate) {
        panel.animate(
            [
                { opacity: 1, transform: 'scale(1)' },
                { opacity: 0, transform: 'scale(0.96)' },
            ],
            { duration: motionMs(170), easing: EASE_IN, fill: 'forwards' },
        ).onfinish = done;
    } else done();
}

// ---------------------------------------------------------------------------
// Жизненный цикл окон
// ---------------------------------------------------------------------------

/** Окно стало видимым (открыто модулем, развернуто из дока или создано). */
function afterShown(overlay, opts = {}) {
    if (!canWindow(overlay)) return;
    const s = st(overlay);
    if (isDocked(overlay) && !s.restoring) {
        // Модуль сам открыл окно, которое было в доке (например, новую закладку): чип больше не нужен.
        delete overlay.dataset.mwDocked;
        removeChip(overlay, false);
    }
    if (s.shownHandled) {
        if (isFloating(overlay)) bringToFront(overlay);
        return;
    }
    s.shownHandled = true;
    s.panel = findPanel(overlay);
    markDragHeader(overlay);
    ensureFrame(overlay);
    syncBarState(overlay);
    watchOverlay(overlay);

    if (overlay.classList.contains('is-fullscreen')) {
        followFor(overlay, 420);
        return;
    }
    const others = visibleFloating().filter((o) => o !== overlay);
    let rect = null;
    if (s.restoring && s.dockedFloating && s.dockedRect) rect = s.dockedRect;
    else if (memory[overlay.id]) rect = memory[overlay.id];
    else if (others.length || overlay.hasAttribute('data-mw-clone')) {
        const natural = opts.size || rectOfPanel(s.panel);
        const capW = Math.max(420, Math.round(vw() * 0.48));
        rect = placeNewWindow(
            {
                w: Math.min(natural.w || 640, capW),
                h: Math.min(Math.max(natural.h || 480, 360), vh() - TOP_GAP - 72),
            },
            overlay,
        );
    }
    if (rect) enterFloating(overlay, rect, { animateBackdrop: false });
    else bringToFront(overlay);
    followFor(overlay, 420);
}

function afterHidden(overlay) {
    const s = state.get(overlay);
    if (!s) return;
    s.shownHandled = false;
    if (isDocked(overlay)) return;
    if (s.floating) {
        rememberRect(overlay, s.rect);
        exitFloating(overlay);
    }
    if (s.chip) removeChip(overlay, false);
    if (overlay.hasAttribute('data-mw-clone')) {
        state.delete(overlay);
        overlay.remove();
    }
    syncFreeScroll();
    syncDockUi();
}

function watchOverlay(overlay) {
    const s = st(overlay);
    if (s.observer) return;
    let wasFs = overlay.classList.contains('is-fullscreen');
    s.observer = new MutationObserver(() => {
        const fs = overlay.classList.contains('is-fullscreen');
        if (fs === wasFs) return;
        wasFs = fs;
        if (fs && s.floating) {
            // На весь экран — из плавающего режима выходим, место запоминаем.
            s.fsRect = { ...s.rect };
            exitFloating(overlay);
        } else if (!fs && s.fsRect) {
            const r = s.fsRect;
            s.fsRect = null;
            requestAnimationFrame(() => enterFloating(overlay, r, { animateBackdrop: false }));
        }
        followFor(overlay, 300);
    });
    s.observer.observe(overlay, { attributes: true, attributeFilter: ['class'] });
    overlay.addEventListener('scroll', () => syncFrame(overlay), { passive: true });
    if (typeof ResizeObserver === 'function' && s.panel) {
        const ro = new ResizeObserver(() => {
            if (!isFloating(overlay)) syncFrame(overlay);
        });
        ro.observe(s.panel);
        s.resizeObserver = ro;
    }
}

/** Если все видимые окна плавающие — страница прокручивается как обычно. */
function syncFreeScroll() {
    const open = Array.from(document.querySelectorAll('div[role="dialog"].fixed.inset-0')).filter(
        (o) => !o.classList.contains('hidden') && o.id !== 'commandPaletteModal',
    );
    // Свёрнутое в док окно не держит страницу «замороженной».
    const free =
        open.every((o) => isFloating(o)) &&
        (open.length > 0 || document.querySelector('[data-mw-docked="1"]') !== null);
    document.body.classList.toggle('mw-free', free);
}

function onResizeWindow() {
    if (isMobileNow()) {
        visibleFloating().forEach((o) => exitFloating(o));
        return;
    }
    visibleFloating().forEach((o) => applyRect(o, clampRect(st(o).rect)));
    state.forEach((s, o) => {
        if (isVisible(o) && !s.floating) syncFrame(o);
    });
}

export function getModalWindowsSnapshot() {
    return {
        floating: visibleFloating().map((o) => o.id),
        docked: Array.from(document.querySelectorAll('[data-mw-docked="1"]')).map((o) => o.id),
    };
}

export function getDockedOverlays() {
    return Array.from(document.querySelectorAll('[data-mw-docked="1"]'));
}

export function initModalWindows() {
    if (started || typeof document === 'undefined') return;
    started = true;
    ensureDock();
    document.addEventListener('app:modal-visibility', (e) => {
        const { modal, shown } = e.detail || {};
        if (!modal || !isWindowableOverlay(modal)) return;
        if (shown) afterShown(modal);
        else afterHidden(modal);
    });
    document.addEventListener('pointerdown', onPanelPointerDown, true);
    document.addEventListener('dblclick', onPanelDblClick, true);
    document.addEventListener(
        'focusin',
        (e) => {
            const overlay = e.target?.closest?.('div[role="dialog"].fixed.inset-0');
            if (overlay && isFloating(overlay)) bringToFront(overlay);
        },
        true,
    );
    window.addEventListener('resize', onResizeWindow);
    // Удалённые из DOM окна (динамические модалки) — убрать из стека и дока.
    new MutationObserver((records) => {
        if (typeof document === 'undefined') return; // окружение уже разрушено (тесты)
        let dirty = false;
        for (const r of records) {
            r.removedNodes.forEach((n) => {
                if (n && n.nodeType === 1 && state.has(n)) {
                    if (state.get(n).chip) removeChip(n, false);
                    stack = stack.filter((o) => o !== n);
                    state.delete(n);
                    dirty = true;
                }
            });
        }
        if (dirty) {
            restack();
            syncDockUi();
            syncFreeScroll();
        }
    }).observe(document.body, { childList: true });
    // Окна, уже открытые к моменту запуска.
    document.querySelectorAll('div[role="dialog"].fixed.inset-0').forEach((o) => {
        if (isVisible(o) && isWindowableOverlay(o)) afterShown(o);
    });
}
