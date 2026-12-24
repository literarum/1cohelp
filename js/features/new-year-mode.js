'use strict';

/**
 * Новогодний режим: светящаяся гирлянда-фестоны, «дождик» (мишура), падающий снег,
 * ёлочные шары, морозная виньетка, шапочка на логотипе.
 *
 * Принципы:
 *  - всё декоративное: pointer-events: none, aria-hidden, не перекрывает модальные окна;
 *  - снег — один canvas (а не сотни DOM-узлов), пауза в фоне (Page Visibility API);
 *  - prefers-reduced-motion / режим движения «reduce»: без падения снега и мигания,
 *    гирлянда горит ровно, шары не качаются;
 *  - включается/выключается в настройках (userPreferences.newYearModeEnabled),
 *    составляющие — userPreferences.newYearEffects.
 */

import { isReducedMotion, onMotionChange } from '../utils/motion-pref.js';
import {
    createSnowField,
    createFramePacer,
    snowflakeCountFor,
    SNOW_MAX_FPS,
    SNOW_MAX_FPS_SOFTWARE,
} from './new-year-snow-core.js';

export const NEW_YEAR_ROOT_CLASS = 'new-year-mode';
export const NEW_YEAR_LAYER_ID = 'newYearDecor';
/** Закреплённая часть декора (иней по углам, сугроб): на весь экран, не прокручивается. */
export const NEW_YEAR_FIXED_LAYER_ID = 'newYearDecorFixed';
export const NEW_YEAR_SNOW_ID = 'newYearSnowCanvas';

/** Составляющие режима по умолчанию. */
export const NEW_YEAR_EFFECT_DEFAULTS = Object.freeze({
    snow: true,
    garland: true,
    tinsel: true,
    baubles: true,
});

/** Цвета ламп (тёплая классика). */
export const GARLAND_COLORS = ['#ff4d4d', '#ffd84d', '#4dd2ff', '#7dff6b', '#ff7ad9', '#ffa84d'];
/** Режимы мигания гирлянды — сменяются по кругу, как у настоящей. */
export const GARLAND_PATTERNS = ['twinkle', 'chase', 'alternate', 'breathe'];
const PATTERN_PERIOD_MS = 14000;

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Нижняя граница верхнего декора от края страницы, px: лампочки с ореолом и самый длинный «дождик». */
const GARLAND_BOTTOM_PX = 56;
const TINSEL_BOTTOM_PX = 2 + 28 + 41 + 4; // top + мин. длина + макс. добавка + раскачивание
/** Зазор между декором и верхней панелью. */
const TOP_GAP_PX = 14;
/** Переменная на <html>: сколько места сверху оставить содержимому (вместе с панелью). */
export const NY_TOP_SPACE_VAR = '--ny-top-space';

/**
 * Сколько места сверху занимает декор, чтобы гирлянда и дождик не перекрывали верхнюю панель.
 * Шары висят по бокам и сюда не входят: те, что попадают на содержимое, укорачиваются.
 * @param {{garland?: boolean, tinsel?: boolean}} effects
 * @returns {number} px (0 — декора сверху нет)
 */
export function computeTopSpace(effects) {
    const e = effects || {};
    const bottom = Math.max(e.garland ? GARLAND_BOTTOM_PX : 0, e.tinsel ? TINSEL_BOTTOM_PX : 0);
    return bottom ? bottom + TOP_GAP_PX : 0;
}

/**
 * Длина нити шара: если шар по горизонтали попадает на содержимое, он подтягивается вверх
 * и висит среди гирлянды, не заходя на панель.
 * @param {{x:number, len:number, size:number, side:'left'|'right'}} b
 * @param {{width:number, contentLeft:number, contentRight:number, topSpace:number}} box
 */
