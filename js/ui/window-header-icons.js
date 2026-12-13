'use strict';

import { findPanel } from './modal-windows.js';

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
 *
 * Значок у заголовка — одна плитка (как кнопки шапки, 2.25rem, мягкий фон основного цвета).
 * Было три варианта: отдельная плитка рядом, мелкий цветной значок внутри заголовка, без значка.
 *  - отдельная плитка остаётся на месте и получает класс `win-hicon`;
 *  - значок внутри заголовка скрывается (`win-hicon-src`), его глиф рисует ::before заголовка;
 *  - окну без значка глиф берётся из WINDOW_ICONS (или общий значок окна).
 * Глиф — в CSS-переменных заголовка, поэтому переживает замену текста заголовка (textContent).
 *
 * Блок шапки (`win-hblock`) — единые поля 1rem × 1.25rem и разделитель снизу. Шапка всегда во всю
 * ширину окна: если она стоит внутри блока с отступами (тело формы, карточка с p-1.5), эти отступы
 * вычисляются и шапка вытягивается к краям отрицательными полями (--win-hblock-il/ir/it).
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

/** Значки окон, у которых в разметке значка нет: те же, что у разделов и кнопок приложения. */
export const WINDOW_ICONS = Object.freeze({
    bookmarkDetailModal: 'fa-bookmark',
    reglamentDetailModal: 'fa-file-alt',
    algorithmModal: 'fa-list-ol',
    addModal: 'fa-list-ol',
    editModal: 'fa-list-ol',
    customizeUIModal: 'fa-cog',
    engineeringCockpitModal: 'fa-microchip',
    whatsNewModal: 'fa-bullhorn',
});
const FALLBACK_ICON = 'fa-window-maximize';

/** Отдельная плитка-значок перед заголовком (или перед блоком «заголовок + подзаголовок»). */
function tileBefore(heading, modal) {
    for (let el = heading, d = 0; el && el !== modal && d < 3; el = el.parentElement, d += 1) {
        const p = el.previousElementSibling;
        if (
            p &&
            p.tagName !== 'BUTTON' &&
            !p.textContent.trim() &&
            p.querySelector('i, svg') &&
            !p.querySelector('button, input')
        ) {
            return p;
        }
        if (p) return null; // перед заголовком что-то другое — плитки нет
    }
    return null;
}

/** Глиф значка Font Awesome: символ, шрифт и насыщенность его ::before. */
function glyphOf(i) {
    if (typeof getComputedStyle !== 'function') return null;
    const cs = getComputedStyle(i, '::before');
    const content = cs && cs.content;
    if (!content || content === 'none' || content === 'normal' || content === '""') return null;
    return { content, font: cs.fontFamily, weight: cs.fontWeight };
}

function glyphOfClass(cls) {
    const i = document.createElement('i');
    i.className = `fas ${cls}`;
    i.setAttribute('aria-hidden', 'true');
    i.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
    document.body.append(i);
    const g = glyphOf(i);
    i.remove();
    return g;
}

/** Плитка-значок у заголовка окна (см. описание модуля). */
function markTitleIcon(modal, heading) {
    // Плитку модуль может добавить позже (form-modal-kit оборачивает заголовок при показе):
    // проверяем её на каждом проходе и тогда снимаем нарисованную заголовком.
    const tile = tileBefore(heading, modal);
    if (tile) {
        tile.classList.add('win-hicon');
        if (heading.classList.contains('has-win-hicon')) {
            heading.classList.remove('has-win-hicon');
            ['--win-hicon-glyph', '--win-hicon-font', '--win-hicon-weight'].forEach((k) =>
                heading.style.removeProperty(k),
            );
            heading
                .querySelectorAll('.win-hicon-src')
                .forEach((i) => i.classList.remove('win-hicon-src'));
        }
        return;
    }
    if (heading.classList.contains('has-win-hicon')) return;
    const inner = heading.querySelector('i, svg');
    let glyph = null;
    if (inner && inner.tagName === 'I') {
        glyph = glyphOf(inner);
        if (glyph) inner.classList.add('win-hicon-src');
    }
    if (!glyph) glyph = glyphOfClass(WINDOW_ICONS[modal.id] || FALLBACK_ICON);
    if (!glyph) return; // шрифт значков не загружен — оставляем как есть
    heading.style.setProperty('--win-hicon-glyph', glyph.content);
    heading.style.setProperty('--win-hicon-font', glyph.font);
    heading.style.setProperty('--win-hicon-weight', glyph.weight);
    heading.classList.add('has-win-hicon');
}

const px = (v) => parseFloat(v) || 0;

function hasBox(el) {
    const cs = getComputedStyle(el);
    return (
        px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.paddingLeft) + px(cs.paddingRight) > 0 ||
        px(cs.borderBottomWidth) > 0
    );
}

/** Карточка окна — так же, как её находит оконный режим (сверху вниз, первый непрозрачный блок). */
function panelOf(modal, from) {
    let panel = null;
    try {
        panel = findPanel(modal);
    } catch {
        panel = null;
    }
    return panel && panel.contains(from) ? panel : null;
}

