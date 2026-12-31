'use strict';

/**
 * «Дополнительная информация» шага алгоритма: два независимых поля (над шагом и под шагом)
 * и три уровня заметности для каждого.
 *
 * Формат хранения (новый):
 *   additionalInfoTopText, additionalInfoTopLevel, additionalInfoBottomText, additionalInfoBottomLevel
 * Старый формат (одно поле + две галки «вверху/внизу») читается без потерь: текст показывается
 * там же, где и раньше. При сохранении пишутся новые поля и «зеркало» старых — чтобы прежние
 * версии приложения и старые бэкапы не теряли текст.
 * Оформление (если задано): additionalInfoTopHtml, additionalInfoBottomHtml.
 */

import { escapeHtml } from '../utils/text.js';
import { ensureRichField, fillRichField, hasStepFormatting, readRichField, safeStepHtml } from './step-rich-field.js';

export const ADDITIONAL_INFO_LEVELS = Object.freeze(['subtle', 'normal', 'strong']);

export const ADDITIONAL_INFO_LEVEL_LABELS = Object.freeze({
    subtle: 'Тихо',
    normal: 'Заметно',
    strong: 'Важно',
});

export const ADDITIONAL_INFO_LEVEL_HINTS = Object.freeze({
    subtle: 'Серая сноска курсивом без фона — справочная информация',
    normal: 'Голубая плашка — обычная подсказка (как раньше)',
    strong: 'Яркая плашка со значком — то, что нельзя пропустить',
});

const DEFAULT_LEVEL = 'normal';

/** @param {unknown} v */
export function normalizeAdditionalInfoLevel(v) {
    return ADDITIONAL_INFO_LEVELS.includes(/** @type {string} */ (v)) ? /** @type {string} */ (v) : DEFAULT_LEVEL;
}

/** @param {unknown} step */
function hasNewFormat(step) {
    return !!step && typeof step === 'object' && (typeof step.additionalInfoTopText === 'string' || typeof step.additionalInfoBottomText === 'string');
}

/**
 * Что показывать сверху и снизу.
 * @param {any} step
 * @returns {{ top: { text: string, level: string, html?: string }, bottom: { text: string, level: string, html?: string } }}
 */
export function resolveAdditionalInfo(step) {
    const s = step && typeof step === 'object' ? step : {};
    const topLevel = normalizeAdditionalInfoLevel(s.additionalInfoTopLevel);
    const bottomLevel = normalizeAdditionalInfoLevel(s.additionalInfoBottomLevel);
    if (hasNewFormat(s)) {
        const part = (text, level, html) => {
            const value = String(text || '').trim();
            return { text: value, level, ...(value && html && typeof html === 'string' ? { html } : {}) };
        };
        return {
            top: part(s.additionalInfoTopText, topLevel, s.additionalInfoTopHtml),
            bottom: part(s.additionalInfoBottomText, bottomLevel, s.additionalInfoBottomHtml),
        };
    }
    const legacy = typeof s.additionalInfoText === 'string' ? s.additionalInfoText.trim() : '';
    // старый формат: текст без отметки «вверху/внизу» раньше не показывался вовсе (частая ошибка —
    // забытая галка). Чтобы текст не потерялся при пересохранении, показываем его под шагом.
    const noPosition = !s.additionalInfoShowTop && !s.additionalInfoShowBottom;
    return {
        top: { text: legacy && s.additionalInfoShowTop ? legacy : '', level: topLevel },
        bottom: { text: legacy && (s.additionalInfoShowBottom || noPosition) ? legacy : '', level: bottomLevel },
    };
}

/**
 * Поля для сохранения в шаге (новые + зеркало старых).
 * @param {{ topText?: string, bottomText?: string, topLevel?: string, bottomLevel?: string, topHtml?: string, bottomHtml?: string }} v
 */