export function fitBaubleLength(b, box) {
    const left = b.side === 'left' ? b.x : box.width - b.x - b.size;
    const right = left + b.size;
    const overlaps = right > box.contentLeft && left < box.contentRight;
    if (!overlaps) return b.len;
    const room = (box.topSpace || 64) - b.size - 10;
    return Math.max(6, Math.min(b.len, room));
}

/**
 * @param {unknown} raw
 * @returns {{snow:boolean, garland:boolean, tinsel:boolean, baubles:boolean}}
 */
export function sanitizeNewYearEffects(raw) {
    const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const out = {};
    for (const [k, v] of Object.entries(NEW_YEAR_EFFECT_DEFAULTS)) {
        out[k] = typeof r[k] === 'boolean' ? r[k] : v;
    }
    return out;
}

/** @param {unknown} settings */
export function getNewYearModeEnabled(settings) {
    return !!(settings && typeof settings === 'object' && settings.newYearModeEnabled !== false);
}

/**
 * Число фестонов по ширине окна: провисающий провод между точками крепления.
 * @param {number} width
 */
export function swagCountForWidth(width) {
    if (!(width > 0)) return 1;
    return Math.max(2, Math.min(7, Math.round(width / 300)));
}

/**
 * Геометрия гирлянды: фестоны (квадратичные кривые) и точки ламп на них.
 * Чистая функция — покрыта тестами.
 * @param {number} width
 * @param {{ sag?: number, top?: number, bulbsPerSwag?: number }} [opts]
 * @returns {{ path: string, bulbs: Array<{x:number,y:number,angle:number}>, anchors: number[] }}
 */
export function computeGarlandGeometry(width, opts = {}) {
    const sag = opts.sag ?? 26;
    const top = opts.top ?? 4;
    const n = swagCountForWidth(width);
    const per = opts.bulbsPerSwag ?? Math.max(5, Math.min(9, Math.round(width / n / 42)));
    const seg = width / n;
    const anchors = [];
    const bulbs = [];
    let path = '';
    for (let i = 0; i < n; i++) {
        const x0 = i * seg;
        const x1 = x0 + seg;
        const cx = x0 + seg / 2;
        const cy = top + sag * 2; // контрольная точка: вершина кривой на глубине sag
        anchors.push(x0);
        path += `${i === 0 ? 'M' : 'L'} ${x0.toFixed(1)} ${top} Q ${cx.toFixed(1)} ${cy} ${x1.toFixed(1)} ${top} `;
        for (let j = 1; j <= per; j++) {
            const t = j / (per + 1);
            const x = (1 - t) ** 2 * x0 + 2 * (1 - t) * t * cx + t ** 2 * x1;
            const y = (1 - t) ** 2 * top + 2 * (1 - t) * t * cy + t ** 2 * top;
            // Касательная → лампа висит перпендикулярно проводу.
            const dx = 2 * (1 - t) * (cx - x0) + 2 * t * (x1 - cx);
            const dy = 2 * (1 - t) * (cy - top) + 2 * t * (top - cy);
            const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
            bulbs.push({ x, y, angle });
        }
    }
    anchors.push(width);
    return { path: path.trim(), bulbs, anchors };
}

export { snowflakeCountFor };

// ---------------------------------------------------------------------------
// Снег (canvas)
// ---------------------------------------------------------------------------

const isDarkTheme = () => document.documentElement.classList.contains('dark');

let softwareRenderingCache = null;

/**
 * Графика без аппаратного ускорения (RDP/VDI, виртуальные машины, отключённый GPU): Chrome
 * собирает каждый кадр на процессоре, и полноэкранный холст снега на 60 к/с занимает до
 * ⅔ ядра даже в простое. Признак — WebGL с failIfMajorPerformanceCaveat не создаётся
 * (так Chrome сообщает о программном рендеринге) или рендерер — SwiftShader/llvmpipe.
 */
