'use strict';

/**
 * Пороги вёрстки вслед за «Масштабом».
 *
 * Размеры интерфейса заданы в rem и растут вместе с масштабом, а `@media (min-width: 768px)`
 * смотрит на ширину окна в пикселях. На 150 % кнопок и полей помещается вдвое меньше, но раскладка
 * оставалась «широкой», и элементы налезали друг на друга. Поэтому пороги увеличиваются во столько
 * же раз — так же, как их увеличивает масштаб самого браузера (Ctrl и «+»). При уменьшении масштаба
 * пороги не меняются: мелкому интерфейсу в той же раскладке просто свободнее.
 *
 * Файлы мобильной версии не затрагиваются: её включает js/ui/mobile-shell.js по ширине устройства.
 */

/** Масштаб, под который подобраны пороги (стандарт приложения). */
const BASE_PERCENT = 80;
const SKIP_FILE = /\/(?:mobile|mobile-reading)\.css/;
const WIDTH = /((?:min|max)-width\s*:\s*)([\d.]+)px/g;

/** Исходные условия правил: правило → текст условия. */
const originals = new Map();
let applied = 1;

function scaleText(text, factor) {
    return text.replace(WIDTH, (_, head, px) => `${head}${Math.round(px * factor * 100) / 100}px`);
}

function walk(sheet, factor) {
    if (!sheet || SKIP_FILE.test(sheet.href || '')) return;
    let rules;
    try {
        rules = sheet.cssRules;
    } catch {
        return; // стили с другого адреса (значки) недоступны и порогов не содержат
    }
    visit(rules, factor);
}

function visit(rules, factor) {
    for (const rule of rules || []) {
        if (rule.styleSheet) {
            walk(rule.styleSheet, factor);
        } else if (rule.media && rule.cssRules) {
            const original = originals.get(rule) ?? rule.media.mediaText;
            if (original.includes('-width')) {
                originals.set(rule, original);
                const next = scaleText(original, factor);
                if (rule.media.mediaText !== next) rule.media.mediaText = next;
            }
            visit(rule.cssRules, factor);
        } else if (rule.cssRules?.length && !rule.selectorText) {
            visit(rule.cssRules, factor); // @layer, @supports
        }
    }
}

/**
 * @param {number} percent — «Масштаб» с учётом «Размера текста», %
 */
export function applyScaleToBreakpoints(percent) {
    if (typeof document === 'undefined' || !document.styleSheets) return;
    const factor = Math.max(1, (Number(percent) || BASE_PERCENT) / BASE_PERCENT);
    if (factor === applied) return;
    applied = factor;
    for (const sheet of document.styleSheets) walk(sheet, factor);
}
