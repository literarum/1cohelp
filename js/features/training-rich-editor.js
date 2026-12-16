'use strict';

/**
 * Визуальный редактор текста шага и инструкций обучения — единый движок форматирования
 * (rich-text-engine.js) с набором «структура и акценты»: заголовки, B/I/U, списки,
 * ссылки (и на объекты приложения), код, таблицы, очистка. Цвета, шрифты и выравнивание
 * здесь не предлагаются: учебные материалы хранятся без стилей (sanitizeTrainingBodyHtml).
 * Пользователь не видит разметку; при сохранении HTML проходит sanitizeTrainingBodyHtml.
 */

import { sanitizeTrainingBodyHtml } from './training-user-curriculum.js';
import { mountRichTextEditor, STRUCTURE_TOOLS } from './rich-text-engine.js';

const DEFAULT_EMPTY = '<p><br></p>';
let seq = 0;

/**
 * @param {HTMLElement} hostEl
 * @param {object} [options]
 * @param {string} [options.ariaLabel]
 * @param {string} [options.placeholder] подсказка в пустом поле
 */
export function mountTrainingRichEditor(hostEl, options = {}) {
    const n = ++seq;
    const plain = document.createElement('textarea');
    plain.hidden = true;
    plain.setAttribute('aria-hidden', 'true');
    plain.tabIndex = -1;
    plain.dataset.noAppLinks = '';
    hostEl.appendChild(plain);
    const engine = mountRichTextEditor(plain, {
        htmlName: `trainingRichHtml${n}`,
        editorId: `trainingRichEditor${n}`,
        ariaLabel: options.ariaLabel || 'Текст материала',
        toolbarLabel: 'Форматирование текста',
        placeholder: options.placeholder || '',
        tools: STRUCTURE_TOOLS,
        // Без CSS-стилей: <b>, <i>, <u> — их сохраняет санитайзер обучения.
        styleWithCSS: false,
        storeKey: `_trainingRichEditor${n}`,
        // Свой санитайзер: учебные материалы хранят изображения, <mark>, <small>.
        sanitize: sanitizeTrainingBodyHtml,
        render: ({ html }) => sanitizeTrainingBodyHtml(html || ''),
        className: 'training-rich-editor',
    });
    const editable = engine.editable;
    editable.classList.add('training-rich-editable');

    return {
        /** @returns {string} санитизированный HTML */
        getHtml() {
            return sanitizeTrainingBodyHtml(editable.innerHTML);
        },
        /** @param {string} html */
        setHtml(html) {
            const clean = sanitizeTrainingBodyHtml(html || '');
            engine.setContent({ html: clean && clean.trim() ? clean : DEFAULT_EMPTY });
            if (!editable.innerHTML.trim()) editable.innerHTML = DEFAULT_EMPTY;
        },
        focus() {
            editable.focus();
        },
        /** @returns {HTMLDivElement} */
        getEditable() {
            return /** @type {HTMLDivElement} */ (editable);
        },
        destroy() {
            engine.destroy();
            plain.remove();
        },
    };
}