export function buildAdditionalInfoFields({ topText = '', bottomText = '', topLevel, bottomLevel, topHtml, bottomHtml } = {}) {
    const top = String(topText || '').trim();
    const bottom = String(bottomText || '').trim();
    return {
        additionalInfoTopText: top,
        additionalInfoTopLevel: normalizeAdditionalInfoLevel(topLevel),
        additionalInfoBottomText: bottom,
        additionalInfoBottomLevel: normalizeAdditionalInfoLevel(bottomLevel),
        ...(top && topHtml ? { additionalInfoTopHtml: topHtml } : {}),
        ...(bottom && bottomHtml ? { additionalInfoBottomHtml: bottomHtml } : {}),
        // зеркало для старых версий: одно поле; если заполнены оба — старая версия покажет верхнее
        additionalInfoText: top || bottom,
        additionalInfoShowTop: !!top,
        additionalInfoShowBottom: !top && !!bottom,
    };
}

/** Привести поля шага к новому формату (для загрузки/нормализации данных). */
export function normalizeAdditionalInfoFields(step) {
    const r = resolveAdditionalInfo(step);
    return buildAdditionalInfoFields({ topText: r.top.text, bottomText: r.bottom.text, topLevel: r.top.level, bottomLevel: r.bottom.level, topHtml: r.top.html, bottomHtml: r.bottom.html });
}

/** Текст обоих полей — для поиска и экспорта. */
export function additionalInfoPlainParts(step) {
    const r = resolveAdditionalInfo(step);
    const parts = [];
    if (r.top.text) parts.push(r.top.text);
    if (r.bottom.text && r.bottom.text !== r.top.text) parts.push(r.bottom.text);
    return parts;
}

// ---------------------------------------------------------------------------
// Отображение
// ---------------------------------------------------------------------------
const LEVEL_ICON = { subtle: 'fa-info', normal: 'fa-circle-info', strong: 'fa-triangle-exclamation' };

/**
 * HTML плашки. Текст проходит через linkify (он экранирует), иначе — через экранирование.
 * @param {string} text
 * @param {string} level
 * @param {'top' | 'bottom'} position
 * @param {(t: string) => string} [linkify]
 * @param {string} [html] сохранённое оформление
 */
export function additionalInfoHtml(text, level, position, linkify, html) {
    const lvl = normalizeAdditionalInfoLevel(level);
    const rich = safeStepHtml(html);
    const body = rich || (typeof linkify === 'function' ? linkify(text) : escapeHtml(text));
    const richClass = rich ? ' step-rich-view bookmark-rich-content rich-text-view' : '';
    const icon = `<i class="fas ${LEVEL_ICON[lvl]} step-addinfo__icon" aria-hidden="true"></i>`;
    const sr = lvl === 'strong' ? '<span class="sr-only">Важно: </span>' : '';
    const role = lvl === 'strong' ? ' role="note" aria-label="Важная информация"' : '';
    return `<div class="additional-info-${position} step-addinfo step-addinfo--${lvl} step-addinfo--${position}" data-addinfo-level="${lvl}"${role}>${icon}<div class="step-addinfo__text${richClass}">${sr}${body}</div></div>`;
}

/** DOM-вариант для мест, которые собирают шаг через createElement. */
export function createAdditionalInfoElement(text, level, position, linkify, html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = additionalInfoHtml(text, level, position, linkify, html);
    return /** @type {HTMLElement} */ (tpl.content.firstElementChild);
}

// ---------------------------------------------------------------------------
// Редактор
// ---------------------------------------------------------------------------
function levelRadios(position, uid) {
    return ADDITIONAL_INFO_LEVELS.map(
        (lvl) => `<label class="step-addinfo-level step-addinfo-level--${lvl}" title="${escapeHtml(ADDITIONAL_INFO_LEVEL_HINTS[lvl])}">
            <input type="radio" class="sr-only step-additional-info-${position}-level" name="addinfo-${position}-${uid}" value="${lvl}"${lvl === DEFAULT_LEVEL ? ' checked' : ''}>
            <span>${ADDITIONAL_INFO_LEVEL_LABELS[lvl]}</span>
        </label>`,
    ).join('');
}

let uidSeq = 0;

