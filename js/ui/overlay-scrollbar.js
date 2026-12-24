'use strict';

/**
 * Полоса прокрутки окна «как в macOS»: системная полоса скрыта (css/components/scrollbar.css),
 * а вместо неё поверх контента — тонкий бегунок, который виден только когда он нужен:
 *  - во время прокрутки (колесо, тачпад, клавиши, касание, переход по якорю) и 1,1 с после;
 *  - когда указатель у правого края окна (≤ 16 px) или над самим бегунком;
 *  - пока бегунок перетаскивают.
 * Щелчок по дорожке прокручивает на экран к месту щелчка. Если прокручивать нечего, бегунка нет.
 * Для экранного диктора бегунок скрыт: прокрутка клавиатурой и колесом остаётся родной.
 */

const HIDE_DELAY_MS = 1100;
const EDGE_PX = 16;
const MIN_THUMB_PX = 32;

/**
 * Геометрия бегунка (чистая функция).
 * @param {{ viewport: number, content: number, scrollTop: number, track?: number, minThumb?: number }} p
 * @returns {{ scrollable: boolean, size: number, offset: number }}
 */
export function overlayThumbGeometry({
    viewport,
    content,
    scrollTop,
    track = viewport,
    minThumb = MIN_THUMB_PX,
}) {
    const maxScroll = Math.max(0, content - viewport);
    if (!(maxScroll > 1) || !(viewport > 0)) return { scrollable: false, size: 0, offset: 0 };
    const size = Math.max(minThumb, Math.min(track, Math.round((viewport / content) * track)));
    const room = Math.max(0, track - size);
    const ratio = Math.min(1, Math.max(0, scrollTop / maxScroll));
    return { scrollable: true, size, offset: Math.round(room * ratio) };
}

/**
 * Прокрутка, соответствующая положению бегунка (обратная к overlayThumbGeometry).
 * @param {{ viewport: number, content: number, thumbOffset: number, thumbSize: number, track?: number }} p
 */
export function scrollTopForThumbOffset({
    viewport,
    content,
    thumbOffset,
    thumbSize,
    track = viewport,
}) {
    const maxScroll = Math.max(0, content - viewport);
    const room = Math.max(1, track - thumbSize);
    return Math.round(Math.min(1, Math.max(0, thumbOffset / room)) * maxScroll);
}

/** Поверхности окон со своей прокруткой: над ними бегунок страницы не показывается. */
const WINDOW_SURFACE_SELECTOR =
    '.mw-panel, mw-frame, .nv-panel, .mw-scroll, .modal-content-area, .modal-scroll-cue, [data-overlay-scroll]';

/** Под точкой (без учёта самих бегунков) — окно со своей прокруткой. */
function overWindowAt(x, y) {
    const under = document.elementsFromPoint?.(x, y) || [];
    const el = under.find((n) => !n.closest('.app-overlay-scrollbar'));
    return !!el?.closest(WINDOW_SURFACE_SELECTOR);
}

let installed = null;

