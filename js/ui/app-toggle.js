'use strict';

import { Toggle } from './kit/toggle.js';

/**
 * Централизованный модуль переключателей в стиле iOS — обёртка над UI-ядром (kit/toggle.js).
 * Стили берутся из app-toggle.css (переменные темы приложения).
 *
 * @param {Object} options
 * @param {string} [options.id] - id для input (для связи с label for="...")
 * @param {string} [options.name] - name для input
 * @param {boolean} [options.checked] - начальное состояние
 * @param {string} [options.labelText] - текст подписи рядом с переключателем
 * @param {boolean} [options.compact] - использовать компактный вариант (.app-toggle--compact)
 * @returns {{ root: HTMLLabelElement, input: HTMLInputElement }}
 */
export function createAppToggle(options = {}) {
    const { id, name, checked = false, labelText = '', compact = false } = options;
    const toggle = Toggle.create({ id, name, checked, label: labelText, compact });
    return { root: toggle.root, input: toggle.input };
}
