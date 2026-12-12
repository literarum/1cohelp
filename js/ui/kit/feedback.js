'use strict';

import { cx } from './recipe.js';
import { chip, empty, spinner } from './recipes.js';
import { h } from './dom.js';

/** Экранирование для HTML-шаблонов (строки ниже вставляются в разметку). */
const esc = (v) =>
    String(v ?? '').replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );

/**
 * Метка / бейдж: теги, счётчики, статусы.
 *   Chip.create({ label: 'Новая', tone: 'success' })      → <span>
 *   Chip.html({ label: tag, tone: 'primary', size: 'xs' }) → строка для шаблона
 */
export const Chip = Object.freeze({
    classes: (props = {}) => chip(props),
    create({ label = '', icon, tone, size, shape, class: extra, title } = {}) {
        return h(
            'span',
            { class: chip({ tone, size, shape, class: extra }), title },
            icon ? h('i', { class: cx(icon, label && 'mr-1'), 'aria-hidden': 'true' }) : null,
            label,
        );
    },
    html({ label = '', icon, tone, size, shape, class: extra, title } = {}) {
        const t = title ? ` title="${esc(title)}"` : '';
        const i = icon
            ? `<i class="${esc(cx(icon, label && 'mr-1'))}" aria-hidden="true"></i>`
            : '';
        return `<span class="${chip({ tone, size, shape, class: extra })}"${t}>${i}${esc(label)}</span>`;
    },
});

/**
 * Пустое состояние списка/раздела: значок, заголовок, пояснение, действие.
 *   container.replaceChildren(EmptyState.create({ icon: 'fa-bookmark', title: 'Нет закладок',
 *       text: 'Добавьте первую…', place: 'section' }));
 *   list.innerHTML = EmptyState.html({ title: 'Нет созданных папок', place: 'list' });
 */
export const EmptyState = Object.freeze({
    classes: (props = {}) => empty(props),
    create({ icon, title = '', text, action, place, class: extra, tag = 'div' } = {}) {
        return h(
            tag,
            { class: empty({ place, class: extra }), role: 'status' },
            icon
                ? h('i', { class: cx('fas', icon, 'ui-empty__icon'), 'aria-hidden': 'true' })
                : null,
            title ? h('div', { class: text || icon ? 'ui-empty__title' : null }, title) : null,
            text ? h('div', { class: 'ui-empty__text' }, text) : null,
            action ? h('div', { class: 'ui-empty__action' }, action) : null,
        );
    },
    /** Строка для шаблонов (текст экранируется; разметку действия передавайте через create). */
    html({ icon, title = '', text, place, class: extra, tag = 'div' } = {}) {
        const i = icon ? `<i class="fas ${esc(icon)} ui-empty__icon" aria-hidden="true"></i>` : '';
        const t = title
            ? text || icon
                ? `<div class="ui-empty__title">${esc(title)}</div>`
                : esc(title)
            : '';
        const x = text ? `<div class="ui-empty__text">${esc(text)}</div>` : '';
        return `<${tag} class="${empty({ place, class: extra })}" role="status">${i}${t}${x}</${tag}>`;
    },
});

/**
 * Индикатор загрузки. В режиме «Минимум» не вращается (ui-kit.css).
 *   Spinner.create({ size: 'lg', label: 'Загрузка…' })
 *   `${Spinner.html({ class: 'mr-2' })} Сохранение…`
 */
export const Spinner = Object.freeze({
    classes: (props = {}) => spinner(props),
    create({ size, label, class: extra } = {}) {
        const i = h('i', { class: spinner({ size, class: extra }), 'aria-hidden': 'true' });
        if (!label) return i;
        return h('span', { role: 'status', class: 'inline-flex items-center gap-2' }, i, label);
    },
    html({ size, label, class: extra } = {}) {
        const i = `<i class="${spinner({ size, class: extra })}" aria-hidden="true"></i>`;
        return label
            ? `<span role="status" class="inline-flex items-center gap-2">${i}${esc(label)}</span>`
            : i;
    },
});
