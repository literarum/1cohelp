'use strict';

/**
 * Описание и пример шага алгоритма с оформлением.
 *
 * step.description и step.example хранятся, как и раньше: текст либо список { type: 'list',
 * intro, items }. Оформление — рядом, в descriptionHtml и exampleHtml, и только если оно задано.
 */

import { bookmarkHtmlToText } from '../features/bookmark-rich-text.js';
import { escapeHtml } from '../utils/text.js';
import { linkify } from '../utils/html.js';
import { formatExampleForTextarea } from '../utils/helpers.js';
import {
    ensureRichField,
    fillRichField,
    hasStepFormatting,
    readRichField,
    safeStepHtml,
} from './step-rich-field.js';
import { ensureAdditionalInfoEditors } from './step-additional-info.js';

export { hasStepFormatting };

const DESC = '.step-desc';
const EXAMPLE = '.step-example';

/** Оформление шага, готовое к показу; пусто — показывать обычный текст. */
export const stepRichHtml = (step) => safeStepHtml(step?.descriptionHtml);
/** Оформление примера; пусто — показывать обычный текст или список. */
export const exampleRichHtml = (step) => (step?.example ? safeStepHtml(step.exampleHtml) : '');

/** HTML описания шага для просмотра (оформленный или обычный текст с ссылками). */
export function stepDescriptionViewHtml(step, className = '', empty = '') {
    const html = stepRichHtml(step);
    if (html)
        return `<div class="${className} step-rich-view bookmark-rich-content rich-text-view">${html}</div>`;
    return `<p class="${className}">${linkify(step?.description ?? empty)}</p>`;
}

/** Список { type: 'list' } как разметка редактора. */
function listHtml(value) {
    if (value?.type !== 'list' || !Array.isArray(value.items)) return '';
    const items = value.items.map((item) => {
        const text = typeof item === 'string' ? item : JSON.stringify(item);
        return `<li>${escapeHtml(text)}</li>`;
    });
    const intro = value.intro ? `<p>${escapeHtml(String(value.intro))}</p>` : '';
    return items.length ? `${intro}<ul>${items.join('')}</ul>` : intro;
}

/** Заполнить поле описания в форме шага. */
export function fillStepDescription(stepDiv, step) {
    fillRichField(stepDiv, DESC, {
        text: formatExampleForTextarea(step?.description),
        html: step?.descriptionHtml,
        editorHtml: listHtml(step?.description),
    });
    stepDiv._descriptionSource = step?.description;
}

/** Заполнить поле «Пример / Список». */
export function fillStepExample(stepDiv, step) {
    fillRichField(stepDiv, EXAMPLE, {
        text: formatExampleForTextarea(step?.example),
        html: step?.exampleHtml,
        editorHtml: listHtml(step?.example),
    });
    stepDiv._exampleSource = step?.example;
}

/** Подключить редакторы к раскрытому шагу (повторный вызов ничего не делает). */
export function ensureStepDescriptionEditor(stepDiv) {
    ensureRichField(stepDiv, DESC, {
        ariaLabel: 'Описание шага',
        toolbarLabel: 'Форматирование описания шага',
        placeholder: 'Введите описание шага...',
        className: 'step-rich-editor',
        tools: ['history', 'block', 'inline', 'inlineExtra', 'colors', 'lists', 'insert', 'clean'],
    });
    ensureRichField(stepDiv, EXAMPLE, {
        ariaLabel: 'Пример или список',
        toolbarLabel: 'Форматирование примера',
        placeholder: 'Текст примера или список',
        className: 'step-rich-editor--compact',
        tools: ['inline', 'inlineExtra', 'colors', 'lists', 'insert', 'clean'],
    });
    ensureAdditionalInfoEditors(stepDiv);
}

/** Описание из формы: { description, descriptionHtml? }. */
export function readStepDescription(stepDiv) {
    const { text, html } = readRichField(stepDiv, DESC);
    return {
        description: text,
        ...(html && hasStepFormatting(html) ? { descriptionHtml: html } : {}),
    };
}

/**
 * Описание для сохранения. Описание-список, которого не касались, остаётся списком:
 * форма показывает его текстом, но запись от одного сохранения вид не меняет.
 */
export function readStepDescriptionForSave(stepDiv) {
    const fields = readStepDescription(stepDiv);
    const source = stepDiv._descriptionSource;
    if (source && typeof source === 'object' && !readRichField(stepDiv, DESC).touched)
        fields.description = source;
    return fields;
}

/** Текст разметки, где пункты списков начинаются с дефиса, как в обычном поле. */
function htmlToMarkedText(html) {
    const t = document.createElement('template');
    t.innerHTML = html;
    t.content.querySelectorAll('li').forEach((li) => li.prepend('- '));
    return bookmarkHtmlToText(t.innerHTML);
}

/** Вступление и простой список — это и есть { type: 'list' }: хранить разметку незачем. */
function isPlainList(html) {
    const t = document.createElement('template');
    t.innerHTML = html;
    const parts = [...t.content.children];
    const list = parts.pop();
    if (!list?.matches('ul') || parts.length > 1 || parts.some((el) => !el.matches('p, div')))
        return false;
    if (hasStepFormatting(parts.map((el) => el.outerHTML).join(''))) return false;
    if (parts.some((el) => el.querySelector('br')) || list.getAttribute('style')) return false;
    return [...list.children].every(
        (li) =>
            !li.getAttribute('style') &&
            !li.querySelector('br, ul, ol') &&
            !hasStepFormatting(li.innerHTML),
    );
}

/** Пример из формы текстом: { example, exampleHtml? } (example — вид обычного поля). */
export function readStepExample(stepDiv) {
    const { text, html, touched } = readRichField(stepDiv, EXAMPLE);
    if (!touched) return { example: text, ...(html ? { exampleHtml: html } : {}) };
    if (!html) return { example: text };
    return {
        example: htmlToMarkedText(html),
        ...(hasStepFormatting(html) && !isPlainList(html) ? { exampleHtml: html } : {}),
    };
}

/** Пример для сохранения; parse превращает текст с дефисами в список. */
export function readStepExampleForSave(stepDiv, parse) {
    const { example, exampleHtml } = readStepExample(stepDiv);
    const source = stepDiv._exampleSource;
    const kept = source && !readRichField(stepDiv, EXAMPLE).touched;
    const value = kept ? source : parse(example);
    return value === undefined ? {} : { example: value, ...(exampleHtml ? { exampleHtml } : {}) };
}
