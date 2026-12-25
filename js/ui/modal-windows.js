'use strict';

/**
 * Окна вместо модалок: любое модальное окно приложения можно перетащить, изменить его размер,
 * свернуть в док и держать на экране столько окон, сколько помещается по размеру окна приложения
 * (не уместившиеся уходят в док) — как окна в iPadOS/macOS.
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
 *  • Окон на экране — сколько помещается при удобном для чтения размере (comfortSize): не уместившиеся
 *    (самые давние неактивные) уходят в док.
 *  • Прилипание как в Windows (PowerToys): окно, подведённое к верхнему краю и задержанное там,
 *    разворачивается на весь экран; к левому/правому краю — занимает половину (в углу — четверть),
 *    а второе открытое окно встаёт в свободную половину. Перед прилипанием показывается подсказка.
 *  • Двойной щелчок по шапке и кнопка на панели разворачивают окно / возвращают прежний размер.
 *
 * Не трогаем окна подтверждения (они должны оставаться модальными), палитру команд,
 * просмотрщик изображений и студию оформления (у неё свой режим дока). На сенсорных телефонах
 * окна остаются «шторками» снизу — перетаскивание там только мешало бы.
 */

import { motionMs, MOTION_EASE } from '../utils/motion-pref.js';
import { duration as motionDuration, easing as motionEasing } from './motion-engine.js';
import { readJsonSetting, writeJsonSetting } from '../services/settings-store.js';
import { bindHotkey } from '../services/hotkeys.js';

/** Запасной размер окна для чтения, если шрифт измерить нельзя (тесты, нет вёрстки). */
export const WINDOW_COMFORT_W = 440;
export const WINDOW_COMFORT_H = 320;
/**
 * Удобное чтение: строка не короче 50 знаков (типографская норма — 45–75) и не меньше 10 строк
 * текста на виду. Плюс поля окна, шапка с кнопками и нижняя панель.
 */
export const READ_CHARS = 50;
export const READ_LINES = 10;
const WINDOW_PAD_X = 64; // поля окна слева/справа и полоса прокрутки
const WINDOW_CHROME_H = 136; // шапка окна и нижняя панель с кнопками
const READ_SAMPLE = 'Обозначьте клиенту, куда он дозвонился, и уточните суть вопроса';
const DOCK_H = 48; // высота дока: при нескольких окнах он всегда на экране
const MIN_W = 320;
const MIN_H = 200;
const EDGE = 8;
let TOP_GAP = 40; // место для панели управления над окном (растёт с масштабом интерфейса)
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

/* Во время жеста размер окна браузера берётся из снимка на pointerdown: чтение clientWidth внутри
   кадра перетаскивания заставляло браузер синхронно пересчитывать стили. */
function vw() {
    if (gesture?.vp) return gesture.vp.w;
    return (document.documentElement.clientWidth || window.innerWidth || 1280) - reservedRight();
}
/** Ширина справа, занятая закреплённым помощником (novice-panel-frame.js): окна — до него. */
function reservedRight() {
    const root = document.documentElement;
    if (!root.classList.contains('novice-docked') || !root.classList.contains('novice-panel-open')) return 0;
    return parseFloat(root.style.getPropertyValue('--nv-dock-w')) || 0;
}
function vh() {
    if (gesture?.vp) return gesture.vp.h;
    return document.documentElement.clientHeight || window.innerHeight || 800;
}

function loadMemory() {
    const raw = readJsonSetting(STORAGE_KEY, {});
    return typeof raw === 'object' ? raw : {};
}

function saveMemory() {
    writeJsonSetting(STORAGE_KEY, memory);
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
    const own = (el) => el && el.closest('[role="dialog"], [role="alertdialog"]') === overlay;
    const byIdEl = labelled && document.getElementById(labelled.split(/\s+/)[0]);
    // Заголовок вложенного диалога (подтверждение внутри окна) — не имя окна.
    const byId = byIdEl && (!overlay.contains(byIdEl) || own(byIdEl)) ? byIdEl : null;
    const heads = Array.from(overlay.querySelectorAll('h1, h2, h3'));
    const fromHeading = heads.find(own) || heads[0];
    const text =
        (byId?.textContent || '').trim() ||
        (fromHeading?.textContent || '').trim() ||
        overlay.getAttribute('aria-label') ||
        'Окно';
    return text.replace(/\s+/g, ' ').slice(0, 80);
}