export function isSoftwareRendering() {
    if (softwareRenderingCache !== null) return softwareRenderingCache;
    let soft = false;
    try {
        const c = document.createElement('canvas');
        const gl = c.getContext('webgl', { failIfMajorPerformanceCaveat: true });
        if (!gl) {
            soft = true;
        } else {
            const info = gl.getExtension('WEBGL_debug_renderer_info');
            const r = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) || '') : '';
            soft = /swiftshader|llvmpipe|softpipe|basic render|software/i.test(r);
            gl.getExtension('WEBGL_lose_context')?.loseContext();
        }
    } catch {
        soft = false;
    }
    softwareRenderingCache = soft;
    return soft;
}

/** Только для тестов: сбросить запомненный результат isSoftwareRendering. */
export function __resetSoftwareRenderingCacheForTests() {
    softwareRenderingCache = null;
}

/** Потолок кадров снега для этого устройства. */
export function snowMaxFps() {
    return isSoftwareRendering() ? SNOW_MAX_FPS_SOFTWARE : SNOW_MAX_FPS;
}

/**
 * Снег в Web Worker через OffscreenCanvas: кадры рисуются вне главного потока, поэтому
 * прокрутка, переключение вкладок и ввод не делят с ним время (а CSS-анимации transform
 * остаются на композиторе). Алгоритм — тот же new-year-snow-core.js, что и в запасном пути.
 * @param {HTMLCanvasElement} canvas
 */
function createWorkerSnow(canvas) {
    const worker = new Worker(new URL('./new-year-snow-worker.js', import.meta.url), {
        type: 'module',
    });
    const offscreen = canvas.transferControlToOffscreen();
    let running = false;
    let count = 0;
    let lastDark = isDarkTheme();
    const size = () => ({
        w: window.innerWidth,
        h: window.innerHeight,
        dpr: Math.min(2, window.devicePixelRatio || 1),
    });
    const applyCssSize = ({ w, h }) => {
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
    };
    const themeObserver = new MutationObserver(() => {
        const d = isDarkTheme();
        if (d !== lastDark) {
            lastDark = d;
            worker.postMessage({ type: 'theme', dark: d });
        }
    });
    worker.onmessage = (e) => {
        if (e.data && typeof e.data.count === 'number') count = e.data.count;
    };
    const s0 = size();
    applyCssSize(s0);
    count = snowflakeCountFor(s0.w, s0.h, lastDark);
    worker.postMessage(
        { type: 'init', canvas: offscreen, dark: lastDark, maxFps: snowMaxFps(), ...s0 },
        [offscreen],
    );

    const onVisibility = () => {
        if (document.hidden) api.pause();
        else if (api.wanted) api.start();
    };
    const onResize = () => {
        clearTimeout(api._rt);
        api._rt = setTimeout(() => {
            const s = size();
            applyCssSize(s);
            worker.postMessage({ type: 'resize', ...s });
        }, 120);
    };

    const api = {
        wanted: false,
        _rt: 0,
        worker,
        start() {
            api.wanted = true;
            if (running || document.hidden) return;
            running = true;
            worker.postMessage({ type: 'start' });
        },
        pause() {
            running = false;
            worker.postMessage({ type: 'pause' });
        },
        stop() {
            api.wanted = false;
            running = false;
            worker.postMessage({ type: 'stop' });
        },
        attach() {
            window.addEventListener('resize', onResize, { passive: true });
            document.addEventListener('visibilitychange', onVisibility);
            themeObserver.observe(document.documentElement, {
                attributes: true,
                attributeFilter: ['class'],
            });
        },
        detach() {
            window.removeEventListener('resize', onResize);
            document.removeEventListener('visibilitychange', onVisibility);
            themeObserver.disconnect();
            clearTimeout(api._rt);
            worker.terminate();
        },
        get isRunning() {
            return running;
        },
        get count() {
            return count;
        },
    };
    return api;
}

/**
 * Запасной путь: снег в главном потоке (нет OffscreenCanvas или модульных воркеров).
 * @param {HTMLCanvasElement} canvas
 */
