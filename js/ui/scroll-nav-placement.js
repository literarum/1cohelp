'use strict';

/**
 * Кнопки «вверх/вниз» не прячутся под помощником и плавающими окнами: если окно занимает их
 * место, они встают слева от него, а когда места нет — у левого края.
 */

const GAP = 14;

/**
 * @param {{w: number, right: number}} btn ширина кнопок и обычный отступ справа
 * @param {{top: number, bottom: number}} band полоса по высоте, где стоят кнопки
 * @param {Array<{left: number, right: number, top: number, bottom: number}>} rects окна
 * @returns {number} отступ справа, px
 */
export function navRight(btn, band, rects, viewport) {
    let right = btn.right;
    const busy = rects
        .filter((r) => r.bottom > band.top && r.top < band.bottom)
        .sort((a, b) => b.right - a.right);
    for (const r of busy) {
        const x2 = viewport - right;
        if (r.right > x2 - btn.w - GAP && r.left < x2 + GAP) right = viewport - r.left + GAP;
    }
    return right + btn.w + GAP > viewport ? viewport - btn.w - GAP : right;
}

export function initScrollNavPlacement(container) {
    const panel = () => document.getElementById('noviceAssistantPanel');
    let frame = 0;
    const place = () => {
        frame = 0;
        container.style.right = '';
        const b = container.getBoundingClientRect();
        if (!b.width) return;
        const rects = [panel(), ...document.querySelectorAll('.mw-floating > .mw-panel')]
            .filter((el) => el && el.getClientRects().length)
            .map((el) => el.getBoundingClientRect());
        if (!rects.length) return;
        const viewport = document.documentElement.clientWidth;
        const base = viewport - b.right;
        const right = navRight({ w: b.width, right: base }, b, rects, viewport);
        if (Math.round(right) !== Math.round(base))
            container.style.right = `${Math.round(right)}px`;
    };
    const schedule = () => {
        if (!frame) frame = requestAnimationFrame(place);
    };
    // Перетаскивание и закрепление помощника кончаются отпусканием кнопки мыши или сменой
    // классов/переменных <html>.
    document.addEventListener('pointerup', schedule, { passive: true });
    new MutationObserver(schedule).observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'style'],
    });
    window.addEventListener('resize', schedule, { passive: true });
    return schedule;
}