export function initOverlayScrollbar() {
    if (installed || typeof document === 'undefined') return installed;
    const root = document.documentElement;
    const bar = document.createElement('div');
    bar.className = 'app-overlay-scrollbar';
    bar.setAttribute('aria-hidden', 'true');
    bar.dataset.visible = 'false';
    const thumb = document.createElement('div');
    thumb.className = 'app-overlay-scrollbar__thumb';
    bar.appendChild(thumb);
    document.body.appendChild(bar);

    let geo = { scrollable: false, size: 0, offset: 0 };
    let hideTimer = 0;
    let raf = 0;
    let hovering = false;
    let drag = null;

    const metrics = () => ({
        viewport: window.innerHeight,
        content: Math.max(root.scrollHeight, document.body.scrollHeight),
        scrollTop: window.scrollY || root.scrollTop || 0,
    });

    const render = () => {
        raf = 0;
        geo = overlayThumbGeometry(metrics());
        bar.dataset.scrollable = geo.scrollable ? 'true' : 'false';
        if (!geo.scrollable) {
            bar.dataset.visible = 'false';
            return;
        }
        thumb.style.height = `${geo.size}px`;
        thumb.style.transform = `translateY(${geo.offset}px)`;
    };
    const schedule = () => {
        if (!raf) raf = requestAnimationFrame(render);
    };
    // Пока открыто окно (модалка или плавающее окно), бегунок страницы не показывается: у окна
    // свой бегунок, и две параллельные полосы у правого края путали.
    const windowOpen = () =>
        document.body.classList.contains('modal-open') ||
        Array.from(document.querySelectorAll('div[role="dialog"].fixed.inset-0')).some(
            (o) =>
                o.id !== 'commandPaletteModal' &&
                !o.hasAttribute('data-mw-tool') &&
                !o.classList.contains('hidden') &&
                o.dataset.mwDocked !== '1' &&
                getComputedStyle(o).display !== 'none' &&
                getComputedStyle(o).visibility !== 'hidden',
        );
    // Обход окон читает стили: во время прокрутки хватает одной проверки в треть секунды.
    let openCheckedAt = -Infinity;
    let openKnown = false;
    const windowOpenRecent = () => {
        const now = performance.now();
        if (now - openCheckedAt > 300) {
            openCheckedAt = now;
            openKnown = windowOpen();
        }
        return openKnown;
    };
    const show = (scrolling = false) => {
        if (!geo.scrollable) return;
        if (!drag && (scrolling === true ? windowOpenRecent() : windowOpen())) {
            bar.dataset.visible = 'false';
            return;
        }
        bar.dataset.visible = 'true';
        clearTimeout(hideTimer);
        hideTimer = window.setTimeout(() => {
            if (!hovering && !drag) bar.dataset.visible = 'false';
        }, HIDE_DELAY_MS);
    };

    window.addEventListener(
        'scroll',
        () => {
            schedule();
            show(true);
        },
        { passive: true },
    );
    window.addEventListener('resize', schedule, { passive: true });
    if (typeof ResizeObserver === 'function') {
        const ro = new ResizeObserver(schedule);
        ro.observe(document.body);
        ro.observe(root);
    }

    document.addEventListener(
        'pointermove',
        (e) => {
            if (e.pointerType === 'touch') return;
            // Над окном у правого края (помощник, плавающее окно) — его собственный бегунок:
            // бегунок страницы рядом с ним давал две параллельные полосы.
            const near =
                window.innerWidth - e.clientX <= EDGE_PX && !overWindowAt(e.clientX, e.clientY);
            if (near !== hovering) {
                hovering = near;
                if (near) {
                    render();
                    show();
                } else show();
            }
        },
        { passive: true },
    );
    document.addEventListener('pointerleave', () => {
        hovering = false;
        show();
    });

    thumb.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        drag = { startY: e.clientY, startOffset: geo.offset };
        bar.dataset.dragging = 'true';
        thumb.setPointerCapture?.(e.pointerId);
    });
    thumb.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const m = metrics();
        const top = scrollTopForThumbOffset({
            viewport: m.viewport,
            content: m.content,
            thumbOffset: drag.startOffset + (e.clientY - drag.startY),
            thumbSize: geo.size,
        });
        window.scrollTo({ top, behavior: 'instant' });
    });
    const endDrag = (e) => {
        if (!drag) return;
        drag = null;
        bar.dataset.dragging = 'false';
        thumb.releasePointerCapture?.(e.pointerId);
        show();
    };
    thumb.addEventListener('pointerup', endDrag);
    thumb.addEventListener('pointercancel', endDrag);

    // Щелчок по дорожке — на экран в сторону щелчка (как у системной полосы).
    bar.addEventListener('pointerdown', (e) => {
        if (e.target !== bar || e.button !== 0) return;
        e.preventDefault();
        const dir = e.clientY < geo.offset ? -1 : 1;
        window.scrollBy({ top: dir * window.innerHeight * 0.9, behavior: 'smooth' });
    });

    render();
    installed = { bar, thumb, refresh: render };
    return installed;
}

/**
 * Главные области прокрутки окон (форма закладки, просмотр, настройки и т. д.) ведут себя так же,
 * как окно: системная полоса скрыта (css/components/scrollbar.css), а тонкий бегунок поверх
 * контента появляется только при прокрутке или у правого края области и гаснет через 1,1 с.
 * Раньше полоса висела всё время, пока фокус был внутри формы (:focus-within), и сужала поля на 8 px.
 * Один общий бегунок на все области: слушатели делегированы, на каждое окно ничего не вешается.
 */
export const OVERLAY_SCROLL_AREA_SELECTOR =
    '.mw-scroll, .mw-panel.mw-selfscroll, .modal-content-area, .modal-scroll-cue, [data-overlay-scroll]';

let areasInstalled = null;

