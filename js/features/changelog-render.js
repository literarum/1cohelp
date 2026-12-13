'use strict';

/**
 * Общая разметка журнала изменений (окно «Что нового» и полный журнал): строки изменений,
 * метки типов, бейджи версий. Все пользовательские строки экранируются.
 */

import { escapeHtml } from '../utils/html.js';
import {
    CHANGE_TYPES,
    formatDate,
    groupByType,
    relativeDate,
    splitHighlight,
} from './changelog-model.js';

/** Текст с подсветкой найденных слов. */
export function highlightHtml(text, terms) {
    return splitHighlight(text, terms)
        .map((p) =>
            p.hit ? `<mark class="cl-mark">${escapeHtml(p.text)}</mark>` : escapeHtml(p.text),
        )
        .join('');
}

/** Значок типа изменения (цвет задаёт класс cl-type--<type>). */
export function typeIconHtml(type) {
    const meta = CHANGE_TYPES[type];
    return `<span class="cl-type-icon cl-type--${type}" aria-hidden="true"><i class="fas ${meta.icon}"></i></span>`;
}

/** Строка изменения: область + текст. */
export function changeItemHtml(change, terms = []) {
    // Без пробелов между тегами: отступ после метки задаётся только CSS.
    return `<li class="cl-change" data-change-id="${escapeHtml(change.id)}"><span class="cl-area">${highlightHtml(change.area, terms)}</span><span class="cl-change__text">${highlightHtml(change.text, terms)}</span></li>`;
}

/**
 * Изменения, сгруппированные по типам.
 * @param {Array} changes
 * @param {{ terms?: string[], limit?: number }} [opts] limit — показать не больше N строк всего
 * @returns {{ html: string, hidden: number }}
 */
export function groupedChangesHtml(changes, opts = {}) {
    const { terms = [], limit = Infinity } = opts;
    let left = limit;
    let hidden = 0;
    const blocks = [];
    for (const g of groupByType(changes)) {
        const items = g.items.slice(0, Math.max(0, left));
        hidden += g.items.length - items.length;
        left -= items.length;
        if (!items.length) continue;
        blocks.push(`<section class="cl-group cl-group--${g.type}">
            <h4 class="cl-group__title">${typeIconHtml(g.type)}<span>${escapeHtml(g.meta.plural)}</span><span class="cl-group__count">${g.items.length}</span></h4>
            <ul class="cl-changes">${items.map((c) => changeItemHtml(c, terms)).join('')}</ul>
        </section>`);
    }
    return { html: blocks.join(''), hidden };
}

/** Бейдж версии: «v4.0.0». */
export function versionBadgeHtml(release) {
    return `<span class="cl-version cl-version--${release.kind.id}">v${escapeHtml(release.version)}</span>`;
}

/** Дата: «13 декабря 2026 · сегодня». */
export function dateHtml(release, now) {
    const rel = relativeDate(release.date, now);
    return `<time class="cl-date" datetime="${escapeHtml(release.date)}">${escapeHtml(formatDate(release.date))}${
        rel ? ` <span class="cl-date__rel">· ${escapeHtml(rel)}</span>` : ''
    }</time>`;
}