function createMainThreadSnow(canvas) {
    const ctx = canvas.getContext?.('2d');
    if (!ctx) return null;
    const field = createSnowField();
    const pacer = createFramePacer(snowMaxFps());
    let raf = 0;
    let running = false;

    const resize = () => {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = window.innerWidth;
        const h = window.innerHeight;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        field.resize(w, h);
    };

    const frame = (now) => {
        if (!running) return;
        if (pacer.shouldDraw(now)) field.frame(ctx, now, isDarkTheme());
        raf = requestAnimationFrame(frame);
    };

    const onVisibility = () => {
        if (document.hidden) api.pause();
        else if (api.wanted) api.start();
    };
    const onResize = () => {
        clearTimeout(api._rt);
        api._rt = setTimeout(resize, 120);
    };

    const api = {
        wanted: false,
        _rt: 0,
        start() {
            api.wanted = true;
            if (running || document.hidden) return;
            running = true;
            field.resetClock();
            pacer.reset();
            raf = requestAnimationFrame(frame);
        },
        pause() {
            running = false;
            cancelAnimationFrame(raf);
        },
        stop() {
            api.wanted = false;
            api.pause();
            field.clear(ctx);
        },
        attach() {
            window.addEventListener('resize', onResize, { passive: true });
            document.addEventListener('visibilitychange', onVisibility);
            resize();
        },
        detach() {
            window.removeEventListener('resize', onResize);
            document.removeEventListener('visibilitychange', onVisibility);
            clearTimeout(api._rt);
        },
        get isRunning() {
            return running;
        },
        get count() {
            return field.count;
        },
    };
    return api;
}

function canUseWorkerSnow(canvas) {
    return (
        typeof Worker === 'function' &&
        typeof OffscreenCanvas === 'function' &&
        typeof canvas.transferControlToOffscreen === 'function' &&
        !window.__COPILOT_SNOW_MAIN_THREAD__
    );
}

/**
 * Снег для canvas: воркер, если возможно, иначе главный поток. null — canvas недоступен.
 * @param {HTMLCanvasElement} canvas
 */
function createSnow(canvas) {
    if (canUseWorkerSnow(canvas)) {
        try {
            return createWorkerSnow(canvas);
        } catch (err) {
            // Холст мог быть уже передан воркеру — для запасного пути нужен новый.
            console.warn('[new-year] снег в воркере недоступен, рисуем в главном потоке', err);
            const fresh = canvas.cloneNode(false);
            canvas.replaceWith(fresh);
            return createMainThreadSnow(fresh);
        }
    }
    return createMainThreadSnow(canvas);
}

// ---------------------------------------------------------------------------
// DOM декораций
// ---------------------------------------------------------------------------

let snow = null;
let patternTimer = 0;
let resizeTimer = 0;
let motionOff = null;
let onWinResize = null;
/** @type {IntersectionObserver | null} */
let offscreenIO = null;

/** Класс слоя декора, когда тот целиком за пределами экрана: его анимации на паузе. */
export const NY_OFFSCREEN_CLASS = 'ny-offscreen';

/**
 * Гирлянда, дождик и шары висят у верха страницы и уезжают при прокрутке. Их бесконечные
 * анимации (≈150 штук) не видны, но браузер всё равно пересчитывает стиль ~330 элементов
 * в каждом кадре прокрутки и ввода (~7 мс на кадр). Ушёл за экран — пауза; вернулся —
 * анимации продолжаются с той же фазы, видимая картинка не меняется.
 * @param {HTMLElement} layer
 */
export function watchLayerVisibility(layer) {
    offscreenIO?.disconnect();
    offscreenIO = null;
    if (!layer || typeof IntersectionObserver === 'undefined') return null;
    offscreenIO = new IntersectionObserver(
        (entries) => {
            const e = entries[entries.length - 1];
            if (e) layer.classList.toggle(NY_OFFSCREEN_CLASS, !e.isIntersecting);
        },
        { rootMargin: '64px 0px' },
    );
    offscreenIO.observe(layer);
    return offscreenIO;
}