export function initOverlayScrollAreas() {
    if (areasInstalled || typeof document === 'undefined') return areasInstalled;
    const bar = document.createElement('div');
    bar.className = 'app-overlay-scrollbar app-overlay-scrollbar--area';
    bar.setAttribute('aria-hidden', 'true');
    bar.dataset.visible = 'false';
    bar.dataset.scrollable = 'false';
    const thumb = document.createElement('div');
    thumb.className = 'app-overlay-scrollbar__thumb';
    bar.appendChild(thumb);
    document.body.appendChild(bar);

    let area = null;
    let geo = { scrollable: false, size: 0, offset: 0 };
    let hideTimer = 0;
    let raf = 0;
    let hovering = false;
    let drag = null;
    const INSET = 4;

    const areaOf = (node) =>
        node && node.nodeType === 1 ? node.closest(OVERLAY_SCROLL_AREA_SELECTOR) : null;
    let watch = 0;
    const hide = () => {
        bar.dataset.visible = 'false';
        clearInterval(watch);
        watch = 0;
    };
    /** Область на экране: окно могли закрыть или спрятать под другим, пока указатель стоит на бегунке. */
    const areaShown = () =>
        !!area?.isConnected &&
        (typeof area.checkVisibility !== 'function' ||
            area.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
    const render = () => {
        raf = 0;
        const rect = areaShown() ? area.getBoundingClientRect() : null;
        if (!rect || rect.height < 40 || rect.width < 40) {
            geo = { scrollable: false, size: 0, offset: 0 };
            bar.dataset.scrollable = 'false';
            hide();
            return;
        }
        const track = Math.max(0, rect.height - INSET * 2);
        geo = overlayThumbGeometry({
            viewport: area.clientHeight,
            content: area.scrollHeight,
            scrollTop: area.scrollTop,
            track,
        });
        bar.dataset.scrollable = geo.scrollable ? 'true' : 'false';
        if (!geo.scrollable) {
            hide();
            return;
        }
        bar.style.top = `${rect.top + INSET}px`;
        bar.style.height = `${track}px`;
        bar.style.left = `${rect.right - 14}px`;
        thumb.style.height = `${geo.size}px`;
        thumb.style.transform = `translateY(${geo.offset}px)`;
    };
    const schedule = () => {
        if (!raf) raf = requestAnimationFrame(render);
    };
    const show = () => {
        if (!geo.scrollable) return;
        bar.dataset.visible = 'true';
        if (!watch)
            watch = window.setInterval(() => {
                if (areaShown()) return;
                hovering = false;
                hide();
            }, 200);
        clearTimeout(hideTimer);
        hideTimer = window.setTimeout(() => {
            if (!hovering && !drag) hide();
        }, HIDE_DELAY_MS);
    };
    const activate = (el) => {
        if (el === area) return;
        area = el;
        hide();
    };

    document.addEventListener(
        'scroll',
        (e) => {
            const t = e.target;
            if (!t || t.nodeType !== 1 || !t.matches(OVERLAY_SCROLL_AREA_SELECTOR)) {
                // Окно с открытой областью сдвинулось (прокрутка страницы) — бегунок за ним.
                if (area && bar.dataset.visible === 'true') schedule();
                return;
            }
            activate(t);
            render();
            show();
        },
        { capture: true, passive: true },
    );
    window.addEventListener('resize', schedule, { passive: true });

    document.addEventListener(
        'pointermove',
        (e) => {
            if (e.pointerType === 'touch' || drag) return;
            if (e.target === bar || e.target === thumb) return;
            const el = areaOf(e.target);
            let near = false;
            if (el) {
                const r = el.getBoundingClientRect();
                near = r.right - e.clientX <= EDGE_PX && e.clientX <= r.right;
            }
            if (near) activate(el);
            if (near !== hovering) {
                hovering = near;
                if (near) render();
                show();
            }
        },
        { passive: true },
    );
    bar.addEventListener('pointerenter', () => {
        hovering = true;
        show();
    });
    // Колесо над бегунком области прокручивает саму область, а не страницу под ним.
    bar.addEventListener(
        'wheel',
        (e) => {
            if (!area?.isConnected) return;
            e.preventDefault();
            area.scrollBy({ top: e.deltaY, left: 0, behavior: 'instant' });
        },
        { passive: false },
    );
    bar.addEventListener('pointerleave', () => {
        hovering = false;
        show();
    });

    thumb.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !area) return;
        e.preventDefault();
        e.stopPropagation();
        drag = { startY: e.clientY, startOffset: geo.offset };
        bar.dataset.dragging = 'true';
        thumb.setPointerCapture?.(e.pointerId);
    });
    thumb.addEventListener('pointermove', (e) => {
        if (!drag || !area) return;
        area.scrollTop = scrollTopForThumbOffset({
            viewport: area.clientHeight,
            content: area.scrollHeight,
            thumbOffset: drag.startOffset + (e.clientY - drag.startY),
            thumbSize: geo.size,
            track: parseFloat(bar.style.height) || area.clientHeight,
        });
    });
    const endDrag = (e) => {
        if (!drag) return;
        drag = null;
        bar.dataset.dragging = 'false';
        thumb.releasePointerCapture?.(e.pointerId);
        show();
    };
    thumb.addEventListener('pointerup', endDrag);
    thumb.addEventListener('pointercancel', endDrag);
    bar.addEventListener('pointerdown', (e) => {
        if (e.target !== bar || e.button !== 0 || !area) return;
        e.preventDefault();
        const y = e.clientY - bar.getBoundingClientRect().top;
        area.scrollBy({ top: (y < geo.offset ? -1 : 1) * area.clientHeight * 0.9, behavior: 'smooth' });
    });

    areasInstalled = { bar, thumb, refresh: render };
    return areasInstalled;
}
