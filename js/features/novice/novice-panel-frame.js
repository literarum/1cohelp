'use strict';

/**
 * Окно помощника: перемещение за заголовок и изменение размера за любой край или угол.
 *
 * Два положения:
 *  • «свободное» (по умолчанию): обычное окно приложения. Если передан opts.engine, им
 *    управляет общий оконный движок (modal-windows.js): скругление, панель управления,
 *    прилипание к краям, слои, сворачивание в док; иначе — сама рамка (в любом месте экрана);
 *  • «закреплено справа»: на всю высоту у правого края, ширина меняется левым краем;
 *    окно поверх содержимого либо сдвигает его (reserveSpace).
 * Перетаскивание заголовка закреплённого окна открепляет его; кнопка «Закрепить справа»
 * возвращает к краю. Положение запоминается (localStorage). На телефоне — шторка снизу.
 */

const STORE_KEY = 'copilot.novicePanel.frame.v1';
const MARGIN = 8;
const MIN_W = 300;
const MIN_H = 320;
const EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

/** @typedef {{ x: number, y: number, w: number, h: number }} Rect */
/** @typedef {{ mode: 'dock'|'float', dockW: number|null, rect: Rect|null }} FrameState */

/** Прямоугольник в пределах окна браузера: не меньше минимума, заголовок всегда виден. */
export function clampRect(r, vw, vh, min = { w: MIN_W, h: MIN_H }) {
    const maxW = Math.max(min.w, vw - 2 * MARGIN);
    const maxH = Math.max(min.h, vh - 2 * MARGIN);
    const w = Math.round(Math.min(maxW, Math.max(min.w, r.w)));
    const h = Math.round(Math.min(maxH, Math.max(min.h, r.h)));
    const x = Math.round(Math.min(vw - w - MARGIN, Math.max(MARGIN, r.x)));
    const y = Math.round(Math.min(vh - h - MARGIN, Math.max(MARGIN, r.y)));
    return { x, y, w, h };
}

/**
 * Новый прямоугольник после перетаскивания края.
 * @param {Rect} start исходный прямоугольник
 * @param {string} edge 'n'|'s'|'e'|'w' и углы
 * @param {number} dx
 * @param {number} dy
 */
export function resizeRect(start, edge, dx, dy, vw, vh, min = { w: MIN_W, h: MIN_H }) {
    let { x, y, w, h } = start;
    if (edge.includes('e')) w = Math.min(vw - MARGIN - x, Math.max(min.w, start.w + dx));
    if (edge.includes('s')) h = Math.min(vh - MARGIN - y, Math.max(min.h, start.h + dy));
    if (edge.includes('w')) {
        const right = start.x + start.w;
        x = Math.max(MARGIN, Math.min(right - min.w, start.x + dx));
        w = right - x;
    }
    if (edge.includes('n')) {
        const bottom = start.y + start.h;
        y = Math.max(MARGIN, Math.min(bottom - min.h, start.y + dy));
        h = bottom - y;
    }
    return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

/** Ширина закреплённой панели: от минимума до 60% окна. */
export function clampDockWidth(w, vw) {
    return Math.round(Math.min(Math.max(MIN_W, vw * 0.6), Math.max(MIN_W, w)));
}

export function loadFrame() {
    try {
        const s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
        if (s && (s.mode === 'dock' || s.mode === 'float')) {
            const ok = (r) =>
                r && ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(r[k])) ? r : null;
            return {
                mode: s.mode,
                dockW: Number.isFinite(s.dockW) ? s.dockW : null,
                rect: ok(s.rect),
            };
        }
    } catch {
        /* нет сохранённого положения */
    }
    return { mode: 'float', dockW: null, rect: null };
}

function saveFrame(state) {
    try {
        localStorage.setItem(STORE_KEY, JSON.stringify(state));
    } catch {
        /* хранилище недоступно — положение не запомнится */
    }
}

const isPhone = () => window.matchMedia?.('(max-width: 640px)').matches;

/**
 * Сколько ширины должно остаться странице, чтобы закреплённый помощник встал боковой панелью и
 * сдвинул её, а не лёг поверх: вёрстка разделов переключается по ширине окна, и более узкая
 * страница при «широком» окне ломалась бы (заголовок карточки под её кнопками).
 */
export const RESERVE_MIN_CONTENT = 1024;

/** Ширина закреплённой панели: своя (после растяжения) или по умолчанию 24rem. */
function dockWidth(state, vw) {
    if (state.dockW) return clampDockWidth(state.dockW, vw);
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    return Math.round(Math.min(24 * rem, vw - 24));
}