/** Класс слоя декора на время активной работы пользователя: анимации на паузе. */
export const NY_BUSY_CLASS = 'ny-busy';
/** Сколько тишины (без кликов, ввода, прокрутки) нужно, чтобы анимации продолжились. */
export const NY_BUSY_QUIET_MS = 1200;
const NY_ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'scroll'];
let busyTimer = 0;
let busyOff = null;

/**
 * Браузер обслуживает ВСЕ бесконечные CSS-анимации в каждом кадре главного потока, даже те,
 * что идут на композиторе: пока что-то перерисовывается (переключение вкладки, ввод в поиск,
 * открытие окна), каждый кадр платит за ~150 анимаций декора. В простое кадров нет и анимации
 * ничего не стоят. Поэтому на время активности пользователя анимации ставятся на паузу
 * (фаза сохраняется — без скачка) и продолжаются через NY_BUSY_QUIET_MS тишины.
 * @param {HTMLElement} layer
 * @returns {() => void} отписка
 */
export function watchUserActivity(layer) {
    busyOff?.();
    busyOff = null;
    if (!layer || typeof document === 'undefined') return () => {};
    let addPending = false;
    const quiet = () => {
        busyTimer = 0;
        layer.classList.remove(NY_BUSY_CLASS);
    };
    // Пауза ставится после ближайшей отрисовки, а не внутри обработчика ввода: смена
    // animation-play-state пересчитывает стили ~250 узлов декора, и в обработчике это задерживало
    // отклик на само нажатие (Escape, клик). Первый кадр реакции рисуется без этой работы.
    const addBusy = () => {
        addPending = false;
        if (busyTimer) layer.classList.add(NY_BUSY_CLASS);
    };
    const onActivity = () => {
        if (busyTimer) clearTimeout(busyTimer);
        else if (!addPending) {
            addPending = true;
            if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(() => setTimeout(addBusy, 0));
            } else setTimeout(addBusy, 0);
        }
        busyTimer = setTimeout(quiet, NY_BUSY_QUIET_MS);
    };
    const opts = { capture: true, passive: true };
    NY_ACTIVITY_EVENTS.forEach((t) => document.addEventListener(t, onActivity, opts));
    busyOff = () => {
        NY_ACTIVITY_EVENTS.forEach((t) => document.removeEventListener(t, onActivity, opts));
        clearTimeout(busyTimer);
        busyTimer = 0;
        layer.classList.remove(NY_BUSY_CLASS);
    };
    return busyOff;
}

function el(tag, cls, attrs = {}) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
}

const TINSEL_GROUPS = 3;

/** Вырез в форме нитей: полоски шириной 1,5px, соединённые по верхнему краю линией нулевой толщины. */
export function tinselClipPath(bars, w = 1.5) {
    const pts = [];
    for (const { x, len } of bars) {
        const l = x.toFixed(1);
        const r = (x + w).toFixed(1);
        pts.push(`${l}px 0px`, `${l}px ${len}px`, `${r}px ${len}px`, `${r}px 0px`);
    }
    return `polygon(${pts.join(', ')})`;
}

