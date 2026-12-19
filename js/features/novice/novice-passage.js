'use strict';

/**
 * Фрагмент материала, отвечающий на вопрос (query-biased snippet; Tombros & Sanderson,
 * SIGIR 1998). Вместо начала статьи подсказка показывает предложение, где встречаются редкие
 * слова обращения: специалист сразу видит нужное место, а не вступление.
 *
 * Оценка предложения — сумма редкостей (idf) слов запроса, найденных в нём: точная основа —
 * полный вес, другая форма того же слова (класс Snowball) — 0,9; пара слов запроса подряд —
 * ещё половина их веса (фраза надёжнее разрозненных слов).
 */

import { prepareText } from '../search-text-utils.js';
import { sentences } from './novice-text.js';
import { ruStem } from './novice-stem.js';
import { isAction } from './novice-graph.js';

const MORPH = 0.9;
const PAIR = 0.5;
/** Предложение-решение («Решение:», «Переустановите…») с теми же словами — ценнее описания. */
const SOLUTION_GAIN = 1.25;
/** Через сколько предложений после найденного искать решение, если его нет в нём самом. */
const SOLUTION_AHEAD = 5;
const SOLUTION_MARK_RE =
    /^(?:решени\p{L}*|что\s+делать|как\s+исправить|для\s+(?:исправления|решения)|чтобы\s+исправить|необходимо|нужно|следует|рекомендуется)/iu;
const isSolution = (s) => SOLUTION_MARK_RE.test(s.trim()) || isAction(s);

/**
 * @param {string} text текст материала
 * @param {string} query слова запроса (обычно keyQuery — редкие слова обращения)
 * @param {(stem: string) => number} idf редкость основы
 * @param {{ maxLen?: number, skipChars?: number, expand?: (t: string) => string }} [opts]
 *   skipChars — сколько символов начала и так видно в подсказке: если лучшее предложение
 *   там, фрагмент не нужен; expand — раскрытие сленга, как в индексе.
 * @returns {string|null}
 */
export function bestPassage(text, query, idf, opts = {}) {
    const maxLen = opts.maxLen ?? 220;
    const skip = opts.skipChars ?? 150;
    const src = String(text || '');
    if (src.length <= skip) return null;
    const q = prepareText(String(query || ''));
    /** основа → вес; класс словоформы → основа запроса */
    const want = new Map();
    const cls = new Map();
    q.stems.forEach((st, i) => {
        if (!st || st.length < 2 || want.has(st)) return;
        const w = idf(st);
        if (!(w > 0)) return;
        want.set(st, w);
        const c = st.length >= 3 ? ruStem(q.words[i] || '') : '';
        if (c && c.length >= 3 && !cls.has(c)) cls.set(c, st);
    });
    if (!want.size) return null;
    const list = sentences(src);
    if (list.length < 2) return null;
    const expand = typeof opts.expand === 'function' ? opts.expand : (t) => t;
    let best = null;
    let pos = 0;
    for (let i = 0; i < list.length; i++) {
        const s = list[i];
        const at = src.indexOf(s, pos);
        if (at >= 0) pos = at + s.length;
        const p = prepareText(expand(s));
        const seen = new Set();
        const hitAt = [];
        let score = 0;
        p.stems.forEach((st, j) => {
            let key = want.has(st) ? st : null;
            let k = 1;
            if (!key && st.length >= 3) {
                key = cls.get(ruStem(p.words[j] || '')) || null;
                k = MORPH;
            }
            hitAt.push(key);
            if (!key || seen.has(key)) return;
            seen.add(key);
            score += k * want.get(key);
        });
        for (let j = 1; j < hitAt.length; j++)
            if (hitAt[j] && hitAt[j - 1] && hitAt[j] !== hitAt[j - 1])
                score += PAIR * Math.min(want.get(hitAt[j]), want.get(hitAt[j - 1]));
        // Одно совпавшее слово (часто общее: «выдает», «пытается») — не повод показывать
        // середину текста; нужно хотя бы два слова запроса. При равенстве — раньше в тексте.
        if (seen.size < Math.min(2, want.size)) continue;
        if (isSolution(s)) score *= SOLUTION_GAIN;
        if (score > 0 && (!best || score > best.score + 1e-9))
            best = { i, score, at: at >= 0 ? at : pos };
    }
    // Лучшее место и так видно в начале подсказки (или совпадений нет) — фрагмент не нужен.
    if (!best || best.at < skip * 0.6) return null;
    let out = list[best.i];
    let j = best.i + 1;
    for (; j < list.length && out.length < maxLen * 0.55; j++) out += ` ${list[j]}`;
    // Найдено описание проблемы, а решение — чуть дальше: показываем и его («… → Решение»),
    // а не только симптом.
    if (!isSolution(list[best.i]) && !list.slice(best.i + 1, j).some(isSolution)) {
        const k = list.findIndex((x, n) => n >= j && n <= best.i + SOLUTION_AHEAD && isSolution(x));
        if (k >= 0) {
            // Длинное описание укорачивается, чтобы решение уместилось в подсказку.
            let head = list[best.i].replace(/\s+/g, ' ').trim();
            if (head.length > maxLen * 0.45) {
                const cut = head.slice(0, Math.floor(maxLen * 0.45));
                head = cut.slice(0, Math.max(cut.lastIndexOf(' '), cut.length * 0.6)).trim();
            }
            out = `${head} … ${list[k]}`;
        }
    }
    out = out.replace(/\s+/g, ' ').trim();
    if (out.length > maxLen) {
        const cut = out.slice(0, maxLen);
        const sp = cut.lastIndexOf(' ');
        out = `${cut.slice(0, sp > maxLen * 0.6 ? sp : maxLen).trim()}…`;
    }
    return `…${out}`;
}
