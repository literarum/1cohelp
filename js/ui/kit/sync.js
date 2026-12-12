'use strict';

/**
 * Синхронизация статической разметки с рецептами (используют scripts/ui-sync.mjs и тесты).
 *
 * Элемент с `data-ui="btn ghost icon"` получает классы рецепта; свои классы элемента
 * (раскладка, хуки для JS: ml-2, w-full, close-modal-btn-hook…) сохраняются, а
 * «оформительские» (цвет, фон, рамка, скругление, отступы, переходы) принадлежат рецепту
 * и удаляются — иначе разметка снова разошлась бы. Нужный элементу оформительский класс
 * можно оставить явно: `data-ui-keep="shadow-sm"`.
 */

import { parseSpec } from './recipe.js';
import { RECIPES } from './recipes.js';

/** Классы, которые задаёт рецепт (цвет/фон/рамка/скругление/отступы/тени/переходы/кольца). */
export const STYLE_TOKEN =
    /^(?:(?:dark|hover|focus|focus-visible|disabled|active|group-hover):)*(?:bg-|text-(?!xs$|sm$|base$|lg$|xl$|2xl$|3xl$|left$|center$|right$|justify$)|border|rounded|p-|px-|py-|shadow|transition|duration-|ease-|ring|outline|opacity-|cursor-)/;

/**
 * @param {string} spec  значение data-ui
 * @param {string} classValue  текущий class
 * @param {string} [keep]  значение data-ui-keep
 * @returns {string} новый class
 */
export function syncClassList(spec, classValue, keep = '') {
    const { build, props } = parseSpec(spec, RECIPES);
    const keepSet = new Set(String(keep).split(/\s+/).filter(Boolean));
    const own = String(classValue)
        .split(/\s+/)
        .filter(Boolean)
        .filter(
            (c) =>
                keepSet.has(c) ||
                (!c.startsWith('ui-') && !build.vocabulary.has(c) && !STYLE_TOKEN.test(c)),
        );
    return build({ ...props, class: [...own, ...keepSet].join(' ') });
}

/**
 * Пройти по HTML-строке и привести class всех элементов с data-ui к рецептам.
 * Работает по тексту (без пересборки документа), меняя только значение атрибута class.
 * @param {string} html
 * @returns {{ html: string, changed: number, total: number, errors: string[] }}
 */
export function syncHtml(html) {
    let changed = 0;
    let total = 0;
    const errors = [];
    const out = html.replace(
        /<([a-z][a-z0-9-]*)\b([^<>]*?\sdata-ui="([^"]+)"[^<>]*)>/gi,
        (tag, name, attrs, spec) => {
            total += 1;
            const classMatch = attrs.match(/\sclass="([^"]*)"/);
            const keep = attrs.match(/\sdata-ui-keep="([^"]*)"/)?.[1] ?? '';
            let next;
            try {
                next = syncClassList(spec, classMatch?.[1] ?? '', keep);
            } catch (e) {
                errors.push(`${e.message} — <${name} …data-ui="${spec}">`);
                return tag;
            }
            if (classMatch?.[1] === next) return tag;
            changed += 1;
            const nextAttrs = classMatch
                ? attrs.replace(classMatch[0], ` class="${next}"`)
                : `${attrs} class="${next}"`;
            return `<${name}${nextAttrs}>`;
        },
    );
    return { html: out, changed, total, errors };
}
