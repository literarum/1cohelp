/**
 * Запись раздела: алгоритм, регламент, ссылка, внешний ресурс, избранное, напоминание.
 *
 * Разметка одна и та же для плиток и списка; вид задаёт контейнер (data-records + data-view),
 * оформление — css/components/records.css. Поэтому смена вида не пересобирает раздел,
 * а разделы не заводят своих вариантов карточки.
 */

import { escapeHtml } from '../../utils/html.js';

/** Цвет значка: по разделу или по смыслу записи. */
export const TONES = Object.freeze({
    violet: '#7c3aed',
    blue: '#2563eb',
    cyan: '#0e7490',
    green: '#15803d',
    amber: '#b45309',
    orange: '#c2410c',
    red: '#dc2626',
    pink: '#be185d',
    gray: '#64748b',
});
export const toneStyle = (tone) => `--rec-tone:${TONES[tone] || tone || TONES.gray}`;

/** Короткая подпись под записью: значок и текст. html — уже готовая безопасная разметка. */
function metaHtml({ icon, text, html, tone, title }) {
    const cls = `rec-meta-item${tone ? ` is-${tone}` : ''}`;
    const ic = icon ? `<i class="${icon}" aria-hidden="true"></i>` : '';
    return `<span class="${cls}"${title ? ` title="${escapeHtml(title)}"` : ''}>${ic}${html ?? escapeHtml(text)}</span>`;
}

/**
 * Содержимое записи.
 * @param {object} o
 * @param {string} o.icon класс значка Font Awesome
 * @param {string} [o.tone] имя из TONES или цвет CSS
 * @param {string} [o.lead] своя разметка вместо значка (кнопка «Выполнено»)
 * @param {string} o.title название — обычный текст
 * @param {string} [o.heading] уровень заголовка
 * @param {string} [o.text] пояснение — обычный текст
 * @param {string} [o.textHtml] пояснение — готовая безопасная разметка
 * @param {({icon?: string, text?: string, html?: string, tone?: string, title?: string} | null | false)[]} [o.meta]
 * @param {string} [o.actions] кнопки: видны при наведении, фокусе и на сенсорном экране
 * @param {string} [o.actionsClass] класс, по которому модуль находит свои кнопки
 * @param {string} [o.action] data-action нажатия на запись
 */
export function recordHtml(o) {
    const h = o.heading || 'h3';
    const title = escapeHtml(o.title || 'Без названия');
    const text = o.textHtml ?? (o.text ? escapeHtml(o.text) : '');
    const meta = (o.meta || []).filter(Boolean).map(metaHtml).join('');
    const lead =
        o.lead ??
        `<span class="rec-icon" style="${toneStyle(o.tone)}" aria-hidden="true"><i class="${o.icon}"></i></span>`;
    return `${lead}<div class="rec-main"${o.action ? ` data-action="${o.action}"` : ''}><${h} class="rec-title" title="${title}">${title}</${h}>${
        text ? `<p class="rec-text">${text}</p>` : ''
    }${meta ? `<div class="rec-meta">${meta}</div>` : ''}</div>${
        o.actions ? `<div class="rec-actions ${o.actionsClass || ''}">${o.actions}</div>` : ''
    }`;
}

/** Кнопка записи: только значок, подпись — в подсказке. */
export function recordAction({ icon, label, action = '', cls = '', data = '' }) {
    return `<button type="button" class="rec-btn ${cls}"${action ? ` data-action="${action}"` : ''} ${data} title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"><i class="${icon}" aria-hidden="true"></i></button>`;
}
export const editAction = (cls = '') =>
    recordAction({ icon: 'fas fa-pen', label: 'Редактировать', action: 'edit', cls });
export const deleteAction = (cls = '') =>
    recordAction({
        icon: 'fas fa-trash',
        label: 'Удалить',
        action: 'delete',
        cls: `rec-btn--danger ${cls}`,
    });

/** Ряд фильтров-«таблеток» с числом записей. */
export function pillsHtml(items, active) {
    return items
        .map(
            ({ id, label, count }) =>
                `<button type="button" class="rec-pill" data-pill="${escapeHtml(id)}" aria-pressed="${id === active}">${escapeHtml(label)}<span>${count}</span></button>`,
        )
        .join('');
}
