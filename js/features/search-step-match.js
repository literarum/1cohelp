'use strict';

/**
 * Поиск внутри алгоритма: какой шаг лучше всего совпадает с запросом.
 * Позволяет в результатах показать «Шаг 2 · Уточнение ИНН» вместо первого шага алгоритма
 * и по клику прокрутить к нужному шагу.
 */

import { getStepContentAsText } from '../utils/helpers.js';
import { escapeRegExp, fold, htmlToLine } from '../utils/text.js';

const norm = (s) => fold(htmlToLine(s));

/** Слова запроса без #тегов и служебных символов. */
export function queryWords(query) {
    return norm(query)
        .replace(/#[^\s]+/g, ' ')
        .split(/[^a-zа-я0-9]+/i)
        .filter((w) => w.length >= 2);
}

function stepText(step) {
    try {
        return norm(getStepContentAsText(step));
    } catch {
        return norm(typeof step?.description === 'string' ? step.description : '');
    }
}

/**
 * @param {Array<object>} steps
 * @param {string} query
 * @returns {{index:number, title:string, snippet:string}|null}
 */
export function findBestMatchingStep(steps, query) {
    if (!Array.isArray(steps) || steps.length === 0) return null;
    const words = queryWords(query);
    if (words.length === 0) return null;
    let best = null;
    steps.forEach((step, index) => {
        if (!step || typeof step !== 'object') return;
        const title = norm(step.title);
        const body = stepText(step);
        let score = 0;
        for (const w of words) {
            // Совпадение по началу слова (поиск префиксный, как и индекс).
            const re = new RegExp(`(^|[^a-zа-я0-9])${escapeRegExp(w)}`, 'i');
            if (re.test(title)) score += 3;
            else if (re.test(body)) score += 1;
        }
        if (score > 0 && (!best || score > best.score)) best = { index, score, step, body };
    });
    if (!best) return null;
    const rawTitle = htmlToLine(best.step.title);
    const firstWord = queryWords(query)[0];
    let text = '';
    try {
        text = htmlToLine(getStepContentAsText(best.step));
    } catch {
        text = best.body;
    }
    // Номер буквы найден в тексте без регистра — в исходном он тот же, если длина совпала.
    const pos = firstWord && text.length === best.body.length ? best.body.indexOf(firstWord) : -1;
    let snippet = pos > 60 ? `…${text.slice(pos - 40)}` : text;
    if (snippet.length > 160) snippet = `${snippet.slice(0, 157)}…`;
    return { index: best.index, title: rawTitle, snippet };
}

/** Подпись для результата поиска. */
export function formatStepLabel(match) {
    if (!match) return '';
    return `Шаг ${match.index + 1}${match.title ? ` · ${match.title}` : ''}`;
}
