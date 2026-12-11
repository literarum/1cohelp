'use strict';

/**
 * Единый вид значков в шапках окон.
 *
 * Шапки окон написаны в разных модулях в разное время: кнопки-значки были от 12×22 до 32×32 px,
 * значки 11–16 px, скругление от 0 до круга, у части кнопок не было подложки при наведении.
 * Здесь кнопки-значки шапки (только значок, без текста) помечаются классом `win-hbtn`,
 * а вид задаёт css/components/window-header-icons.css: одна площадка 2.25rem, скругление 0.75rem,
 * значок 0.875rem (крестик — 1rem), цвета из токенов темы.
 *
 * Смысловые цвета сохраняются: «Удалить» остаётся красным (`win-hbtn--danger`),
 * звезда избранного — жёлтой (цвет задан на самом значке).
 */

const HEADER_MAX_H = 160;
const MAX_DEPTH = 4;

function isIconOnly(btn) {
    if (btn.textContent.trim()) return false;
    return !!btn.querySelector('i, svg');
}

function ownedBy(el, modal) {
    const owner = el.closest('[role="dialog"], [role="alertdialog"]');
    return !owner || owner === modal || !modal.contains(owner);
}

function iconButtonsIn(row, modal) {
    return Array.from(row.querySelectorAll('button, [role="button"]')).filter(
        (b) =>
            ownedBy(b, modal) &&
            !b.closest('.mw-frame, mw-frame, .mw-bar, input, select, textarea') &&
            isIconOnly(b),
    );
}

/** Строка шапки окна: ближайший к заголовку блок с кнопками, не выше HEADER_MAX_H. */
export function findHeaderIconButtons(modal) {
    if (!modal || typeof modal.querySelectorAll !== 'function') return [];
    const heading = Array.from(modal.querySelectorAll('h1, h2, h3')).find((h) => ownedBy(h, modal));
    if (!heading) return [];
    let row = heading.parentElement;
    for (let depth = 0; row && row !== modal && depth < MAX_DEPTH; depth += 1) {
        // offsetHeight не зависит от transform анимации появления; 0 — окно ещё не разложено (jsdom).
        if (row.offsetHeight > HEADER_MAX_H) return [];
        const btns = iconButtonsIn(row, modal);
        if (btns.length) return btns;
        row = row.parentElement;
    }
    return [];
}

const CLOSE_ICON = /(^|\s)fa-(times|xmark|close)(\s|$)/;
const DANGER_ICON = /(^|\s)fa-(trash|trash-alt|trash-can)(\s|$)/;

/** Помечает кнопки-значки шапки окна. Можно вызывать повторно: шапка дорисовывается асинхронно. */
export function markHeaderIcons(modal) {
    const btns = findHeaderIconButtons(modal);
    btns.forEach((b) => {
        const icon = b.querySelector('i, svg');
        const iconCls = icon ? String(icon.getAttribute('class') || '') : '';
        b.classList.add('win-hbtn');
        // Центрирование значка: блочные кнопки (p-2 inline-block) становятся inline-flex.
        // Через класс, а не CSS: так .hidden и правила модулей, прячущие кнопку, по-прежнему сильнее.
        if (!b.classList.contains('inline-flex') && !b.classList.contains('flex')) {
            b.classList.remove('inline-block', 'block');
            b.classList.add('inline-flex');
        }
        b.classList.toggle('win-hbtn--close', CLOSE_ICON.test(iconCls));
        b.classList.toggle(
            'win-hbtn--danger',
            DANGER_ICON.test(iconCls) || /(^|\s)text-red-\d00(\s|$)/.test(b.className),
        );
    });
    return btns.length;
}

/** Сразу и после дорисовки шапки (избранное, напоминание и т. п. появляются чуть позже). */
export function scheduleHeaderIcons(modal) {
    markHeaderIcons(modal);
    if (typeof requestAnimationFrame === 'function')
        requestAnimationFrame(() => markHeaderIcons(modal));
    setTimeout(() => markHeaderIcons(modal), 400);
}
