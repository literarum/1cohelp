'use strict';

/**
 * Описание шага алгоритма с оформлением.
 *
 * step.description — обычный текст, как и раньше: по нему работают поиск, помощник, копирование
 * и слияние баз. step.descriptionHtml — оформление, есть только если оно действительно задано.
 * Редактор — единый движок (rich-text-engine.js); подключается, когда шаг раскрывают.
 */

import { mountRichTextEditor } from '../features/rich-text-engine.js';
import { bookmarkHtmlToText, sanitizeBookmarkHtml } from '../features/bookmark-rich-text.js';
import { linkify } from '../utils/html.js';
import { formatExampleForTextarea } from '../utils/helpers.js';

const TOOLS = ['history', 'block', 'inline', 'inlineExtra', 'colors', 'lists', 'insert', 'clean'];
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

/** Оформление шага, готовое к показу; пусто — показывать обычный текст. */
export function stepRichHtml(step) {
    if (typeof step?.descriptionHtml !== 'string' || !step.descriptionHtml.trim()) return '';
    const html = sanitizeBookmarkHtml(step.descriptionHtml);
    return bookmarkHtmlToText(html) ? html : '';
}

/** HTML описания шага для просмотра (оформленный или обычный текст с ссылками). */
export function stepDescriptionViewHtml(step, className = '', empty = '') {
    const html = stepRichHtml(step);
    if (html)
        return `<div class="${className} step-rich-view bookmark-rich-content rich-text-view">${html}</div>`;
    return `<p class="${className}">${linkify(step?.description ?? empty)}</p>`;
}

/** Заполнить поле описания в форме шага. */
export function fillStepDescription(stepDiv, step) {
    const plain = stepDiv.querySelector('.step-desc');
    if (!plain) return;
    const text = step?.description ?? '';
    plain.value = typeof text === 'string' ? text : formatExampleForTextarea(text);
    stepDiv._descText = plain.value;
    stepDiv._descHtml = typeof step?.descriptionHtml === 'string' ? step.descriptionHtml : '';
}

/** Подключить редактор к раскрытому шагу (повторный вызов ничего не делает). */
export function ensureStepDescriptionEditor(stepDiv) {
    const plain = stepDiv?.querySelector?.('.step-desc');
    if (!plain || stepDiv._descEditor) return;
    // Прежняя форма перерисована: её редакторы снимают свои обработчики с документа.
    for (const old of mounted) {
        // Шаг, ещё не вставленный в форму, — новый, а не убранный.
        if (old.fresh || old.div.isConnected) continue;
        old.api.destroy();
        mounted.delete(old);
    }
    const n = ++seq;
    try {
        const api = mountRichTextEditor(plain, {
            htmlName: `stepDescriptionHtml${n}`,
            editorId: `stepDescriptionEditor${n}`,
            ariaLabel: 'Описание шага',
            toolbarLabel: 'Форматирование описания шага',
            placeholder: 'Введите описание шага...',
            storeKey: `_stepDescriptionEditor${n}`,
            className: 'step-rich-editor',
            tools: TOOLS,
        });
        if (!api) return;
        stepDiv._descEditor = api;
        stepDiv._descInput = stepDiv.querySelector(`#stepDescriptionHtml${n}`);
        stepDiv._descText ??= plain.value;
        api.setContent({ text: stepDiv._descText, html: stepDiv._descHtml || '' });
        stepDiv._descOpened = stepDiv._descInput.value;
        const entry = { div: stepDiv, api, fresh: true };
        setTimeout(() => (entry.fresh = false));
        mounted.add(entry);
    } catch (error) {
        console.warn('[step-description] редактор не подключён:', error);
    }
}

/**
 * Описание из формы: { description, descriptionHtml? }. Пока текст не меняли, возвращается ровно
 * то, что было в записи, — форма не считается изменённой от одного открытия шага.
 */
export function readStepDescription(stepDiv) {
    const plain = stepDiv.querySelector('.step-desc');
    let text = plain ? plain.value : '';
    let html = stepDiv._descHtml || '';
    if (stepDiv._descInput) {
        if (stepDiv._descInput.value === stepDiv._descOpened) text = stepDiv._descText ?? text;
        else {
            const clean = sanitizeBookmarkHtml(stepDiv._descInput.value);
            html = hasStepFormatting(clean) ? clean : '';
        }
    }
    return { description: text.trim(), ...(html ? { descriptionHtml: html } : {}) };
}
