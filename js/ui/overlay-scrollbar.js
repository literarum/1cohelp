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
    const show = () => {
        if (!geo.scrollable) return;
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
            show();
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
            const near = window.innerWidth - e.clientX <= EDGE_PX;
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