/**
 * Разметка двух полей в форме шага.
 * @param {string} textareaClasses классы, общие для textarea формы
 */
export function additionalInfoEditorHtml(textareaClasses) {
    const uid = `${Date.now().toString(36)}-${(uidSeq++).toString(36)}`;
    const block = (position, title, placeholder) => `
            <div class="step-addinfo-editor" data-addinfo-position="${position}">
                <div class="flex items-center justify-between gap-2 flex-wrap mb-1">
                    <label class="text-sm font-medium text-gray-700 dark:text-gray-300" for="addinfo-${position}-${uid}">${title}</label>
                    <div class="step-addinfo-levels" role="radiogroup" aria-label="Заметность: ${title.toLowerCase()}">${levelRadios(position, uid)}</div>
                </div>
                <textarea id="addinfo-${position}-${uid}" class="step-additional-info-${position} ${textareaClasses}" rows="2" placeholder="${placeholder}"></textarea>
            </div>`;
    return `
        <div class="mt-3 border-t border-gray-200 dark:border-gray-600 pt-3 space-y-3 step-addinfo-fields">
            <p class="text-sm font-medium text-gray-700 dark:text-gray-300 m-0">Дополнительная информация (опционально)</p>
            ${block('top', 'Над шагом', 'Покажется над текстом шага…')}
            ${block('bottom', 'Под шагом', 'Покажется под текстом шага…')}
            <p class="text-xs text-gray-500 dark:text-gray-400 m-0">Поля независимы: пустое поле не показывается. «Тихо» — справка, «Заметно» — подсказка, «Важно» — то, что нельзя пропустить.</p>
        </div>`;
}

function setLevel(stepDiv, position, level) {
    const lvl = normalizeAdditionalInfoLevel(level);
    stepDiv.querySelectorAll(`.step-additional-info-${position}-level`).forEach((r) => {
        r.checked = r.value === lvl;
    });
}

function getLevel(stepDiv, position) {
    const r = stepDiv.querySelector(`.step-additional-info-${position}-level:checked`);
    return normalizeAdditionalInfoLevel(r ? r.value : DEFAULT_LEVEL);
}

/** Заполнить поля формы из шага (в т.ч. старого формата). */
export function fillAdditionalInfoEditor(stepDiv, step) {
    if (!stepDiv) return;
    const r = resolveAdditionalInfo(step);
    fillRichField(stepDiv, '.step-additional-info-top', r.top);
    fillRichField(stepDiv, '.step-additional-info-bottom', r.bottom);
    setLevel(stepDiv, 'top', r.top.level);
    setLevel(stepDiv, 'bottom', r.bottom.level);
}

/** Подключить редакторы с оформлением к обоим полям раскрытого шага. */
export function ensureAdditionalInfoEditors(stepDiv) {
    for (const [position, title] of [['top', 'над шагом'], ['bottom', 'под шагом']])
        ensureRichField(stepDiv, `.step-additional-info-${position}`, {
            ariaLabel: `Дополнительная информация ${title}`,
            toolbarLabel: `Форматирование: дополнительная информация ${title}`,
            placeholder: position === 'top' ? 'Покажется над текстом шага…' : 'Покажется под текстом шага…',
            className: 'step-rich-editor--compact',
            tools: ['inline', 'colors', 'lists', 'insert', 'clean'],
        });
}

/** Прочитать поля формы → поля шага для сохранения. */
export function readAdditionalInfoEditor(stepDiv) {
    const top = readRichField(stepDiv, '.step-additional-info-top');
    const bottom = readRichField(stepDiv, '.step-additional-info-bottom');
    const rich = ({ html }) => (hasStepFormatting(html) ? html : '');
    return buildAdditionalInfoFields({
        topText: top.text,
        bottomText: bottom.text,
        topHtml: rich(top),
        bottomHtml: rich(bottom),
        topLevel: stepDiv ? getLevel(stepDiv, 'top') : DEFAULT_LEVEL,
        bottomLevel: stepDiv ? getLevel(stepDiv, 'bottom') : DEFAULT_LEVEL,
    });
}