/**
 * Место под закреплённую панель: класс novice-docked и ширина в --nv-dock-w на <html>.
 * Страница, закреплённая шапка, док окон и уведомления сдвигаются (novice.css), окна
 * разворачиваются до панели (modal-windows.js). Действует, пока панель открыта
 * (novice-panel-open).
 */
export function reserveSpace(width, vw = window.innerWidth) {
    const root = document.documentElement;
    const on = width != null && vw - width >= RESERVE_MIN_CONTENT;
    root.classList.toggle('novice-docked', on);
    if (on) root.style.setProperty('--nv-dock-w', `${width}px`);
    else root.style.removeProperty('--nv-dock-w');
}

/**
 * Подключить перемещение и изменение размера к панели.
 * @param {HTMLElement} panel
 * @param {HTMLElement} handle заголовок (за него перетаскивается окно)
 * @param {{ dockButton?: HTMLButtonElement, engine?: {
 *   mode: (mode: 'dock'|'float', rect?: Rect|null) => void,
 *   move: (rect: Rect) => void, end: () => void } }} [opts]
 *   engine — свободным окном управляет оконный движок: mode() — положение сменилось
 *   (rect — куда встать при откреплении), move()/end() — окно тащат из закреплённого.
 * @returns {{ apply: () => void, dock: () => void, float: () => void, state: () => FrameState,
 *   destroy: () => void }}
 */