/** Перерисовывает гирлянду и дождик по текущей ширине окна. */
export function layoutGarland(layer = document.getElementById(NEW_YEAR_LAYER_ID)) {
    if (!layer) return;
    const garland = layer.querySelector('.ny-garland');
    const tinsel = layer.querySelector('.ny-tinsel');
    if (!garland) return;
    const width = Math.max(320, layer.clientWidth || window.innerWidth || 1024);
    const geo = computeGarlandGeometry(width);

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'ny-garland__wire');
    svg.setAttribute('viewBox', `0 0 ${width} 64`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const wire = document.createElementNS(SVG_NS, 'path');
    wire.setAttribute('d', geo.path);
    svg.appendChild(wire);

    const bulbs = el('div', 'ny-garland__bulbs');
    geo.bulbs.forEach((b, i) => {
        const bulb = el('span', 'ny-bulb');
        bulb.style.left = `${b.x.toFixed(1)}px`;
        bulb.style.top = `${b.y.toFixed(1)}px`;
        bulb.style.setProperty('--ny-rot', `${(b.angle * 0.35).toFixed(1)}deg`);
        bulb.style.setProperty('--ny-color', GARLAND_COLORS[i % GARLAND_COLORS.length]);
        bulb.style.setProperty('--ny-i', String(i));
        bulb.style.setProperty('--ny-rand', (((i * 7919) % 100) / 100).toFixed(2));
        bulb.dataset.parity = i % 2 ? 'odd' : 'even';
        bulbs.appendChild(bulb);
    });
    garland.replaceChildren(svg, bulbs);

    if (tinsel) {
        // «Дождик» свисает пучками из точек крепления фестонов.
        const frag = document.createDocumentFragment();
        geo.anchors.forEach((x, ai) => {
            // Нити одного тона качаются и блестят вместе: три анимированных слоя на пучок вместо
            // девяти пар. Каждая бесконечная анимация пересчитывает стили на каждый кадр любой
            // работы приложения, и по нити на анимацию это втрое удорожало смену вкладок.
            const strands = 9;
            for (let g = 0; g < TINSEL_GROUPS; g++) {
                const group = el('span', 'ny-tinsel__strand');
                const bars = [];
                let height = 0;
                for (let s = g; s < strands; s += TINSEL_GROUPS) {
                    const left = Math.min(width - 2, Math.max(1, x + (s - (strands - 1) / 2) * 2.2));
                    const len = 28 + ((ai * 31 + s * 17) % 42);
                    height = Math.max(height, len);
                    bars.push({ left, len });
                }
                const x0 = bars[0].left;
                group.style.left = `${x0.toFixed(1)}px`;
                group.style.width = `${(bars[bars.length - 1].left - x0 + 1.5).toFixed(1)}px`;
                group.style.height = `${height}px`;
                group.style.clipPath = tinselClipPath(bars.map((b) => ({ x: b.left - x0, len: b.len })));
                group.style.setProperty('--ny-sway-delay', `${((g * 0.9 + ai * 0.53) % 3).toFixed(2)}s`);
                group.style.setProperty('--ny-shimmer-delay', `${((g * 0.7 + ai * 0.4) % 2.4).toFixed(2)}s`);
                group.dataset.tone = (g + ai) % 3 === 0 ? 'gold' : 'silver';
                frag.appendChild(group);
            }
        });
        tinsel.replaceChildren(frag);
    }
    reserveTopSpace(layer, width);
}

/**
 * Опускает содержимое приложения вместе с верхней панелью под гирлянду (плавно — CSS-переход
 * padding-top) и подтягивает шары, которые попали бы на содержимое.
 */
export function reserveTopSpace(layer = document.getElementById(NEW_YEAR_LAYER_ID), width) {
    const root = document.documentElement;
    const effects = sanitizeNewYearEffects(safeParse(root.dataset.nyEffects));
    const topSpace = computeTopSpace(effects);
    if (topSpace) root.style.setProperty(NY_TOP_SPACE_VAR, `${topSpace}px`);
    else root.style.removeProperty(NY_TOP_SPACE_VAR);
    if (!layer) return topSpace;
    const app = document.getElementById('appContent');
    const w = width || layer.clientWidth || window.innerWidth || 1024;
    // Пока приложение скрыто (экран загрузки) — по разметке контейнера: max-w-7xl, px-4.
    const rem = parseFloat(getComputedStyle(root).fontSize) || 16;
    const boxW = Math.min(w, 80 * rem);
    let contentLeft = (w - boxW) / 2 + rem;
    let contentRight = (w + boxW) / 2 - rem;
    if (app && app.getClientRects().length) {
        const r = app.getBoundingClientRect();
        const cs = getComputedStyle(app);
        contentLeft = r.left + (parseFloat(cs.paddingLeft) || 0);
        contentRight = r.right - (parseFloat(cs.paddingRight) || 0);
    }
    layer.querySelectorAll('.ny-bauble').forEach((node) => {
        const b = BAUBLES[Number(node.dataset.idx)];
        if (!b) return;
        const len = fitBaubleLength(b, { width: w, contentLeft, contentRight, topSpace: topSpace || 64 });
        node.style.setProperty('--ny-len', `${len}px`);
    });
    return topSpace;
}

