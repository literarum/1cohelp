'use strict';

/**
 * Единый вид шапок окон: значки и заголовок.
 *
 * Шапки окон написаны в разных модулях в разное время: кнопки-значки были от 12×22 до 32×32 px,
 * значки 11–16 px, скругление от 0 до круга, у части кнопок не было подложки при наведении.
 * Здесь кнопки-значки шапки (только значок, без текста) помечаются классом `win-hbtn`,
 * а вид задаёт css/components/window-header-icons.css: одна площадка 2.25rem, скругление 0.75rem,
 * значок 0.875rem (крестик — 1rem), цвета из токенов темы.
 *
 * Смысловые цвета сохраняются: «Удалить» остаётся красным (`win-hbtn--danger`),
 * звезда избранного — жёлтой (цвет задан на самом значке).
 *
 * Заголовок окна в найденной шапке помечается классом `win-htitle`: размеры заголовков были
 * от 13.4 до 19.2 px и разной насыщенности (600/700) — теперь один размер 1.125rem, вес 600.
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

/**
 * Шапка окна: первый заголовок самого окна (не вложенного подтверждения) и ближайший к нему
 * блок с кнопками-значками, не выше HEADER_MAX_H. Нет такого блока — это не шапка.
 */
export function findWindowHeader(modal) {
    const none = { heading: null, buttons: [] };
    if (!modal || typeof modal.querySelectorAll !== 'function') return none;
    const heading = Array.from(modal.querySelectorAll('h1, h2, h3')).find((h) => ownedBy(h, modal));
    if (!heading) return none;
    let row = heading.parentElement;
    for (let depth = 0; row && row !== modal && depth < MAX_DEPTH; depth += 1) {
        // offsetHeight не зависит от transform анимации появления; 0 — окно ещё не разложено (jsdom).
        if (row.offsetHeight > HEADER_MAX_H) return none;
        const buttons = iconButtonsIn(row, modal);
        if (buttons.length) return { heading, buttons };
        row = row.parentElement;
    }
    return none;
}

/** Кнопки-значки шапки окна. */
export function findHeaderIconButtons(modal) {
    return findWindowHeader(modal).buttons;
}

const CLOSE_ICON = /(^|\s)fa-(times|xmark|close)(\s|$)/;
const DANGER_ICON = /(^|\s)fa-(trash|trash-alt|trash-can)(\s|$)/;

/** Помечает кнопки-значки шапки окна. Можно вызывать повторно: шапка дорисовывается асинхронно. */
export function markHeaderIcons(modal) {
    const { heading, buttons: btns } = findWindowHeader(modal);
    if (heading) heading.classList.add('win-htitle');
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
