'use strict';

import { cx } from './recipe.js';

/**
 * Безопасное построение DOM без innerHTML.
 *
 *   h('div', { class: ['card', active && 'is-active'], dataset: { id }, onClick }, h('h3', {}, title), text)
 *
 * Строки становятся текстовыми узлами (никакой разметки из данных), `null`/`false` пропускаются,
 * массивы разворачиваются. Атрибуты: `class` (строка, массив, объект — через cx), `style`
 * (строка или объект), `dataset`, `aria` ({ label: '…' } → aria-label), `on<Event>` — обработчики,
 * `true` — пустой атрибут, `false`/`null` — атрибут не ставится.
 *
 * @param {string} tag
 * @param {Record<string, any> | null} [props]
 * @param {...any} children
 * @returns {HTMLElement}
 */
export function h(tag, props = null, ...children) {
    const el = document.createElement(tag);
    for (const [name, value] of Object.entries(props ?? {})) {
        if (value === undefined || value === null || value === false) continue;
        if (name === 'class' || name === 'className') {
            const c = cx(value);
            if (c) el.className = c;
        } else if (name === 'style') {
            if (typeof value === 'string') el.style.cssText = value;
            else Object.assign(el.style, value);
        } else if (name === 'dataset') {
            for (const [k, v] of Object.entries(value))
                if (v !== undefined && v !== null) el.dataset[k] = String(v);
        } else if (name === 'aria') {
            for (const [k, v] of Object.entries(value))
                if (v !== undefined && v !== null) el.setAttribute(`aria-${k}`, String(v));
        } else if (/^on[A-Z]/.test(name) && typeof value === 'function') {
            el.addEventListener(name.slice(2).toLowerCase(), value);
        } else if (value === true) {
            el.setAttribute(name, '');
        } else if (
            name in el &&
            typeof el[name] !== 'function' &&
            name !== 'list' &&
            name !== 'form'
        ) {
            el[name] = value;
        } else {
            el.setAttribute(name, String(value));
        }
    }
    append(el, children);
    return el;
}

function append(parent, children) {
    for (const child of children) {
        if (child === null || child === undefined || child === false || child === true) continue;
        if (Array.isArray(child)) append(parent, child);
        else parent.append(child instanceof Node ? child : String(child));
    }
}

/** Значок Font Awesome, скрытый от экранного диктора. */
export const icon = (name, extra) => h('i', { class: [name, extra], 'aria-hidden': 'true' });
