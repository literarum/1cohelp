'use strict';

/**
 * Опыт неудач: советы, после которых в переписке написали «не помогло».
 *
 * Такой ответ и раньше не подсказывался, но сам неудачный исход терялся: то же действие из
 * другого источника предлагалось с прежним баллом. Здесь исход сохраняется вместе с условиями
 * (коды ошибок и слова симптома). Если в похожем обращении действие уже не помогало, причина с
 * ним опускается ниже — только для похожих обращений: в других случаях тот же совет остаётся
 * полезным. Подтверждённые решения («помогло») не опускаются.
 */

import { contentStems, errorCodes, isAction } from './novice-graph.js';
import { actionCovered } from './novice-negation.js';

const sentencesOf = (t) =>
    String(t ?? '')
        .split(/(?<=[.!?;])\s+|\n+/u)
        .map((s) => s.trim())
        .filter(Boolean);

/** Один неудачный случай ослабляет совет немного, несколько — заметно. */
const ONCE = 0.85;
const SEVERAL = 0.6;

/**
 * @param {Array<{text?:string, answer?:string, ok?:boolean}>} cases
 * @returns {Array<{codes:string[], stems:Set<string>, actions:Array<{text:string, stems:string[]}>}>}
 */
export function buildFailures(cases) {
    const out = [];
    for (const c of cases || []) {
        if (c?.ok !== false || !c.answer || !c.text) continue;
        const actions = sentencesOf(c.answer)
            .filter((s) => isAction(s))
            .map((s) => ({ text: s, stems: contentStems(s) }))
            .filter((a) => a.stems.length >= 2);
        const stems = new Set(contentStems(c.text));
        const codes = errorCodes(c.text);
        if (actions.length && (codes.length || stems.size >= 3))
            out.push({ codes, stems, actions });
    }
    return out;
}

/** Действия, которые не помогли в похожих обращениях: тот же код ошибки или общий симптом. */
export function failuresFor(failures, notes, idf = () => 1) {
    if (!failures?.length) return [];
    const q = new Set(contentStems(notes));
    const codes = errorCodes(notes);
    if (!codes.length && q.size < 3) return [];
    const out = [];
    for (const f of failures) {
        let similar = false;
        if (f.codes.length && codes.length) similar = f.codes.some((c) => codes.includes(c));
        else {
            let all = 0;
            let hit = 0;
            let n = 0;
            for (const s of f.stems) {
                const w = idf(s);
                all += w;
                if (q.has(s)) {
                    hit += w;
                    n++;
                }
            }
            similar = n >= 3 && all > 0 && hit / all >= 0.5;
        }
        if (similar) out.push(...f.actions);
    }
    return out;
}

/**
 * Опустить причины, чьи действия уже не помогали в похожих обращениях.
 * @param {Array<{actions:string[], score:number, why?:string[], confirmed?:boolean}>} causes
 * @param {ReturnType<typeof failuresFor>} failed
 */
export function applyFailures(causes, failed) {
    if (!failed.length) return causes;
    return causes
        .map((c) => {
            if (c.confirmed || !c.actions?.length) return c;
            let n = 0;
            for (const f of failed) if (c.actions.some((a) => actionCovered(a, f))) n++;
            if (!n) return c;
            return {
                ...c,
                score: Math.round(c.score * (n > 1 ? SEVERAL : ONCE) * 100) / 100,
                why: [...(c.why || []), 'в похожем случае не помогло'],
            };
        })
        .sort((a, b) => b.score - a.score);
}