const BAUBLES = [
        { side: 'left', x: 22, len: 70, color: '#e23b3b', size: 30 },
        { side: 'left', x: 64, len: 112, color: '#2f6fe0', size: 24 },
        { side: 'left', x: 104, len: 54, color: '#d4a017', size: 20 },
        { side: 'right', x: 24, len: 92, color: '#d4a017', size: 28 },
        { side: 'right', x: 66, len: 58, color: '#1f9d55', size: 22 },
        { side: 'right', x: 106, len: 120, color: '#c0399b', size: 26 },
];

function buildBaubles() {
    const wrap = el('div', 'ny-baubles');
    BAUBLES.forEach((b, i) => {
        const node = el('span', `ny-bauble ny-bauble--${b.side}`);
        node.style.setProperty('--ny-x', `${b.x}px`);
        node.style.setProperty('--ny-len', `${b.len}px`);
        node.style.setProperty('--ny-ball', b.color);
        node.style.setProperty('--ny-size', `${b.size}px`);
        node.style.setProperty('--ny-swing-delay', `${(i * 0.6).toFixed(1)}s`);
        node.dataset.idx = String(i);
        node.innerHTML = '<span class="ny-bauble__string"></span><span class="ny-bauble__cap"></span><span class="ny-bauble__ball"></span>';
        wrap.appendChild(node);
    });
    return wrap;
}

/** Создаёт слой декораций (идемпотентно). */
export function ensureNewYearLayer() {
    if (typeof document === 'undefined') return null;
    let layer = document.getElementById(NEW_YEAR_LAYER_ID);
    if (!layer) {
        // гирлянда, дождик и шары висят у верхнего края СТРАНИЦЫ и уезжают при прокрутке,
        // чтобы не перекрывать текст; иней и сугроб закреплены на экране
        layer = el('div', 'ny-layer', { id: NEW_YEAR_LAYER_ID, 'aria-hidden': 'true' });
        layer.append(el('div', 'ny-tinsel'), el('div', 'ny-garland'), buildBaubles());
        document.body.appendChild(layer);
    }
    if (!document.getElementById(NEW_YEAR_FIXED_LAYER_ID)) {
        const fixed = el('div', 'ny-layer-fixed', { id: NEW_YEAR_FIXED_LAYER_ID, 'aria-hidden': 'true' });
        fixed.append(el('div', 'ny-frost'), el('div', 'ny-drift'));
        document.body.appendChild(fixed);
    }
    let canvas = document.getElementById(NEW_YEAR_SNOW_ID);
    if (!canvas) {
        canvas = el('canvas', 'ny-snow', { id: NEW_YEAR_SNOW_ID, 'aria-hidden': 'true' });
        document.body.appendChild(canvas);
    }
    return layer;
}

function setPattern(idx) {
    const root = document.documentElement;
    root.dataset.nyPattern = GARLAND_PATTERNS[idx % GARLAND_PATTERNS.length];
}

function startPatternCycle() {
    clearInterval(patternTimer);
    let i = 0;
    setPattern(i);
    patternTimer = setInterval(() => {
        if (document.hidden) return;
        i += 1;
        setPattern(i);
    }, PATTERN_PERIOD_MS);
}