/**
 * Блок шапки: первый предок заголовка с полями или разделителем. Если это всё тело окна
 * (выше HEADER_MAX_H), шапка — его дочерний блок с заголовком, а поля тела — «вкладыш».
 */
function headerBlockOf(modal, heading) {
    const panel = panelOf(modal, heading);
    if (!panel) return null;
    // Уже размечено на прошлом проходе: поля блока теперь наши, заново не определяем.
    const marked = heading.closest('.win-hblock');
    if (marked && panel.contains(marked)) {
        return {
            block: marked,
            panel,
            inset: marked.classList.contains('win-hblock--inset'),
            again: true,
        };
    }
    let prev = heading;
    for (
        let el = heading.parentElement;
        el && el !== panel && el !== modal;
        el = el.parentElement
    ) {
        if (hasBox(el)) {
            if (el.offsetHeight > HEADER_MAX_H) return { block: prev, panel, inset: true };
            return { block: el, panel, inset: false };
        }
        prev = el;
    }
    return prev !== heading ? { block: prev, panel, inset: true } : null;
}

function isSkippable(el) {
    if (el.classList.contains('modal-sheet-handle') || el.matches('mw-frame, .mw-frame'))
        return true;
    const cs = getComputedStyle(el);
    return cs.display === 'none' || cs.position === 'absolute' || cs.position === 'fixed';
}

/** Единые поля шапки; отступы предков до карточки компенсируются отрицательными полями. */
function markHeaderBlock(modal, heading) {
    const found = headerBlockOf(modal, heading);
    if (!found) return;
    const { block, panel, inset, again } = found;
    let il = 0;
    let ir = 0;
    let it = 0;
    let atTop = true;
    let child = block;
    for (let el = block.parentElement; el; el = el.parentElement) {
        const cs = getComputedStyle(el);
        il += px(cs.paddingLeft);
        ir += px(cs.paddingRight);
        if (atTop) {
            let first = el.firstElementChild;
            while (first && first !== child && isSkippable(first)) first = first.nextElementSibling;
            if (first === child) it += px(cs.paddingTop);
            else atTop = false;
        }
        if (el === panel) break;
        child = el;
    }
    if (!again) {
        block.classList.add('win-hblock');
        // Единая высота: блочная шапка становится колонкой, содержимое центрируется по вертикали.
        block.classList.toggle('win-hblock--stack', getComputedStyle(block).display === 'block');
        block.classList.toggle('win-hblock--inset', inset);
        // Разделитель снизу — у шапок, где его не было (шапка внутри тела формы).
        block.classList.toggle(
            'win-hblock--border',
            px(getComputedStyle(block).borderBottomWidth) === 0,
        );
    }
    block.style.setProperty('--win-hblock-il', `${il}px`);
    block.style.setProperty('--win-hblock-ir', `${ir}px`);
    block.style.setProperty('--win-hblock-it', `${atTop ? it : 0}px`);
    // Подзаголовок в шапке — в одну строку; полный текст во всплывающей подсказке.
    block.querySelectorAll(SUBTITLE_SEL).forEach((p) => {
        const text = (p.textContent || '').replace(/\s+/g, ' ').trim();
        if (text && !p.hasAttribute('title')) p.setAttribute('title', text);
    });
}

const SUBTITLE_SEL = '.form-modal-subtitle, .ac-head-desc';

/** Полное название во всплывающей подсказке: в узком окне заголовок обрезается многоточием. */
function syncTitleTip(heading) {
    if (heading.hasAttribute('title') && !heading.hasAttribute('data-win-tip')) return;
    const text = (heading.textContent || '').replace(/\s+/g, ' ').trim();
    if (text) {
        heading.setAttribute('title', text);
        heading.setAttribute('data-win-tip', '');
    } else if (heading.hasAttribute('data-win-tip')) {
        heading.removeAttribute('title');
        heading.removeAttribute('data-win-tip');
    }
}

const CLOSE_ICON = /(^|\s)fa-(times|xmark|close)(\s|$)/;
const DANGER_ICON = /(^|\s)fa-(trash|trash-alt|trash-can)(\s|$)/;

/** Помечает кнопки-значки шапки окна. Можно вызывать повторно: шапка дорисовывается асинхронно. */
export function markHeaderIcons(modal) {
    const { heading, buttons: btns } = findWindowHeader(modal);
    if (heading) {
        heading.classList.add('win-htitle');
        syncTitleTip(heading);
        markTitleIcon(modal, heading);
        if (typeof getComputedStyle === 'function') markHeaderBlock(modal, heading);
    }
    btns.forEach((b) => {
        const icon = b.querySelector('i, svg');
        const iconCls = icon ? String(icon.getAttribute('class') || '') : '';
        b.classList.add('win-hbtn');
        // Группа кнопок шапки не сжимается (кроме ряда с полем добавочного в «Настройках»).
        const group = b.parentElement;
        if (group && !group.querySelector('.employee-extension-field'))
            group.classList.add('win-hgroup');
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