export function attachPanelFrame(panel, handle, opts = {}) {
    let state = loadFrame();
    const engine = opts.engine || null;
    /** Свободным окном управляет движок — рамка его не двигает и не тянет. */
    const engineFloat = () => !!engine && state.mode === 'float' && !isPhone();

    const apply = () => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const phone = isPhone();
        panel.classList.toggle('is-floating', !phone && state.mode === 'float');
        panel.classList.toggle('is-docked', phone || state.mode === 'dock');
        panel.classList.toggle('is-engine', engineFloat());
        if (phone || engineFloat()) {
            panel.style.removeProperty('left');
            panel.style.removeProperty('top');
            panel.style.removeProperty('width');
            panel.style.removeProperty('height');
        } else if (state.mode === 'float' && state.rect) {
            const r = clampRect(state.rect, vw, vh);
            state.rect = r;
            panel.style.left = `${r.x}px`;
            panel.style.top = `${r.y}px`;
            panel.style.width = `${r.w}px`;
            panel.style.height = `${r.h}px`;
        } else {
            panel.style.removeProperty('left');
            panel.style.removeProperty('top');
            panel.style.removeProperty('height');
            if (state.dockW) {
                const w = clampDockWidth(state.dockW, vw);
                panel.style.width = `${w}px`;
            } else {
                panel.style.removeProperty('width');
            }
        }
        if (opts.dockButton) opts.dockButton.hidden = phone || state.mode === 'dock';
        reserveSpace(phone ? null : state.mode === 'dock' ? dockWidth(state, vw) : null, vw);
    };

    const commit = () => {
        saveFrame(state);
        apply();
    };

    const setMode = (mode, rect = null) => {
        if (state.mode === mode) return;
        state = { ...state, mode };
        commit();
        engine?.mode(mode, rect);
    };
    const dock = () => setMode('dock');
    const float = () => setMode('float');

    /** Общий захват указателя: move(dx, dy) на каждое движение, end() по отпусканию. */
    const track = (e, move, end) => {
        if (e.button !== 0 || isPhone()) return;
        e.preventDefault();
        const sx = e.clientX;
        const sy = e.clientY;
        const target = e.currentTarget;
        target.setPointerCapture?.(e.pointerId);
        panel.classList.add('is-moving');
        let frame = 0;
        let last = null;
        const onMove = (ev) => {
            last = ev;
            if (frame) return;
            frame = requestAnimationFrame(() => {
                frame = 0;
                if (last) move(last.clientX - sx, last.clientY - sy);
            });
        };
        const onUp = () => {
            cancelAnimationFrame(frame);
            if (last) move(last.clientX - sx, last.clientY - sy);
            target.removeEventListener('pointermove', onMove);
            target.removeEventListener('pointerup', onUp);
            target.removeEventListener('pointercancel', onUp);
            panel.classList.remove('is-moving');
            end();
        };
        target.addEventListener('pointermove', onMove);
        target.addEventListener('pointerup', onUp);
        target.addEventListener('pointercancel', onUp);
    };

    const currentRect = () => {
        const b = panel.getBoundingClientRect();
        return { x: b.left, y: b.top, w: b.width, h: b.height };
    };

    // Перетаскивание за заголовок (не за кнопки в нём).
    const onHandleDown = (e) => {
        if (e.target.closest('button, a, input, select, textarea')) return;
        // Свободное окно перетаскивает движок (его обработчик срабатывает раньше).
        if (engineFloat()) return;
        const start = currentRect();
        let moved = false;
        track(
            e,
            (dx, dy) => {
                if (!moved && Math.hypot(dx, dy) < 4) return;
                const wasDock = state.mode === 'dock';
                if (!moved) {
                    moved = true;
                    // Открепление: окно остаётся под курсором, высота — не больше 80% экрана.
                    if (wasDock) {
                        start.h = Math.min(start.h, Math.round(window.innerHeight * 0.8));
                        state = { ...state, mode: 'float' };
                    }
                }
                const rect = clampRect(
                    { ...start, x: start.x + dx, y: start.y + dy },
                    window.innerWidth,
                    window.innerHeight,
                );
                if (engine) {
                    // Дальше окном управляет движок: сначала передаём ему окно, потом двигаем.
                    if (wasDock) {
                        saveFrame(state);
                        apply();
                        engine.mode('float', rect);
                    } else engine.move(rect);
                    return;
                }
                state.rect = rect;
                apply();
            },
            () => {
                if (!moved) return;
                saveFrame(state);
                engine?.end();
            },
        );
    };
    handle.addEventListener('pointerdown', onHandleDown);
    const onDbl = (e) => {
        if (e.target.closest('button, a, input')) return;
        // У свободного окна двойной щелчок — «развернуть» движка.
        if (engineFloat()) return;
        if (engine) {
            if (state.mode === 'dock') float();
            return;
        }
        if (state.mode === 'dock') {
            const r = currentRect();
            state = {
                ...state,
                mode: 'float',
                rect: state.rect || {
                    x: r.x - 40,
                    y: 80,
                    w: r.w,
                    h: Math.round(window.innerHeight * 0.75),
                },
            };
            commit();
        } else dock();
    };
    handle.addEventListener('dblclick', onDbl);

    // Края и углы.
    const grips = EDGES.map((edge) => {
        const g = document.createElement('div');
        g.className = `nv-grip nv-grip--${edge}`;
        g.dataset.edge = edge;
        g.setAttribute('aria-hidden', 'true');
        g.addEventListener('pointerdown', (e) => {
            const start = currentRect();
            const docked = state.mode === 'dock';
            // У закреплённой панели меняется только ширина (левый край).
            if (docked && edge !== 'w') return;
            track(
                e,
                (dx, dy) => {
                    if (docked) {
                        state.dockW = clampDockWidth(start.w - dx, window.innerWidth);
                    } else {
                        state.rect = resizeRect(
                            start,
                            edge,
                            dx,
                            dy,
                            window.innerWidth,
                            window.innerHeight,
                        );
                    }
                    apply();
                },
                () => saveFrame(state),
            );
        });
        return g;
    });
    panel.append(...grips);

    // Клавиатура: Alt+стрелки двигают свободное окно, Alt+Shift+стрелки меняют размер.
    const onKey = (e) => {
        if (!e.altKey || !/^Arrow/.test(e.key) || isPhone() || engineFloat()) return;
        e.preventDefault();
        const step = 24;
        const d = {
            ArrowLeft: [-step, 0],
            ArrowRight: [step, 0],
            ArrowUp: [0, -step],
            ArrowDown: [0, step],
        }[e.key];
        if (state.mode === 'dock') {
            if (e.shiftKey && d[0]) {
                state.dockW = clampDockWidth(currentRect().w - d[0], window.innerWidth);
                commit();
            }
            return;
        }
        const r = state.rect || currentRect();
        state.rect = e.shiftKey
            ? clampRect(
                  { ...r, w: r.w + d[0], h: r.h + d[1] },
                  window.innerWidth,
                  window.innerHeight,
              )
            : clampRect(
                  { ...r, x: r.x + d[0], y: r.y + d[1] },
                  window.innerWidth,
                  window.innerHeight,
              );
        commit();
    };
    handle.addEventListener('keydown', onKey);

    let resizeFrame = 0;
    const onResize = () => {
        cancelAnimationFrame(resizeFrame);
        resizeFrame = requestAnimationFrame(apply);
    };
    window.addEventListener('resize', onResize);
    opts.dockButton?.addEventListener('click', dock);
    apply();

    return {
        apply,
        dock,
        float,
        state: () => ({ ...state }),
        destroy() {
            reserveSpace(null);
            window.removeEventListener('resize', onResize);
            handle.removeEventListener('pointerdown', onHandleDown);
            handle.removeEventListener('dblclick', onDbl);
            handle.removeEventListener('keydown', onKey);
            for (const g of grips) g.remove();
        },
    };
}