function syncMotion() {
    const root = document.documentElement;
    if (!root.classList.contains(NEW_YEAR_ROOT_CLASS)) return;
    const reduced = isReducedMotion();
    root.classList.toggle('new-year-mode--reduced', reduced);
    const effects = sanitizeNewYearEffects(safeParse(root.dataset.nyEffects));
    if (snow) {
        if (effects.snow && !reduced) snow.start();
        else snow.stop();
    }
    if (reduced) {
        clearInterval(patternTimer);
        root.dataset.nyPattern = 'steady';
    } else if (root.dataset.nyPattern === 'steady' || !root.dataset.nyPattern) {
        startPatternCycle();
    }
}

function safeParse(s) {
    try {
        return JSON.parse(s || 'null');
    } catch {
        return null;
    }
}

/**
 * Включает/выключает режим.
 * @param {boolean} enabled
 * @param {Partial<typeof NEW_YEAR_EFFECT_DEFAULTS>} [effectsRaw]
 */
export function applyNewYearModeToDocument(enabled, effectsRaw) {
    if (typeof document === 'undefined' || !document.documentElement) {
        return { applied: false, reason: 'no-document' };
    }
    const root = document.documentElement;
    const effects = sanitizeNewYearEffects(effectsRaw);
    root.classList.toggle(NEW_YEAR_ROOT_CLASS, !!enabled);
    root.dataset.newYearMode = enabled ? 'on' : 'off';

    if (!enabled) {
        clearInterval(patternTimer);
        patternTimer = 0;
        delete root.dataset.nyPattern;
        delete root.dataset.nyEffects;
        root.classList.remove('new-year-mode--reduced');
        ['snow', 'garland', 'tinsel', 'baubles'].forEach((k) => root.classList.remove(`ny-fx-${k}`));
        root.style.removeProperty(NY_TOP_SPACE_VAR);
        snow?.stop();
        snow?.detach();
        snow = null;
        if (onWinResize) window.removeEventListener('resize', onWinResize);
        onWinResize = null;
        motionOff?.();
        motionOff = null;
        offscreenIO?.disconnect();
        offscreenIO = null;
        busyOff?.();
        busyOff = null;
        document.getElementById(NEW_YEAR_LAYER_ID)?.remove();
        document.getElementById(NEW_YEAR_FIXED_LAYER_ID)?.remove();
        document.getElementById(NEW_YEAR_SNOW_ID)?.remove();
        return { applied: true };
    }

    root.dataset.nyEffects = JSON.stringify(effects);
    for (const [k, on] of Object.entries(effects)) root.classList.toggle(`ny-fx-${k}`, on);

    const layer = ensureNewYearLayer();
    layoutGarland(layer);
    if (layer && !offscreenIO) watchLayerVisibility(layer);
    if (layer && !busyOff) watchUserActivity(layer);
    if (!onWinResize) {
        onWinResize = () => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => layoutGarland(), 150);
        };
        window.addEventListener('resize', onWinResize, { passive: true });
    }
    if (!snow) {
        const canvas = document.getElementById(NEW_YEAR_SNOW_ID);
        if (canvas && typeof canvas.getContext === 'function') {
            snow = createSnow(canvas);
            snow?.attach();
        }
    }
    if (!motionOff) motionOff = onMotionChange(() => syncMotion());
    if (!root.dataset.nyPattern) startPatternCycle();
    syncMotion();
    return { applied: true };
}

/** @param {unknown} settings */
export function applyNewYearModeFromSettings(settings) {
    const s = settings && typeof settings === 'object' ? settings : {};
    return applyNewYearModeToDocument(getNewYearModeEnabled(s), s.newYearEffects);
}

/** Только для тестов. */
export function __getSnowForTests() {
    return snow;
}