function iconOf(overlay) {
    if (overlay.dataset.mwIcon) return overlay.dataset.mwIcon;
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
    // Развёрнутое окно занимает всю область до краёв — рамки окна для него не действуют.
    const full = maxRect();
    if (r.x === full.x && r.y === full.y && r.w === full.w && r.h === full.h) return { ...r };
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

/**
 * Положение карточки по раскладке — без transform (анимаций появления, сворачивания, FLIP).
 * По нему стоит рамка с панелью управления: getBoundingClientRect посреди анимации давал
 * промежуточную точку, и панель «оставалась» там, где окна уже нет.
 */
export function layoutRect(el) {
    let x = 0;
    let y = 0;
    let n = el;
    while (n) {
        x += n.offsetLeft || 0;
        y += n.offsetTop || 0;
        const op = n.offsetParent;
        // Нет offsetParent — элемент fixed (окно) или корень: отсчёт уже от области просмотра.
        if (!op) break;
        for (let a = n.parentElement; a && a !== op; a = a.parentElement) {
            x -= a.scrollLeft || 0;
            y -= a.scrollTop || 0;
        }
        x += (op.clientLeft || 0) - (op.scrollLeft || 0);
        y += (op.clientTop || 0) - (op.scrollTop || 0);
        n = op;
    }
    return { x, y, w: el.offsetWidth || 0, h: el.offsetHeight || 0 };
}

/**
 * Анимация окна вместе с его рамкой (панель управления и ручки двигаются как одно целое).
 * Ключевые кадры одинаковые: рамка и карточка совпадают по размеру и положению.
 */
function animateWindow(overlay, keyframes, options) {
    const s = state.get(overlay);
    const panel = s?.panel;
    if (!panel?.animate) return null;
    const a = panel.animate(keyframes, options);
    const f = s.frame;
    if (f?.animate && f.isConnected) {
        const fa = f.animate(keyframes, options);
        s.frameAnim?.cancel?.();
        s.frameAnim = fa;
    }
    return a;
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
    // Окно может само назвать свою область прокрутки (data-mw-scroll): её размер в момент
    // открытия ещё не показателен (содержимое строится позже), и без подсказки прокручивалось бы
    // всё окно вместе с шапкой — поверх собственной прокрутки области (две полосы).
    const hinted = panel.querySelector('[data-mw-scroll]');
    if (hinted && !hinted.closest('mw-frame')) best = hinted;
    else panel.querySelectorAll('*').forEach((el) => {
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
        // Направление читаем до пометки: строчная раскладка (боковая панель + рабочая область,
        // как в «Слиянии баз») остаётся строкой — иначе рабочая область уезжала под панель,
        // за край окна, и окно выглядело пустым, без кнопок.
        const rows = [];
        for (let el = best.parentElement; el && el !== panel; el = el.parentElement) {
            const cs = getComputedStyle(el);
            rows.push(/flex/.test(cs.display) && cs.flexDirection.startsWith('row'));
            s.chain.push(el);
        }
        s.chain.forEach((el, i) => {
            el.classList.add('mw-chain');
            if (rows[i]) el.classList.add('mw-chain-row');
        });
        best.classList.add('mw-scroll');
    } else {
        panel.classList.add('mw-selfscroll');
    }
}

function releaseFlexChain(overlay) {
    const s = st(overlay);
    s.chain.forEach((el) => el.classList.remove('mw-chain', 'mw-chain-row'));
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
        const a = fade.animate?.([{ opacity: 1 }, { opacity: 0 }], { duration: motionDuration('base'), easing: EASE });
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
    const before = s.rect ? { ...s.rect } : panel ? rectOfPanel(panel) : null;
    forgetRect(overlay);
    s.snap = null;
    s.preSnapRect = null;
    s.snapFromCenter = false;
    exitFloating(overlay);
    if (panel && before && motionMs(1)) {
        const after = layoutRect(panel);
        syncFrame(overlay, after);
        flipWindow(overlay, before, after, 'slow');
    }
}

function flipWindow(overlay, from, to, duration) {
    if (!from || !to || !to.w || !to.h) return null;
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    const sx = from.w / to.w;
    const sy = from.h / to.h;
    return animateWindow(
        overlay,
        [
            { transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
            { transformOrigin: '0 0', transform: 'none' },
        ],
        { duration: motionDuration(duration), easing: EASE },
    );
}

/** Плавно перевести плавающее окно в новый прямоугольник (рамка с панелью — вместе с ним). */
function animateTo(overlay, rect, duration = 'slow', { remember = true } = {}) {
    const s = st(overlay);
    if (!s.floating || !s.panel) return;
    const from = s.rect;
    const to = clampRect(rect);
    applyRect(overlay, to);
    if (remember) rememberRect(overlay, to);
    if (!motionMs(1) || !s.panel.animate || !from) return;
    animateWindow(
        overlay,
        [
            { left: `${from.x}px`, top: `${from.y}px`, width: `${from.w}px`, height: `${from.h}px` },
            { left: `${to.x}px`, top: `${to.y}px`, width: `${to.w}px`, height: `${to.h}px` },
        ],
        { duration: motionDuration(duration), easing: EASE },
    );
}

/**
 * Нижний слой плавающих окон. Открытое на весь экран окно (не плавающее, например настройки)
 * лежит на своём слое (z-index 90): окно, открытое из него, должно встать выше, а не под ним.
 */
let zBase = Z_BASE;
function stackBase() {
    let base = Z_BASE;
    document.querySelectorAll('div[role="dialog"].is-fullscreen').forEach((o) => {
        if (stack.includes(o) || o.classList.contains('hidden')) return;
        const z = parseInt(getComputedStyle(o).zIndex, 10);
        if (Number.isFinite(z) && z >= base) base = z + 1;
    });
    return base;
}

function restack() {
    stack = stack.filter((o) => o.isConnected);
    zBase = stackBase();
    stack.forEach((o, i) => {
        // important: у некоторых окон слой задан правилом «#id { z-index: … !important }»
        // (корзина поверх полноэкранных настроек) — без этого они висели бы поверх активного окна.
        o.style.setProperty('z-index', String(zBase + i), 'important');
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

/**
 * Сетка окон для рабочей области: сколько колонок и рядов окон удобного размера в неё помещается.
 * Окно приложения шире или выше — помещается больше окон; уже — меньше (не меньше одного).
 */
export function windowGrid(area = workArea({ withDock: true }), size = comfortSize()) {
    const cols = Math.max(1, Math.floor((area.w + SNAP_GAP) / (size.w + SNAP_GAP)));
    const rows = Math.max(1, Math.floor((area.h + ROW_GAP) / (size.h + ROW_GAP)));
    return { cols, rows };
}

/**
 * Удобный для чтения размер окна по текущему шрифту приложения: ширина строки в READ_CHARS
 * знаков текста окна и READ_LINES строк. Шрифт крупнее (настройка «Размер шрифта», масштаб
 * страницы) — окна больше и помещается их меньше; мельче — наоборот. Считается само.
 */
export function comfortSize() {
    if (typeof document === 'undefined' || !document.body) {
        return { w: WINDOW_COMFORT_W, h: WINDOW_COMFORT_H };
    }
    const root = getComputedStyle(document.documentElement).fontSize;
    if (comfortCache && comfortCache.key === root) return comfortCache.size;
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText =
        'position:absolute;left:-9999px;top:0;visibility:hidden;white-space:nowrap;' +
        'font-size:1rem;line-height:1.6;pointer-events:none';
    probe.textContent = READ_SAMPLE;
    document.body.append(probe);
    const rect = probe.getBoundingClientRect();
    probe.remove();
    let size = { w: WINDOW_COMFORT_W, h: WINDOW_COMFORT_H };
    if (rect.width > 0 && rect.height > 0) {
        const charW = rect.width / READ_SAMPLE.length;
        size = {
            w: Math.max(MIN_W, Math.round(charW * READ_CHARS + WINDOW_PAD_X)),
            h: Math.max(MIN_H, Math.round(rect.height * READ_LINES + WINDOW_CHROME_H)),
        };
    }
    comfortCache = { key: root, size };
    return size;
}
let comfortCache = null;

/** Сколько окон одновременно помещается на экране при текущем размере окна приложения. */
export function windowCapacity(area) {
    const { cols, rows } = windowGrid(area);
    return cols * rows;
}

/** Окон больше, чем помещается: самые давние неактивные уходят в док. */
function enforceLimit(keep) {
    if (closingAll) return;
    const list = visibleFloating().filter((o) => !st(o).minimizing);
    const cap = windowCapacity();
    if (list.length <= cap) return;
    const victims = list
        .filter((o) => o !== keep)
        .sort((a, b) => (st(a).lastActive || 0) - (st(b).lastActive || 0));
    const extra = list.length - cap;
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
    // Ячейки сетки окон: когда окон много, новое встаёт в свободную ячейку, а не поверх.
    // Сетка — для нынешнего числа окон (та же, по которой afterShown ограничил размер окна),
    // плюс наибольшая сетка, которая помещается на экране.
    const area = workArea();
    const grids = [gridFor(others.length + 1, area), windowGrid(area)];
    grids.forEach(({ cols, rows }) => {
        for (let r = 0; r < rows; r += 1) {
            for (let c = 0; c < cols; c += 1) {
                candidates.push({
                    x: Math.round(area.x + (c * (area.w + SNAP_GAP)) / cols),
                    y: Math.round(area.y + (r * (area.h + ROW_GAP)) / rows),
                });
            }
        }
    });
    if (front) candidates.push({ x: front.x + 32, y: front.y + 32 });
    // Окно целиком на экране: ячейка у правого/нижнего края не должна выталкивать его за край.
    const maxX = Math.max(area.x, area.x + area.w - w);
    const maxY = Math.max(area.y, area.y + area.h - h);
    candidates.forEach((c) => {
        c.x = Math.min(Math.max(c.x, area.x), maxX);
        c.y = Math.min(Math.max(c.y, area.y), maxY);
    });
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
    // Свободного места нет: новое окно закрыло бы заметную часть других (см. afterShown).
    placeCrowded = bestScore > w * h * 0.25;
    return clampRect({ x: best.x, y: best.y, w, h });
}
let placeCrowded = false;

/** Разложить плавающие окна рядом: два — по половинам экрана, больше — колонками. */
export function tileWindows() {
    const list = visibleFloating().sort((a, b) => (st(a).rect?.x || 0) - (st(b).rect?.x || 0));
    if (!list.length) return;
    if (list.length === 2 && splitCaps().halves) {
        snapTo(list[0], 'left');
        snapTo(list[1], 'right');
        return;
    }
    const area = workArea();
    const n = list.length;
    const { cols, rows } = gridFor(n, area);
    const w = Math.floor((area.w - SNAP_GAP * (cols - 1)) / cols);
    if (w < MIN_W) {
        // Узкий экран: колонки вышли бы уже минимальной ширины — окна встают каскадом.
        const step = 32;
        const cw = Math.max(MIN_W, area.w - step * (n - 1));
        const ch = Math.max(MIN_H, area.h - step * (n - 1));
        list.forEach((o, i) => {
            const s = st(o);
            s.snap = null;
            s.preSnapRect = null;
            animateTo(o, { x: area.x + i * step, y: area.y + i * step, w: cw, h: ch }, 'slow');
            syncBarState(o);
        });
        bringToFront(list[n - 1]);
        return;
    }
    // Сетка: ряды сверху вниз; в неполном последнем ряду окна шире, чтобы не оставалось пустоты.
    const h = Math.floor((area.h - ROW_GAP * (rows - 1)) / rows);
    list.sort((a, b) => {
        const ra = st(a).rect || { x: 0, y: 0 };
        const rb = st(b).rect || { x: 0, y: 0 };
        return Math.round(ra.y / 120) - Math.round(rb.y / 120) || ra.x - rb.x;
    });
    list.forEach((o, i) => {
        const s = st(o);
        const row = Math.floor(i / cols);
        const inRow = Math.min(cols, n - row * cols);
        const col = i - row * cols;
        const cw = Math.floor((area.w - SNAP_GAP * (inRow - 1)) / inRow);
        s.snap = null;
        s.preSnapRect = null;
        animateTo(
            o,
            { x: area.x + col * (cw + SNAP_GAP), y: area.y + row * (h + ROW_GAP), w: cw, h },
            'slow',
        );
        syncBarState(o);
    });
    refreshBars(motionDuration('slow') + 40);
}

/** Сетка для n окон: рядов столько, сколько нужно, колонки — поровну, но не больше, чем помещается. */
function gridFor(n, area = workArea()) {
    const max = windowGrid(area);
    const rows = Math.min(max.rows, Math.max(1, Math.ceil(n / max.cols)));
    const cols = Math.max(1, Math.ceil(n / rows));
    return { cols, rows };
}

// ---------------------------------------------------------------------------
// Прилипание к краям (как Windows Snap / PowerToys FancyZones)
// ---------------------------------------------------------------------------

const SNAP_EDGE = 14; // px от края области просмотра, где начинается зона
const SNAP_CORNER = 96; // высота угловой зоны (четверть экрана)
const SNAP_HOLD_MS = 160; // задержка у края, после которой появляется подсказка
export const SNAP_GAP = 8;
/** Зазор между рядами окон: в нём стоит панель управления нижнего окна (как над верхним рядом). */
export let ROW_GAP = TOP_GAP;

/** Панель над окном задана в rem: место под неё меняется вместе с масштабом интерфейса. */
function syncScale() {
    if (!document.documentElement.style.fontSize) return;
    const root = parseFloat(getComputedStyle(document.documentElement).fontSize);
    if (!(root > 0)) return;
    TOP_GAP = Math.max(28, Math.round((40 * root) / 12.8));
    ROW_GAP = TOP_GAP;
}
export const SNAP_ZONES = Object.freeze(['max', 'left', 'right', 'tl', 'tr', 'bl', 'br']);

/** Рабочая область для развёрнутых и прилипших окон: под панелью управления, над доком. */
function workArea({ withDock = false } = {}) {
    const W = vw();
    const H = vh();
    const dockShown = dock && !dock.hidden;
    const dockH = dockShown ? Math.round(dock.getBoundingClientRect().height) : 0;
    const dockReserve = dockShown || withDock ? (dockH || DOCK_H) + 22 : 0;
    return { x: EDGE, y: TOP_GAP, w: W - EDGE * 2, h: Math.max(MIN_H, H - TOP_GAP - EDGE - dockReserve) };
}

/**
 * Развёрнутое окно: от края до края и до низа экрана (или до дока), сверху — ровно столько,
 * сколько нужно панели управления окном (кнопки над окном, .mw-bar: 28px + отступ).
 */
const MAX_TOP = 36;
function maxRect() {
    const W = vw();
    const H = vh();
    const dockShown = dock && !dock.hidden;
    const dockH = dockShown ? Math.round(dock.getBoundingClientRect().height) : 0;
    const dockReserve = dockShown ? (dockH || DOCK_H) + 22 : 0;
    return { x: 0, y: MAX_TOP, w: W, h: Math.max(MIN_H, H - MAX_TOP - dockReserve) };
}

/** Прямоугольник зоны прилипания. Без явной области «развернуть» — на весь экран без зазоров. */
export function zoneRect(zone, area) {
    if (!area) {
        if (zone === 'max') return maxRect();
        area = workArea();
    }
    const halfW = Math.floor((area.w - SNAP_GAP) / 2);
    const halfH = Math.floor((area.h - ROW_GAP) / 2);
    const right = area.x + area.w - halfW;
    const bottom = area.y + area.h - halfH;
    switch (zone) {
        case 'left':
            return { x: area.x, y: area.y, w: halfW, h: area.h };
        case 'right':
            return { x: right, y: area.y, w: halfW, h: area.h };
        case 'tl':
            return { x: area.x, y: area.y, w: halfW, h: halfH };
        case 'tr':
            return { x: right, y: area.y, w: halfW, h: halfH };
        case 'bl':
            return { x: area.x, y: bottom, w: halfW, h: halfH };
        case 'br':
            return { x: right, y: bottom, w: halfW, h: halfH };
        default:
            return { ...area };
    }
}

/** Зона под указателем: верхний край — развернуть, боковые — половина, углы — четверть. */
export function zoneAt(x, y, W = vw(), H = vh()) {
    const left = x <= SNAP_EDGE;
    const right = x >= W - SNAP_EDGE;
    if (left || right) {
        const side = left ? 'l' : 'r';
        if (y <= SNAP_CORNER) return `t${side}`;
        if (y >= H - SNAP_CORNER) return `b${side}`;
        return left ? 'left' : 'right';
    }
    if (y <= SNAP_EDGE) return 'max';
    return null;
}

/** Прилепить окно к зоне (с анимацией). Прежний размер запоминается для «Вернуть». */
export function snapTo(overlay, zone, { pre, assist = false } = {}) {
    if (!canWindow(overlay) || !isVisible(overlay) || !SNAP_ZONES.includes(zone)) return false;
    const s = st(overlay);
    s.panel = s.panel || findPanel(overlay);
    if (!s.panel) return false;
    if (!s.snap) s.snapFromCenter = !s.floating && !pre;
    if (!s.floating) enterFloating(overlay, layoutRect(s.panel));
    if (!s.snap) s.preSnapRect = pre ? { ...pre } : { ...s.rect };
    s.snap = zone;
    animateTo(overlay, zoneRect(zone), 'slow', { remember: false });
    syncBarState(overlay);
    refreshBars(motionDuration('slow') + 40);
    if (assist && (zone === 'left' || zone === 'right')) snapAssist(overlay, zone);
    bringToFront(overlay);
    return true;
}

/** Вернуть прилипшему/развёрнутому окну прежний размер и место. */
export function unsnap(overlay) {
    const s = state.get(overlay);
    if (!s?.floating || !s.snap) return false;
    const pre = s.preSnapRect;
    const toCenter = s.snapFromCenter && visibleFloating().every((o) => o === overlay);
    s.snap = null;
    s.preSnapRect = null;
    s.snapFromCenter = false;
    if (toCenter) {
        // Окно разворачивали из центра — и возвращается оно туда же, обычным окном по центру.
        centerModal(overlay);
        syncBarState(overlay);
        return true;
    }
    if (pre) animateTo(overlay, pre, 'slow');
    syncBarState(overlay);
    return true;
}

/** Хватает ли ширины (и высоты) рабочей области, чтобы делить экран на половины и четверти. */
function splitCaps(area = workArea()) {
    return {
        halves: area.w >= MIN_W * 2 + SNAP_GAP,
        quarters: area.w >= MIN_W * 2 + SNAP_GAP && area.h >= MIN_H * 2 + ROW_GAP,
    };
}

/** Зона с учётом размера экрана: на узком — без половин, на низком — четверти становятся половинами. */
function fitZone(zone, caps = splitCaps()) {
    if (!zone || zone === 'max') return zone;
    if (!caps.halves) return null;
    if (zone.length === 2 && !caps.quarters) return zone.endsWith('l') ? 'left' : 'right';
    return zone;
}

export function toggleMaximize(overlay) {
    const s = st(overlay);
    if (s.floating && s.snap === 'max') return unsnap(overlay);
    return snapTo(overlay, 'max');
}

/**
 * Многооконный режим: окно прилипло к половине экрана — второе (последнее активное) окно
 * встаёт в свободную половину, как «Snap Assist» в Windows.
 */
function snapAssist(overlay, zone) {
    const other = zone === 'left' ? 'right' : 'left';
    if (!splitCaps().halves) return;
    const rest = visibleFloating().filter((o) => o !== overlay);
    if (!rest.length || rest.some((o) => st(o).snap === other)) return;
    const partner = rest.sort((a, b) => (st(b).lastActive || 0) - (st(a).lastActive || 0))[0];
    snapTo(partner, other);
}

/** Свободная половина экрана, если одна уже занята прилипшим окном. */
function freeHalf(exclude) {
    if (!splitCaps().halves) return null;
    const snaps = visibleFloating()
        .filter((o) => o !== exclude)
        .map((o) => st(o).snap);
    if (snaps.includes('left') && !snaps.includes('right')) return 'right';
    if (snaps.includes('right') && !snaps.includes('left')) return 'left';
    return null;
}

/** После изменения размеров экрана или появления дока прилипшие окна подстраиваются под зону. */
function refitSnapped(animate = false) {
    visibleFloating().forEach((o) => {
        const s = st(o);
        if (!s.snap) return;
        const r = zoneRect(s.snap);
        if (animate) animateTo(o, r, 'base', { remember: false });
        else applyRect(o, clampRect(r));
    });
}

let preview = null;

function showSnapPreview(zone, fromRect, z) {
    const to = zoneRect(zone);
    if (!preview || !preview.isConnected) {
        preview = document.createElement('div');
        preview.className = 'mw-snap-preview';
        preview.setAttribute('aria-hidden', 'true');
        document.body.append(preview);
        preview._rect = fromRect;
    }
    const from = preview._rect || fromRect;
    preview.dataset.zone = zone;
    preview.style.zIndex = String(z);
    preview.style.left = `${to.x}px`;
    preview.style.top = `${to.y}px`;
    preview.style.width = `${to.w}px`;
    preview.style.height = `${to.h}px`;
    preview.classList.add('is-on');
    if (preview.animate && motionMs(1) && from) {
        preview.getAnimations().forEach((a) => a.cancel());
        preview.animate(
            [
                {
                    left: `${from.x}px`,
                    top: `${from.y}px`,
                    width: `${from.w}px`,
                    height: `${from.h}px`,
                    opacity: preview._shown ? 1 : 0,
                },
                { left: `${to.x}px`, top: `${to.y}px`, width: `${to.w}px`, height: `${to.h}px`, opacity: 1 },
            ],
            { duration: motionDuration('base'), easing: EASE },
        );
    }
    preview._rect = to;
    preview._shown = true;
}

function hideSnapPreview() {
    const p = preview;
    preview = null;
    if (!p) return;
    const done = () => p.remove();
    if (p.animate && motionMs(1) && p._shown) {
        p.getAnimations().forEach((a) => a.cancel());
        const a = p.animate([{ opacity: 1 }, { opacity: 0 }], { duration: motionDuration('fast'), easing: EASE_IN });
        a.onfinish = done;
        setTimeout(done, 400);
    } else done();
}

/** Во время перетаскивания: зона под указателем, подсказка — после короткой задержки у края. */
function trackSnapZone(g, x, y) {
    const zone = fitZone(zoneAt(x, y));
    if (zone === g.zone) return;
    g.zone = zone;
    g.zoneReady = false;
    clearTimeout(g.zoneTimer);
    if (!zone) {
        hideSnapPreview();
        return;
    }
    const arm = () => {
        if (gesture !== g || g.zone !== zone) return;
        g.zoneReady = true;
        const z = zBase + stack.length + 1;
        g.overlay.style.setProperty('z-index', String(z + 1), 'important');
        showSnapPreview(zone, st(g.overlay).rect, z);
    };
    if (preview) arm();
    else g.zoneTimer = setTimeout(arm, SNAP_HOLD_MS);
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

const HEADER_MAX_SEL = 'button[id^="toggleFullscreen"]';

/** Собственная кнопка окна «Развернуть на весь экран» в его шапке (если есть). */
function headerMaxButton(overlay) {
    const panel = state.get(overlay)?.panel || findPanel(overlay);
    return panel ? panel.querySelector(HEADER_MAX_SEL) : null;
}

/**
 * Кнопка «На весь экран» в шапке окна на компьютере разворачивает окно так же, как прилипание
 * к верхнему краю и двойной щелчок по шапке: в рабочую область, с анимацией и возвратом
 * прежнего размера. Прежний полноэкранный режим остаётся для телефонов.
 */
function onHeaderMaxClick(e) {
    const btn = e.target?.closest?.(HEADER_MAX_SEL);
    if (!btn) return;
    const overlay = btn.closest('div[role="dialog"].fixed.inset-0');
    if (!overlay || !state.has(overlay) || !isWindowableOverlay(overlay) || !canWindow(overlay)) return;
    // Окно уже в старом полноэкранном режиме — выходим из него штатным обработчиком.
    if (overlay.classList.contains('is-fullscreen')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    toggleMaximize(overlay);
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

    // Отдельная «ручка» не нужна: окно перетаскивается за шапку. С клавиатуры — стрелки
    // (сдвиг) и Shift+стрелки (размер), пока фокус на панели управления.
    bar.addEventListener('keydown', (e) => onGripKey(e, overlay));

    const detach = button('mw-detach', 'fa-up-right-from-square', 'Открепить окно — можно работать с приложением рядом', () =>
        toggleCenter(overlay),
    );
    const copy = button('mw-copy', 'fa-clone', 'Копия рядом — закрепить содержимое в отдельном окне', () =>
        cloneModalWindow(overlay),
    );
    const max = button('mw-max', 'fa-expand', 'Развернуть на весь экран', () => toggleMaximize(overlay));
    const min = button('mw-min', 'fa-minus', 'Свернуть в док', () => minimizeModal(overlay));
    bar.append(detach, copy, max, min);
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
    // Окно-инструмент (data-mw-float, например помощник) всегда плавающее: модального режима
    // «по центру» у него нет — кнопка не нужна.
    if (detach) detach.hidden = overlay.hasAttribute('data-mw-float');
    const copy = s.bar.querySelector('.mw-copy');
    if (copy) copy.hidden = !INFO_IDS.has(overlay.id);
    const on = !!(s.floating && s.snap === 'max');
    const label = on ? 'Вернуть прежний размер окна' : 'Развернуть на весь экран';
    const setMax = (b) => {
        b.title = label;
        b.setAttribute('aria-label', label);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        const i = b.querySelector('i');
        if (i) {
            i.classList.toggle('fa-compress', on);
            i.classList.toggle('fa-expand', !on);
        }
    };
    // У окна своя кнопка «На весь экран» в шапке (рядом с «Закрыть», как в Windows) — она и
    // разворачивает окно; вторая такая же кнопка на панели сверху не нужна.
    const own = headerMaxButton(overlay);
    // Кнопка в шапке есть в разметке, но скрыта (например, в «Машинном отделении») — тогда
    // разворачивает кнопка на панели, иначе развернуть окно было бы нечем.
    const ownShown =
        !!own &&
        !own.hidden &&
        !own.classList.contains('hidden') &&
        (!isVisible(overlay) || own.getClientRects().length > 0);
    const ownActive = ownShown && canWindow(overlay) && !overlay.classList.contains('is-fullscreen');
    if (ownActive) setMax(own);
    const max = s.bar.querySelector('.mw-max');
    if (max) {
        setMax(max);
        max.hidden = ownActive;
    }
    overlay.classList.toggle('mw-snapped', !!(s.floating && s.snap));
    overlay.dataset.mwSnap = s.floating && s.snap ? s.snap : '';
}

function syncFrame(overlay, rect) {
    const s = state.get(overlay);
    if (!s?.frame || !s.panel) return;
    const r = rect || (s.floating && s.rect ? s.rect : layoutRect(s.panel));
    const f = s.frame;
    f.style.left = `${r.x}px`;
    f.style.top = `${r.y}px`;
    f.style.width = `${r.w}px`;
    f.style.height = `${r.h}px`;
    f.classList.toggle('mw-bar-inside', r.y < 34 || barCovered(overlay, r));
}

/** Над окном вплотную другое окно (сетка, половины) — панель управления переносится внутрь. */
function barCovered(overlay, r) {
    if (!isFloating(overlay)) return false;
    const spot = { x: r.x + r.w / 2 - 70, y: r.y - 34, w: 140, h: 30 };
    return visibleFloating().some((o) => {
        if (o === overlay) return false;
        const q = st(o).rect;
        return (
            q &&
            q.x < spot.x + spot.w &&
            q.x + q.w > spot.x &&
            q.y < spot.y + spot.h &&
            q.y + q.h > spot.y
        );
    });
}

/** Пересчитать место панелей у всех окон (после раскладки, прилипания, закрытия). */
function refreshBars(delay = 0) {
    const run = () => visibleFloating().forEach((o) => syncFrame(o));
    if (delay) setTimeout(run, delay);
    else run();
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

function viewportSnapshot() {
    const de = document.documentElement;
    return {
        w: de.clientWidth || window.innerWidth || 1280,
        h: de.clientHeight || window.innerHeight || 800,
    };
}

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
        vp: viewportSnapshot(),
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
        vp: viewportSnapshot(),
    };
    bringToFront(overlay);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp, { once: true });
    window.addEventListener('pointercancel', onPointerUp, { once: true });
}

let rafPending = false;
let lastMove = null;

/** Прозрачный слой поверх страницы на время жеста: курсор жеста и никакого наведения под окном. */
let gestureShield = null;
function showGestureShield(g) {
    if (typeof document === 'undefined' || !document.body) return;
    if (!gestureShield) {
        gestureShield = document.createElement('div');
        gestureShield.className = 'mw-gesture-shield';
        gestureShield.setAttribute('aria-hidden', 'true');
    }
    const cursor = g.kind === 'resize' ? `${RESIZE_CURSORS[g.dir] || 'default'}` : '';
    gestureShield.dataset.kind = g.kind;
    if (cursor) gestureShield.style.setProperty('--mw-gesture-cursor', cursor);
    else gestureShield.style.removeProperty('--mw-gesture-cursor');
    if (!gestureShield.isConnected) document.body.appendChild(gestureShield);
}
function hideGestureShield() {
    gestureShield?.remove();
}
const RESIZE_CURSORS = {
    n: 'ns-resize',
    s: 'ns-resize',
    e: 'ew-resize',
    w: 'ew-resize',
    ne: 'nesw-resize',
    sw: 'nesw-resize',
    nw: 'nwse-resize',
    se: 'nwse-resize',
};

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
            showGestureShield(g);
            if (!isFloating(g.overlay)) enterFloating(g.overlay, g.startRect);
            const s = st(g.overlay);
            if (s.snap) {
                if (g.kind === 'drag') {
                    // Как в Windows: прилипшее окно, которое потянули, возвращает прежний размер
                    // и остаётся «под пальцем» в той же доле ширины.
                    const r0 = g.startRect;
                    const pre = s.preSnapRect || { w: Math.min(r0.w, 720), h: Math.min(r0.h, 560) };
                    const ratio = r0.w ? (g.startX - r0.x) / r0.w : 0.5;
                    g.startRect = { x: g.startX - ratio * pre.w, y: r0.y, w: pre.w, h: pre.h };
                }
                s.snap = null;
                s.preSnapRect = null;
                s.snapFromCenter = false;
                syncBarState(g.overlay);
            }
        }
        const r0 = g.startRect;
        let r;
        if (g.kind === 'drag') {
            r = { x: r0.x + dx, y: r0.y + dy, w: r0.w, h: r0.h };
            r = snap(r);
            trackSnapZone(g, lastMove.clientX, lastMove.clientY);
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
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
    const g = gesture;
    gesture = null;
    lastMove = null;
    document.documentElement.classList.remove('mw-dragging', 'mw-resizing');
    hideGestureShield();
    if (!g) return;
    clearTimeout(g.zoneTimer);
    const zone = g.zone && g.zoneReady ? g.zone : null;
    hideSnapPreview();
    restack();
    if (zone && isFloating(g.overlay)) {
        snapTo(g.overlay, zone, { pre: g.startRect, assist: true });
    } else if (g.moved && isFloating(g.overlay)) rememberRect(g.overlay, st(g.overlay).rect);
    refreshBars(motionDuration('slow') + 40);
    scheduleScrollGuard();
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
    // Как у окон Windows: двойной щелчок по шапке — развернуть / вернуть прежний размер.
    toggleMaximize(overlay);
}

// ---------------------------------------------------------------------------
// Клавиатура: Alt+Shift+стрелки — как Win+стрелки в Windows
// ---------------------------------------------------------------------------

/** Следующая зона для Alt+Shift+стрелки (null — свернуть/вернуть размер, undefined — ничего). */
export function nextZoneForKey(current, key) {
    const z = current || null;
    switch (key) {
        case 'ArrowUp':
            return { left: 'tl', right: 'tr', bl: 'left', br: 'right', max: undefined }[z] ?? 'max';
        case 'ArrowDown':
            if (!z) return 'minimize';
            return { max: null, tl: 'left', tr: 'right', left: 'bl', right: 'br' }[z];
        case 'ArrowLeft':
            if (z === 'right') return null;
            return { tr: 'tl', br: 'bl', tl: undefined, bl: undefined, left: undefined }[z] ?? 'left';
        case 'ArrowRight':
            if (z === 'left') return null;
            return { tl: 'tr', bl: 'br', tr: undefined, br: undefined, right: undefined }[z] ?? 'right';
        default:
            return undefined;
    }
}

/** Активное окно: верхнее плавающее или последнее, с которым работали. */
function activeWindow() {
    const list = windowsOnScreen();
    if (!list.length) return null;
    return list.sort((a, b) => (st(b).lastActive || 0) - (st(a).lastActive || 0))[0];
}

/** Что сделать с активным окном по Alt+Shift+стрелке; null — сочетание сейчас не к месту. */
function windowKeyTarget(e) {
    // В полях ввода Alt+Shift+стрелки выделяют текст (macOS) — не мешаем.
    if (e.target?.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) return null;
    const overlay = activeWindow();
    if (!overlay || overlay.classList.contains('is-fullscreen')) return null;
    const s = st(overlay);
    const next = nextZoneForKey(s.floating ? s.snap : null, e.key);
    return next === undefined ? null : { overlay, next };
}

function onWindowHotkey(e) {
    const { overlay, next } = windowKeyTarget(e);
    if (next === 'minimize') minimizeModal(overlay);
    else if (next === null) unsnap(overlay);
    else {
        const zone = fitZone(next);
        if (zone) snapTo(overlay, zone);
    }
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
        button('mw-min-all', 'fa-window-minimize', 'Свернуть все окна в док', () => minimizeAll()),
        button('mw-restore-all', 'fa-window-restore', 'Вернуть окна из дока', () => restoreAll()),
        button('mw-close-all', 'fa-xmark', 'Закрыть все окна', () => closeAllHandler()),
    );
    dock.append(chips, tools);
    document.body.append(dock);
    return dock;
}

/** Окна на экране (плавающие и обычное центрированное), которыми управляет оконный режим. */
function windowsOnScreen() {
    return Array.from(state.keys()).filter(
        (o) => isVisible(o) && !isDocked(o) && !state.get(o).minimizing && canWindow(o),
    );
}

/**
 * Взять под управление окно-инструмент, которое модуль показывает сам (помощник): снять
 * data-mw-off и настроить как только что показанное — плавающее окно с панелью управления,
 * прилипанием, слоями и сворачиванием в док. rect — где встать (иначе запомненное место).
 */
export function adoptWindow(overlay, rect) {
    if (!isDialogOverlay(overlay)) return false;
    overlay.removeAttribute('data-mw-off');
    const s = st(overlay);
    if (rect) rememberRect(overlay, rect);
    s.shownHandled = false;
    if (!isVisible(overlay)) return false;
    afterShown(overlay);
    return isFloating(overlay);
}

/**
 * Отпустить окно-инструмент (помощник закрепили справа): место запоминается, рамка с панелью
 * управления и ярлык в доке убираются, дальше окном управляет сам модуль (data-mw-off).
 */
export function releaseWindow(overlay) {
    if (!overlay) return;
    const s = state.get(overlay);
    if (s) {
        if (s.chip) removeChip(overlay, false);
        delete overlay.dataset.mwDocked;
        if (s.floating) {
            rememberRect(overlay, s.snap && s.preSnapRect ? s.preSnapRect : s.rect);
            s.snap = null;
            s.preSnapRect = null;
            exitFloating(overlay);
        }
        s.frame?.remove();
        s.frame = null;
        s.bar = null;
        s.shownHandled = false;
    }
    overlay.querySelectorAll('.mw-drag-header').forEach((el) => el.classList.remove('mw-drag-header'));
    overlay.setAttribute('data-mw-off', '');
    syncDockUi();
    syncFreeScroll();
    scheduleScrollGuard();
}

/** Поставить плавающее окно в прямоугольник (перетаскивание, начатое вне движка). */
export function placeWindow(overlay, rect, { remember = false } = {}) {
    const s = state.get(overlay);
    if (!s?.floating) return false;
    s.snap = null;
    s.preSnapRect = null;
    applyRect(overlay, clampRect(rect));
    if (remember) rememberRect(overlay, s.rect);
    syncBarState(overlay);
    return true;
}

/** Свернуть все окна в док. */
export function minimizeAll() {
    const list = [
        ...windowsOnScreen().map((o) => () => minimizeModal(o)),
        ...externalOnScreen().map((id) => () => minimizeExternal(id)),
    ];
    list.forEach((fn, i) => {
        if (i === 0) fn();
        else setTimeout(fn, motionMs(60) * i);
    });
}

/**
 * Вернуть окна из дока: последние свёрнутые, сколько поместится на экране, — иначе окна тут же уходили бы обратно в док по очереди.
 */
export function restoreAll() {
    const free = Math.max(1, windowCapacity() - windowsOnScreen().length);
    const chips = dock ? Array.from(dock.querySelectorAll('.mw-dock-chips > .mw-chip')) : [];
    const owners = Array.from(state.keys());
    const docked = chips
        .map((ch) => {
            if (ch.dataset.ext) return () => restoreExternal(ch.dataset.ext);
            const o = owners.find((x) => state.get(x)?.chip === ch);
            return o ? () => restoreModal(o) : null;
        })
        .filter(Boolean);
    const list = docked.slice(-free);
    list.forEach((fn, i) => {
        if (i === 0) fn();
        else setTimeout(fn, motionMs(90) * i);
    });
}

/**
 * Закрыть все окна (и свёрнутые тоже) их штатными кнопками закрытия — проверки окон
 * («есть несохранённые изменения») срабатывают как обычно.
 */
let closingAll = false;
/** Кнопка в доке делает то же, что Esc (js/ui/close-windows.js). */
let closeAllHandler = () => closeAllWindows();

export function setCloseAllHandler(fn) {
    closeAllHandler = fn;
}

/**
 * Окна движка для закрытия с клавиатуры. close есть у тех, кого закрывает только движок: копий,
 * свёрнутых и ярлыков дока; pinned — закреплённая панель.
 * @returns {{el: HTMLElement, close?: () => void, docked?: boolean, pinned?: boolean}[]}
 */
export function getManagedWindows() {
    const out = getDockedOverlays().map((o) => ({
        el: o,
        docked: true,
        close: () => {
            closingAll = true;
            try {
                closeDocked(o);
            } finally {
                closingAll = false;
            }
        },
    }));
    for (const o of state.keys()) {
        if (!o.isConnected || isDocked(o) || !isVisible(o)) continue;
        if (state.get(o).closing) continue;
        if (o.hasAttribute('data-mw-clone')) out.push({ el: o, close: () => closeCloneWindow(o) });
    }
    for (const [id, x] of external) {
        const el = x.opts.element();
        if (x.chip) out.push({ el, docked: true, close: () => closeExternal(id) });
        else if (el && x.opts.isOpen()) out.push({ el, pinned: true });
    }
    return out;
}

export function closeAllWindows() {
    const list = [...windowsOnScreen(), ...getDockedOverlays()];
    // Пока закрываем, окна из дока на миг разворачиваются — «лишние» при этом не должны
    // уходить обратно в док, иначе часть окон оставалась свёрнутой.
    // Окна, которые прямо сейчас улетают в док, закрываем, когда они долетят.
    const flying = Array.from(state.keys()).filter((o) => state.get(o)?.minimizing);
    closingAll = true;
    try {
        closeEach(list);
        for (const [id, x] of external) if (x.chip || x.opts.isOpen()) closeExternal(id);
    } finally {
        closingAll = false;
    }
    if (flying.length) {
        setTimeout(() => {
            closingAll = true;
            try {
                closeEach(flying.filter((o) => o.isConnected && isDocked(o)));
            } finally {
                closingAll = false;
            }
        }, motionMs(420) + 60);
    }
    scheduleScrollGuard();
}

function closeEach(list) {
    list.forEach((o) => {
        if (!o.isConnected) return;
        if (isDocked(o)) {
            closeDocked(o);
            return;
        }
        if (o.hasAttribute('data-mw-clone')) {
            closeCloneWindow(o);
            return;
        }
        const btn = findCloseButton(o);
        if (btn) btn.click();
        else o.classList.add('hidden');
    });
    scheduleScrollGuard();
}

function syncDockUi() {
    const d = ensureDock();
    const chips = d.querySelector('.mw-dock-chips');
    const chipCount = chips.children.length;
    const hasChips = chipCount > 0;
    const floatingCount = visibleFloating().length;
    const onScreen = windowsOnScreen().length + externalOnScreen().length;
    const total = onScreen + chipCount;
    // Открытый помощник — панель рядом с работой, а не второе окно: сам по себе он многооконный
    // режим не включает, иначе док появлялся бы при каждой модалке.
    const windows =
        windowsOnScreen().filter((o) => !o.hasAttribute('data-mw-tool')).length + chipCount;
    const tools = d.querySelector('.mw-dock-tools');
    tools.hidden = windows < 2;
    tools.querySelector('.mw-tile').hidden = floatingCount < 2;
    tools.querySelector('.mw-min-all').hidden = onScreen < 1;
    tools.querySelector('.mw-restore-all').hidden = chipCount < 2 || onScreen >= windowCapacity();
    const closeAll = tools.querySelector('.mw-close-all');
    closeAll.hidden = total < 2;
    const closeLabel = `Закрыть все окна (${total})`;
    closeAll.title = closeLabel;
    closeAll.setAttribute('aria-label', closeLabel);
    const show = hasChips || windows >= 2;
    const wasHidden = d.hidden;
    if (show && d.hidden) {
        d.hidden = false;
        if (motionMs(1) && d.animate)
            d.animate(
                [
                    { opacity: 0, transform: 'translate(-50%, 16px) scale(0.96)' },
                    { opacity: 1, transform: 'translate(-50%, 0) scale(1)' },
                ],
                { duration: motionDuration('base'), easing: motionEasing('emphasized') },
            );
    } else if (!show && !d.hidden) {
        d.hidden = true;
    }
    d.classList.toggle('mw-dock--tools-only', !hasChips);
    // Несколько окон на экране — активное подсвечивается, чтобы было видно, куда идёт ввод.
    document.body.classList.toggle('mw-multi', floatingCount >= 2);
    // Док появился или исчез — прилипшие окна подстраиваются, чтобы он не закрывал их низ.
    if (wasHidden !== d.hidden) refitSnapped(true);
}

function makeChip(overlay) {
    const isClone = overlay.hasAttribute('data-mw-clone');
    return buildChip({
        id: overlay.id || '',
        title: titleOf(overlay),
        icon: iconOf(overlay),
        kicker: isClone ? 'Копия' : 'Окно',
        suffix: isClone ? ' (копия)' : '',
        onRestore: () => restoreModal(overlay),
        onClose: () => closeDocked(overlay),
    });
}

/** Ярлык окна в доке: «окошко» со значком, подпись и кнопка закрытия. */
function buildChip({ id, title, icon, kicker, suffix = '', onRestore, onClose }) {
    const chip = document.createElement('div');
    chip.className = 'mw-chip';
    chip.dataset.for = id;
    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'mw-chip-main';
    main.title = `Показать окно «${title}»${suffix}`;
    main.setAttribute('aria-label', main.title);
    main.innerHTML = `<span class="mw-chip-win" aria-hidden="true"><span class="mw-chip-dots"><i></i><i></i><i></i></span><i class="fas ${icon}"></i></span><span class="mw-chip-text"><span class="mw-chip-kicker"></span><span class="mw-chip-title"></span></span>`;
    main.querySelector('.mw-chip-kicker').textContent = kicker;
    main.querySelector('.mw-chip-title').textContent = title;
    main.addEventListener('click', onRestore);
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'mw-chip-close';
    close.title = `Закрыть окно «${title}»`;
    close.setAttribute('aria-label', `Закрыть окно «${title}»`);
    close.innerHTML = '<i class="fas fa-xmark" aria-hidden="true"></i>';
    close.addEventListener('click', (e) => {
        e.stopPropagation();
        onClose();
    });
    chip.append(main, close);
    return chip;
}

/** Убрать ярлык из дока (с короткой анимацией). */
function dropChip(chip, animate = true) {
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
            { duration: motionDuration('fast'), easing: EASE_IN },
        ).onfinish = done;
    } else done();
}

/** Короткий «отклик» ярлыка, когда окно в него долетело. */
function pulseChip(chip) {
    if (chip.animate && motionMs(1))
        chip.animate(
            [{ transform: 'scale(1)' }, { transform: 'scale(1.06)' }, { transform: 'scale(1)' }],
            { duration: motionDuration('base'), easing: motionEasing('spring') },
        );
}

// ---------------------------------------------------------------------------
// Внешние окна: панели вне модальных оверлеев (например, помощник новичка) в общем доке
// ---------------------------------------------------------------------------

/** id → { opts, chip } */
const external = new Map();

/**
 * Подключить к доку окно, которое не является модальным оверлеем.
 * @param {string} id
 * @param {{ title:string, icon?:string, kicker?:string, element:()=>HTMLElement|null,
 *   isOpen:()=>boolean, show:()=>void, hide:()=>void, close?:()=>void }} opts
 *   show/hide — показать и спрятать окно без потери состояния; close — закрыть насовсем.
 */
export function registerDockWindow(id, opts) {
    external.set(id, { opts, chip: external.get(id)?.chip || null });
    return {
        minimize: () => minimizeExternal(id),
        restore: () => restoreExternal(id),
        isDocked: () => !!external.get(id)?.chip,
        /** Окно открыли другим путём (кнопкой) — ярлык в доке больше не нужен. */
        forget: () => {
            const x = external.get(id);
            if (x?.chip) {
                const chip = x.chip;
                x.chip = null;
                dropChip(chip);
            }
        },
        sync: () => syncDockUi(),
    };
}

/** Внешние окна на экране (не свёрнутые). */
function externalOnScreen() {
    return [...external].filter(([, x]) => !x.chip && x.opts.isOpen()).map(([id]) => id);
}

/** Свернуть внешнее окно в док: оно «улетает» в ярлык и прячется, состояние сохраняется. */
export function minimizeExternal(id) {
    const x = external.get(id);
    if (!x || x.chip || !x.opts.isOpen()) return false;
    const el = x.opts.element();
    const d = ensureDock();
    const chip = buildChip({
        id,
        title: x.opts.title,
        icon: x.opts.icon || 'fa-window-maximize',
        kicker: x.opts.kicker || 'Окно',
        onRestore: () => restoreExternal(id),
        onClose: () => closeExternal(id),
    });
    chip.dataset.ext = id;
    d.querySelector('.mw-dock-chips').append(chip);
    x.chip = chip;
    syncDockUi();
    const from = el?.getBoundingClientRect();
    const cr = chip.getBoundingClientRect();
    const finish = () => {
        x.minimizing = false;
        x.opts.hide();
        el?.getAnimations?.().forEach((a) => a.cancel());
        syncDockUi();
        pulseChip(chip);
    };
    if (motionMs(1) && el?.animate && from?.width && from?.height) {
        x.minimizing = true;
        el.animate(
            [
                { transformOrigin: '0 0', transform: 'none', opacity: 1 },
                {
                    transformOrigin: '0 0',
                    transform: `translate(${cr.left - from.left}px, ${cr.top - from.top}px) scale(${cr.width / from.width}, ${cr.height / from.height})`,
                    opacity: 0,
                },
            ],
            { duration: motionDuration('slow'), easing: EASE_IN, fill: 'forwards' },
        ).onfinish = finish;
    } else finish();
    return true;
}

/** Развернуть внешнее окно из дока на прежнее место. */
export function restoreExternal(id) {
    const x = external.get(id);
    if (!x?.chip) return false;
    const chip = x.chip;
    const cr = chip.getBoundingClientRect();
    x.chip = null;
    x.opts.show();
    dropChip(chip);
    const el = x.opts.element();
    const to = el?.getBoundingClientRect();
    if (motionMs(1) && el?.animate && to?.width && to?.height && cr.width) {
        el.animate(
            [
                {
                    transformOrigin: '0 0',
                    transform: `translate(${cr.left - to.left}px, ${cr.top - to.top}px) scale(${cr.width / to.width}, ${cr.height / to.height})`,
                    opacity: 0,
                },
                { transformOrigin: '0 0', transform: 'none', opacity: 1 },
            ],
            { duration: motionDuration('slow'), easing: motionEasing('emphasized') },
        );
    }
    syncDockUi();
    return true;
}

/** Закрыть внешнее окно (и свёрнутое тоже). */
function closeExternal(id) {
    const x = external.get(id);
    if (!x) return;
    if (x.chip) {
        const chip = x.chip;
        x.chip = null;
        dropChip(chip);
    }
    (x.opts.close || x.opts.hide)();
    syncDockUi();
}

function removeChip(overlay, animate = true) {
    const s = state.get(overlay);
    const chip = s?.chip;
    if (!chip) return;
    s.chip = null;
    dropChip(chip, animate);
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
    const from = s.floating && s.rect ? { ...s.rect } : layoutRect(s.panel);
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
        s.frame?.getAnimations?.().forEach((a) => a.cancel());
        overlay.getAnimations?.().forEach((a) => a.cancel());
        s.minimizing = false;
        scheduleScrollGuard();
        syncDockUi();
        syncFreeScroll();
        pulseChip(chip);
    };
    if (motionMs(1) && s.panel.animate && from.w && from.h) {
        const dx = cr.left - from.x;
        const dy = cr.top - from.y;
        s.minimizing = true;
        const a = animateWindow(
            overlay,
            [
                { transformOrigin: '0 0', transform: 'none', opacity: 1 },
                {
                    transformOrigin: '0 0',
                    transform: `translate(${dx}px, ${dy}px) scale(${cr.width / from.w}, ${cr.height / from.h})`,
                    opacity: 0,
                },
            ],
            { duration: motionDuration('slow'), easing: EASE_IN, fill: 'forwards' },
        );
        if (!s.floating && overlay.animate) {
            overlay.animate([{ opacity: 1 }, { opacity: 0 }], {
                duration: motionDuration('slow'),
                easing: EASE_IN,
                fill: 'forwards',
            });
        }
        a.onfinish = finish;
    } else finish();
    if (reason === 'limit') {
        announce(
            `Окно «${titleOf(overlay)}» свёрнуто в док: на экране помещается не больше ${windowCapacity()} окон, удобных для чтения.`,
        );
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
        const to = s.floating && s.rect ? { ...s.rect } : layoutRect(panel);
        syncFrame(overlay, to);
        if (to.w && to.h) {
            animateWindow(
                overlay,
                [
                    {
                        transformOrigin: '0 0',
                        transform: `translate(${chipRect.left - to.x}px, ${chipRect.top - to.y}px) scale(${chipRect.width / to.w}, ${chipRect.height / to.h})`,
                        opacity: 0,
                    },
                    { transformOrigin: '0 0', transform: 'none', opacity: 1 },
                ],
                { duration: motionDuration('slow'), easing: motionEasing('emphasized') },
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
    hideUnseen(overlay);
    scheduleScrollGuard();
}

/**
 * Свёрнутое окно на экране не было: закрываясь, оно не должно мелькнуть. Осталось открытым
 * (спросило о несохранённом) — показываем как обычно.
 */
function hideUnseen(overlay) {
    if (overlay.classList.contains('hidden')) {
        overlay.classList.add('modal-gone');
        return;
    }
    // closeAnimatedModal (js/utils/modal.js) скроет окно, когда закончит переход.
    if (!overlay._animatedModalCloseOnTransitionEnd) return;
    overlay.classList.add('mw-unseen');
    setTimeout(() => overlay.classList.remove('mw-unseen'), motionDuration('slow') + 700);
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
    // Пары «элемент оригинала — элемент копии» до любых правок: структура ещё совпадает.
    const srcAll = panel.querySelectorAll('*');
    const copyAll = copy.querySelectorAll('*');
    const pairs =
        srcAll.length === copyAll.length ? Array.from(copyAll, (c, i) => [srcAll[i], c]) : [];
    // Ссылки-действия (href="#", javascript:) в копии ничего не делают — оставляем только текст.
    copy.querySelectorAll('a[href="#"], a[href^="javascript:" i], a:not([href])').forEach((a) => {
        const span = document.createElement('span');
        span.append(...a.childNodes);
        a.replaceWith(span);
    });
    const emptied = new Set();
    copy.querySelectorAll('button, input, select, textarea, mw-frame, .modal-sheet-handle').forEach(
        (el) => {
            if (el.parentElement) emptied.add(el.parentElement);
            el.remove();
        },
    );
    // Контейнеры, в которых были только кнопки (подвал, панель действий), в копии пусты:
    // убираем их вместе с отступами и разделителями, чтобы не оставалось пустых полос.
    const isBlank = (el) =>
        !el.textContent.trim() && !el.querySelector('img, svg, canvas, video, iframe, hr, table');
    emptied.forEach((el) => {
        let cur = el;
        // Копия ещё не в документе, поэтому проверяем принадлежность через contains.
        while (cur && cur !== copy && copy.contains(cur) && isBlank(cur)) {
            const up = cur.parentElement;
            cur.remove();
            cur = up;
        }
    });
    copy.querySelectorAll('[contenteditable]').forEach((el) => el.removeAttribute('contenteditable'));
    copy.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
    copy.removeAttribute('id');
    copy.classList.remove('mw-panel', 'mw-selfscroll');
    copy.querySelectorAll('.mw-chain, .mw-scroll').forEach((el) =>
        el.classList.remove('mw-chain', 'mw-chain-row', 'mw-scroll'),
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
    shell.dataset.mwSource = overlay.id || '';
    if (overlay.dataset.mwKey) shell.dataset.mwKey = overlay.dataset.mwKey;
    const badge = document.createElement('div');
    badge.className = 'mw-clone-badge';
    badge.innerHTML = '<i class="fas fa-clone" aria-hidden="true"></i> Копия';
    // В конец: первым блоком карточки должна оставаться шапка — за неё окно перетаскивают.
    copy.append(badge);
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
    freezeIdStyles(panel, copy, pairs);
    tileWindows();
    return shell;
}

/** Свойства, которые копия берёт у оригинала, если они разошлись (см. freezeIdStyles). */
const CLONE_STYLE_PROPS = [
    'display',
    'margin-top',
    'margin-right',
    'margin-bottom',
    'margin-left',
    'padding-top',
    'padding-right',
    'padding-bottom',
    'padding-left',
    'border-top-width',
    'border-right-width',
    'border-bottom-width',
    'border-left-width',
    'border-top-color',
    'border-right-color',
    'border-bottom-color',
    'border-left-color',
    'background-color',
    'color',
    'font-size',
    'font-weight',
    'line-height',
    'row-gap',
    'column-gap',
];

/**
 * В копии нет id (иначе getElementById мог бы найти её вместо оригинала), поэтому стили
 * вида «#bookmarkDetailModal #…Container …» к ней не применяются и вёрстка расходится
 * (лишние отступы, другие фоны). Сравниваем вычисленные стили при одинаковой ширине окон
 * (чтобы не захватить различия от container-запросов) и переносим расхождения в копию.
 */
function freezeIdStyles(panel, copy, pairs) {
    if (!pairs.length || typeof getComputedStyle !== 'function') return;
    const width = panel.getBoundingClientRect().width;
    const prevW = copy.style.getPropertyValue('--mw-w');
    if (width) copy.style.setProperty('--mw-w', `${Math.round(width)}px`);
    try {
        pairs.forEach(([src, el]) => {
            if (!src.isConnected || !copy.contains(el)) return;
            const a = getComputedStyle(src);
            const b = getComputedStyle(el);
            CLONE_STYLE_PROPS.forEach((p) => {
                const v = a.getPropertyValue(p);
                if (v && v !== b.getPropertyValue(p)) el.style.setProperty(p, v);
            });
        });
    } catch {
        /* копия остаётся без подстройки — это лишь косметика */
    }
    if (prevW) copy.style.setProperty('--mw-w', prevW);
    else copy.style.removeProperty('--mw-w');
}

function closeCloneWindow(overlay) {
    const s = state.get(overlay);
    if (s) s.closing = true;
    const panel = s?.panel;
    const done = () => {
        if (!state.has(overlay) && !overlay.isConnected) return;
        stack = stack.filter((o) => o !== overlay);
        state.delete(overlay);
        overlay.remove();
        restack();
        syncDockUi();
        syncFreeScroll();
        scheduleScrollGuard();
    };
    if (panel && motionMs(1) && panel.animate) {
        animateWindow(
            overlay,
            [
                { opacity: 1, transform: 'scale(1)' },
                { opacity: 0, transform: 'scale(0.96)' },
            ],
            { duration: motionDuration('fast'), easing: EASE_IN, fill: 'forwards' },
        ).onfinish = done;
        // Анимацию могли отменить (окно двигали, вкладка в фоне) — копия не должна остаться.
        setTimeout(done, motionDuration('fast') + 150);
    } else done();
}

/**
 * Окно для чтения одно на всё приложение (закладка, регламент, алгоритм), и модуль перерисовывает
 * его под новую запись. Чтобы при открытии второй закладки первая не пропадала, а оставалась рядом
 * (многооконность), модуль вызывает openBeside до перерисовки: открытая сейчас запись становится
 * копией в отдельном окне, а живое окно показывает новую. Если новая запись уже открыта копией,
 * копия закрывается — живое окно покажет её само, двух одинаковых окон не будет.
 * @param {HTMLElement} overlay окно модуля
 * @param {string|number} key что будет показано (id записи)
 * @returns {HTMLElement|null} окно-копия прежней записи
 */
export function openBeside(overlay, key) {
    if (!overlay || key === null || key === undefined) return null;
    const next = String(key);
    const prev = overlay.dataset.mwKey || '';
    let copy = null;
    if (prev && prev !== next && canWindow(overlay) && isVisible(overlay) && !isDocked(overlay)) {
        copy = cloneModalWindow(overlay);
    }
    if (overlay.id && typeof document !== 'undefined') {
        document.querySelectorAll('[data-mw-clone]').forEach((c) => {
            if (c !== copy && c.dataset.mwSource === overlay.id && c.dataset.mwKey === next) {
                closeCloneWindow(c);
            }
        });
    }
    overlay.dataset.mwKey = next;
    if (copy) {
        // Впереди — живое окно с новой записью (раскладка окон и фокус могли поднять копию).
        bringToFront(overlay);
        requestAnimationFrame(() => bringToFront(overlay));
    }
    return copy;
}

// ---------------------------------------------------------------------------
// Жизненный цикл окон
// ---------------------------------------------------------------------------

/**
 * Размер окна для чтения (закладка, регламент, алгоритм…): ширина — предельная ширина панели
 * (max-width), высота — не меньше 80% экрана. При показе содержимое часто ещё «Загрузка…».
 * @param {HTMLElement} panel
 */
/** Последний щелчок (pointerdown): куда поставить окно для чтения, чтобы не закрыть карточки. */
let lastPointer = null;

function infoWindowSize(panel) {
    const natural = layoutRect(panel);
    const maxW = parseFloat(getComputedStyle(panel).maxWidth);
    const w = Math.min(vw() - EDGE * 2, Math.max(natural.w, Number.isFinite(maxW) ? maxW : 0, MIN_W));
    const h = Math.min(vh() - TOP_GAP - 24, Math.max(natural.h, Math.round(vh() * 0.8)));
    return { w, h };
}

/** Окно стало видимым (открыто модулем, развернуто из дока или создано). */
function afterShown(overlay, opts = {}) {
    if (!canWindow(overlay)) return;
    const s = st(overlay);
    if (s.leaving) finishHidden(overlay);
    if (!overlay._animatedModalCloseOnTransitionEnd) overlay.classList.remove('mw-unseen');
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
    // Уже открыто окно по центру (модальное) — оно становится окном на своём месте, а новое
    // встаёт рядом поверх. Раньше новое окно открывалось центрированным под старым и его не было видно.
    if (!s.restoring && !overlay.hasAttribute('data-mw-clone')) {
        windowsOnScreen()
            .filter((o) => o !== overlay && !isFloating(o) && !o.classList.contains('is-fullscreen'))
            .forEach((o) => detachModal(o));
    }
    const others = visibleFloating().filter((o) => o !== overlay);
    let rect = null;
    let crowded = false;
    const half = !s.restoring && others.length ? freeHalf(overlay) : null;
    if (s.restoring && s.dockedFloating && s.dockedRect) rect = s.dockedRect;
    else if (half) {
        // Одна половина экрана занята прилипшим окном — новое окно встаёт во вторую.
        const natural = layoutRect(s.panel);
        enterFloating(overlay, zoneRect(half), { animateBackdrop: false });
        s.preSnapRect = clampRect({ ...placeNewWindow({ w: natural.w || 640, h: natural.h || 480 }, overlay) });
        s.snap = half;
        syncBarState(overlay);
        followFor(overlay, 420);
        return;
    } else if (memory[overlay.id]) rect = memory[overlay.id];
    else if (others.length || overlay.hasAttribute('data-mw-clone')) {
        // Окно для чтения при показе часто ещё пустое («Загрузка…») и сжато по содержимому:
        // его размер — предельный (как у первого окна), иначе рядом вставало узкое окно 320 px.
        const natural =
            opts.size ||
            (INFO_IDS.has(overlay.id) && !overlay.hasAttribute('data-mw-clone')
                ? infoWindowSize(s.panel)
                : rectOfPanel(s.panel));
        let capW = Math.max(420, Math.round(vw() * 0.48));
        let capH = vh() - TOP_GAP - 72;
        if (others.length >= 2) {
            // Окон уже несколько — новое не больше ячейки сетки, чтобы все помещались рядом.
            const area = workArea();
            const n = others.length + 1;
            const { cols, rows } = gridFor(n, area);
            const comfort = comfortSize();
            capW = Math.max(comfort.w, Math.floor((area.w - SNAP_GAP * (cols - 1)) / cols));
            capH = Math.max(comfort.h, Math.floor((area.h - ROW_GAP * (rows - 1)) / rows));
        }
        rect = placeNewWindow(
            {
                w: Math.min(natural.w || 640, capW),
                h: Math.min(Math.max(natural.h || 480, Math.min(360, capH)), capH),
            },
            overlay,
        );
        // Третье и следующие окна, которым не нашлось свободного места, не ложатся стопкой
        // друг на друга: все окна раскладываются сеткой, где каждое читается целиком.
        // Новое окно заметно закрыло бы уже открытые — окна раскладываются рядом (два — по
        // половинам экрана, больше — сеткой), чтобы каждое читалось целиком.
        crowded = placeCrowded && !overlay.hasAttribute('data-mw-clone');
    } else if (overlay.hasAttribute('data-mw-float')) {
        // Окно-инструмент (помощник) сразу открывается плавающим: место предлагает его модуль.
        const natural = layoutRect(s.panel);
        rect =
            overlay.mwDefaultRect?.(workArea()) ||
            placeNewWindow({ w: natural.w || 400, h: natural.h || 560 }, overlay);
    } else if (INFO_IDS.has(overlay.id)) {
        // Окно для чтения сразу открывается окном, а не модалкой с затемнением: страница под ним
        // доступна, и щелчок по другой закладке/регламенту откроет её рядом (см. openBeside).
        // Размер — по раскладке (без анимации появления). Высота не меньше 80% экрана: содержимое
        // часто ещё загружается («Загрузка…»), а у окна фиксированная высота.
        // Ширина — предельная ширина окна (max-width): часть окон сжимается по содержимому, а
        // в момент показа там ещё «Загрузка…», и окно вышло бы узким.
        let { w, h } = infoWindowSize(s.panel);
        let x = Math.round((vw() - w) / 2);
        // Окно открыто щелчком по карточке — встаёт в половину экрана напротив щелчка, чтобы
        // соседние карточки оставались видимыми и щелчок по следующей открыл её рядом.
        const p = lastPointer;
        const halfW = Math.floor((vw() - EDGE * 2 - SNAP_GAP) / 2);
        if (p && performance.now() - p.t < 1500 && halfW >= MIN_W) {
            w = Math.min(w, halfW);
            x = p.x < vw() / 2 ? vw() - EDGE - w : EDGE;
        }
        rect = { x, y: Math.max(TOP_GAP, Math.round((vh() - h) / 2)), w, h };
    }
    if (rect) enterFloating(overlay, rect, { animateBackdrop: false });
    else bringToFront(overlay);
    if (crowded) {
        tileWindows();
        bringToFront(overlay);
    }
    followFor(overlay, 420);
    // Событие «окно показано» иногда приходит до того, как окно стало видимым:
    // режим прокрутки пересчитываем, когда оно уже на экране.
    requestAnimationFrame(() => {
        syncFreeScroll();
        syncDockUi();
    });
}

/**
 * Окно закрыто. Пока оно растворяется (motion-premium.css), вид не меняется: раньше оконный режим
 * снимался сразу, и последние кадры показывали то же окно в исходном виде — по центру,
 * с затемнением и другого размера, будто под ним была ещё одна модалка.
 */
function afterHidden(overlay) {
    const s = state.get(overlay);
    if (!s) return;
    s.shownHandled = false;
    if (isDocked(overlay) || s.leaving) return;
    if (s.floating) rememberRect(overlay, s.snap && s.preSnapRect ? s.preSnapRect : s.rect);
    const token = {};
    s.leaving = token;
    const done = () => {
        if (state.get(overlay)?.leaving === token) finishHidden(overlay);
    };
    const fades = overlay.getAnimations?.() || [];
    if (!fades.length) {
        done();
        return;
    }
    // Окно без места в списке открытых сразу: остальные окна перестраиваются, не дожидаясь.
    syncFreeScroll();
    syncDockUi();
    scheduleScrollGuard();
    refreshBars();
    Promise.allSettled(fades.map((a) => a.finished)).then(done);
    // Вкладка в фоне: анимация может стоять, но окно не должно остаться в оконном режиме.
    setTimeout(done, motionDuration('fast') + 250);
}

/** Окно исчезло с экрана (или открывается снова) — вернуть исходный вид для следующего показа. */
function finishHidden(overlay) {
    const s = state.get(overlay);
    if (!s) return;
    s.leaving = null;
    if (s.floating) {
        s.snap = null;
        s.preSnapRect = null;
        exitFloating(overlay);
    }
    if (s.chip) removeChip(overlay, false);
    if (overlay.hasAttribute('data-mw-clone')) {
        state.delete(overlay);
        overlay.remove();
    }
    syncFreeScroll();
    syncDockUi();
    scheduleScrollGuard();
    refreshBars();
}

function watchOverlay(overlay) {
    const s = st(overlay);
    if (s.observer) return;
    let wasFs = overlay.classList.contains('is-fullscreen');
    let wasHidden = overlay.classList.contains('hidden');
    s.observer = new MutationObserver(() => {
        // Показ/скрытие отслеживаем сами: не каждый модуль сообщает о закрытии окна событием,
        // и без этого окно при следующем открытии не настраивалось (прокрутка, панель, место).
        const hidden = overlay.classList.contains('hidden');
        if (hidden !== wasHidden) {
            wasHidden = hidden;
            if (hidden && !isDocked(overlay) && !s.minimizing && s.shownHandled) afterHidden(overlay);
            else if (!hidden && !s.shownHandled && !s.restoring) afterShown(overlay);
            if (!hidden) {
                // Окно стало видимым на деле (событие «показано» могло прийти раньше).
                syncFreeScroll();
                syncDockUi();
                syncFrame(overlay);
            } else scheduleScrollGuard();
        }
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
            // Содержимое окна перестроилось (вход, другой режим) — кнопка «на весь экран» в шапке
            // могла появиться или исчезнуть: панель управления подстраивается.
            syncBarState(overlay);
            if (!isFloating(overlay)) syncFrame(overlay);
        });
        ro.observe(s.panel);
        s.resizeObserver = ro;
    }
}

/** Если все видимые окна плавающие — страница прокручивается как обычно. */
function syncFreeScroll() {
    // Видимость — по факту (display/visibility), а не только по классу .hidden: часть окон
    // скрывается иначе, и «невидимое открытое» окно держало страницу замороженной.
    const open = Array.from(document.querySelectorAll('div[role="dialog"].fixed.inset-0')).filter(
        (o) =>
            o.id !== 'commandPaletteModal' &&
            // Немодальная панель-инструмент (помощник, закреплённый справа) страницу не замораживает.
            !(o.hasAttribute('data-mw-tool') && !isFloating(o)) &&
            (isShownOverlay(o) || (isFloating(o) && !o.classList.contains('hidden'))),
    );
    // Свёрнутое в док окно не держит страницу «замороженной».
    const free =
        open.every((o) => isFloating(o)) &&
        (open.length > 0 || document.querySelector('[data-mw-docked="1"]') !== null);
    document.body.classList.toggle('mw-free', free);
}

/**
 * Страховка прокрутки страницы. Окна сами ставят body.modal-open / overflow-hidden и снимают их
 * только если «других окон нет». При нескольких окнах (закрыли одно, пока было видно другое;
 * свернули в док; закрыли копию) класс оставался, и после закрытия последнего окна страница
 * не прокручивалась до перезагрузки. Когда видимых окон не осталось — снимаем блокировку.
 */
let guardTimer = 0;
export function scheduleScrollGuard() {
    if (guardTimer) return;
    // Два кадра: окно, которое закрывается с анимацией, успевает получить .hidden.
    guardTimer = setTimeout(() => {
        guardTimer = 0;
        releaseStaleScrollLock();
    }, 60);
}

function isShownOverlay(el) {
    if (el.classList.contains('hidden') || !el.isConnected) return false;
    if (!el.getClientRects().length) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
}

export function releaseStaleScrollLock() {
    if (typeof document === 'undefined' || !document.body) return false;
    const open = Array.from(
        document.querySelectorAll('div[role="dialog"].fixed.inset-0, [id$="Modal"], dialog[open]'),
    ).some((el) => isShownOverlay(el));
    if (!gesture) {
        document.documentElement.classList.remove('mw-dragging', 'mw-resizing');
        hideGestureShield();
    }
    syncFreeScroll();
    if (open) return false;
    const b = document.body;
    const de = document.documentElement;
    const locked =
        b.classList.contains('modal-open') ||
        b.classList.contains('overflow-hidden') ||
        b.style.overflow === 'hidden' ||
        de.style.overflow === 'hidden';
    if (!locked) return false;
    b.classList.remove('modal-open', 'overflow-hidden');
    if (b.style.overflow === 'hidden') b.style.overflow = '';
    if (de.style.overflow === 'hidden') de.style.overflow = '';
    return true;
}

function onResizeWindow() {
    if (isMobileNow()) {
        visibleFloating().forEach((o) => exitFloating(o));
        return;
    }
    visibleFloating().forEach((o) => {
        const s = st(o);
        applyRect(o, clampRect(s.snap ? zoneRect(s.snap) : s.rect));
    });
    state.forEach((s, o) => {
        if (isVisible(o) && !s.floating) syncFrame(o);
    });
    // Окно приложения стало меньше — не уместившиеся окна уходят в док.
    clearTimeout(resizeLimitTimer);
    resizeLimitTimer = setTimeout(() => {
        const top = visibleFloating().pop();
        if (top) enforceLimit(top);
        syncDockUi();
    }, 250);
}
let resizeLimitTimer = null;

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
    document.addEventListener(
        'pointerdown',
        (e) => {
            lastPointer = { x: e.clientX, t: performance.now() };
        },
        { capture: true, passive: true },
    );
    document.addEventListener('dblclick', onPanelDblClick, true);
    document.addEventListener('click', onHeaderMaxClick, true);
    for (const id of ['win.up', 'win.side', 'win.down']) {
        bindHotkey(id, onWindowHotkey, { when: windowKeyTarget });
    }
    document.addEventListener(
        'focusin',
        (e) => {
            const overlay = e.target?.closest?.('div[role="dialog"].fixed.inset-0');
            if (overlay && isFloating(overlay)) bringToFront(overlay);
        },
        true,
    );
    window.addEventListener('resize', onResizeWindow);
    // Сменили размер шрифта (настройки) — удобный размер окна другой: пересчитать, сколько окон
    // помещается, лишние свернуть в док.
    // Проверка — не чаще раза в кадр и только когда размер уже посчитан: getComputedStyle на <html>
    // при каждой мутации его style/class вызывал принудительный пересчёт стилей всей страницы.
    let fontCheckQueued = false;
    syncScale();
    new MutationObserver(() => {
        if (fontCheckQueued) return;
        fontCheckQueued = true;
        requestAnimationFrame(() => {
            fontCheckQueued = false;
            syncScale();
            if (!comfortCache) return;
            const root = getComputedStyle(document.documentElement).fontSize;
            if (comfortCache.key !== root) {
                comfortCache = null;
                onResizeWindow();
            }
        });
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    // Кнопку мыши отпустили вне окна браузера — жест не должен «зависнуть».
    window.addEventListener('blur', () => gesture && onPointerUp());
    document.addEventListener('app:modal-visibility', (e) => {
        if (e.detail && !e.detail.shown) scheduleScrollGuard();
    });
    // Удалённые из DOM окна (динамические модалки) — убрать из стека и дока.
    new MutationObserver((records) => {
        if (typeof document === 'undefined') return; // окружение уже разрушено (тесты)
        let dirty = false;
        for (const r of records) {
            r.removedNodes.forEach((n) => {
                // Окно сняли и сразу вставили обратно (некоторые модули так «переоткрывают» окно) —
                // это то же окно: состояние (плавающее, место, прилипание) сохраняем.
                if (n && n.nodeType === 1 && state.has(n) && !n.isConnected) {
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
            scheduleScrollGuard();
        }
    }).observe(document.body, { childList: true });
    // Окна, уже открытые к моменту запуска.
    document.querySelectorAll('div[role="dialog"].fixed.inset-0').forEach((o) => {
        if (isVisible(o) && isWindowableOverlay(o)) afterShown(o);
    });
}
