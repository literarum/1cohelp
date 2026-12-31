'use strict';

/**
 * Поле шага алгоритма с оформлением: описание, пример, дополнительная информация.
 *
 * Обычный текст поля остаётся в записи, как и раньше: по нему работают поиск, помощник,
 * копирование и слияние баз. Разметка хранится рядом и только если оформление действительно
 * задано. Редактор — единый движок (rich-text-engine.js); подключается, когда шаг раскрывают.
 */

import { mountRichTextEditor } from '../features/rich-text-engine.js';
import { bookmarkHtmlToText, sanitizeBookmarkHtml } from '../features/bookmark-rich-text.js';

/** Подключённые редакторы: прежняя форма перерисована — её редакторы снимают обработчики. */
const mounted = new Set();
let seq = 0;

/** Есть ли в разметке оформление (а не просто абзацы и автоматические ссылки). */
export function hasStepFormatting(html) {
    if (!html) return false;
    const t = document.createElement('template');
    t.innerHTML = html;
    return [...t.content.querySelectorAll('*')].some((el) => {
        if (el.getAttribute('style')) return true;
        if (el.matches('p, div, br')) return false;
        if (!el.matches('a')) return true;
        const same = (s) =>
            String(s || '')
                .replace(/^https?:\/\//i, '')
                .replace(/\/$/, '');
        return same(el.getAttribute('href')) !== same(el.textContent);
    });
}

/** Сохранённая разметка, готовая к показу; пусто — показывать обычный текст. */
export function safeStepHtml(value) {
    if (typeof value !== 'string' || !value.trim()) return '';
    const html = sanitizeBookmarkHtml(value);
    return bookmarkHtmlToText(html) ? html : '';
}

const stateOf = (stepDiv, key) => {
    stepDiv._richFields ??= {};
    return (stepDiv._richFields[key] ??= {});
};

/**
 * Заполнить поле формы.
 * @param {HTMLElement} stepDiv
 * @param {string} selector текстовое поле внутри шага
 * @param {{ text?: string, html?: string, editorHtml?: string }} value editorHtml — вид текста
 *   в редакторе, если он богаче обычного текста, но оформлением не считается (простой список)
 */
export function fillRichField(stepDiv, selector, { text = '', html = '', editorHtml = '' } = {}) {
    const plain = stepDiv?.querySelector(selector);
    if (!plain) return;
    const state = stateOf(stepDiv, selector);
    plain.value = text;
    state.text = plain.value;
    state.html = typeof html === 'string' ? html : '';
    state.editorHtml = state.html || editorHtml;
    if (state.api) open(state);
}

function open(state) {
    state.api.setContent({ text: state.text, html: state.editorHtml || '' });
    state.opened = state.input.value;
}

/** Подключить редактор к полю (повторный вызов ничего не делает). */
export function ensureRichField(stepDiv, selector, options) {
    const plain = stepDiv?.querySelector?.(selector);
    if (!plain) return;
    const state = stateOf(stepDiv, selector);
    if (state.api) return;
    for (const old of mounted) {
        // Шаг, ещё не вставленный в форму, — новый, а не убранный.
        if (old.fresh || old.div.isConnected) continue;
        old.api.destroy();
        mounted.delete(old);
    }
    const n = ++seq;
    try {
        const api = mountRichTextEditor(plain, {
            htmlName: `stepRichHtml${n}`,
            editorId: `stepRichEditor${n}`,
            storeKey: `_stepRichEditor${n}`,
            ...options,
        });
        if (!api) return;
        state.api = api;
        state.input = stepDiv.querySelector(`#stepRichHtml${n}`);
        state.text ??= plain.value;
        open(state);
        const entry = { div: stepDiv, api, fresh: true };
        setTimeout(() => (entry.fresh = false));
        mounted.add(entry);
    } catch (error) {
        console.warn('[step-rich-field] редактор не подключён:', error);
    }
}

/**
 * Содержимое поля. Пока текст не меняли, возвращается ровно то, что было в записи (touched:
 * false), — форма не считается изменённой от одного открытия шага.
 * @returns {{ text: string, html: string, touched: boolean }}
 */
export function readRichField(stepDiv, selector) {
    const plain = stepDiv?.querySelector(selector);
    const state = stepDiv?._richFields?.[selector] || {};
    const value = plain ? plain.value : '';
    if (!state.input) {
        const touched = value !== (state.text ?? '');
        return { text: value.trim(), html: touched ? '' : state.html || '', touched };
    }
    if (state.input.value === state.opened)
        return { text: (state.text ?? value).trim(), html: state.html || '', touched: false };
    return { text: value.trim(), html: sanitizeBookmarkHtml(state.input.value), touched: true };
}
