'use strict';

/**
 * Почему подсказка не подошла: причина 👎 определяется сама, по отличиям материала от
 * обращения. Выбирать одну из причин после каждого отзыва специалисту не нужно.
 *
 * - agency, doc, stage, validity — материал про другое ведомство, другой документ, другой этап
 *   (отправка/получение) или другой срок действия. Такое измерение становится строже для всех
 *   обращений (learning.strict → novice-applicability.js): похожие несовпадения опускаются
 *   сильнее.
 * - stale — устаревший материал (OLD, давнее объявление): понижается сам материал (как и при
 *   любом 👎), измерения не трогаются.
 * - generic — общий материал, мало связанный со словами обращения.
 * - null — причина не установлена: остаётся обычный отрицательный сигнал.
 *
 * 👍 на материал, который отличается от обращения в каком-то измерении, наоборот, смягчает
 * строгость этого измерения: значит, отличие не мешало.
 */

const DIMENSIONS = [
    [/ведомств/, 'agency'],
    [/документ/, 'doc'],
    [/получени|отправк/, 'stage'],
    [/просроченн|действующ/, 'validity'],
];

export const REASON_LABELS = Object.freeze({
    agency: 'не то ведомство',
    doc: 'не тот документ',
    stage: 'не тот этап (отправка или получение)',
    validity: 'не тот срок действия',
    stale: 'устаревший материал',
    generic: 'слишком общий материал',
});

/** Насколько меняется строгость измерения за один отзыв и её предел. */
const STRICT_STEP_DOWN = 0.15;
const STRICT_STEP_UP = 0.1;
const STRICT_MAX = 1;

/** Измерения, в которых материал отличается от обращения (по причинам применимости). */
export function mismatchDimensions(m) {
    const out = new Set();
    for (const r of m?.mismatch || [])
        for (const [re, dim] of DIMENSIONS) if (re.test(String(r))) out.add(dim);
    return [...out];
}

/**
 * Вероятная причина 👎.
 * @param {{title?:string, mismatch?:string[], suitability?:object}} m
 * @returns {{reason:string|null, dims:string[]}}
 */
export function dislikeReason(m) {
    const dims = mismatchDimensions(m);
    if (dims.length) return { reason: dims[0], dims };
    const s = m?.suitability;
    if (/^OLD\b/i.test(m?.title || '') || (s && s.freshness < 0.7))
        return { reason: 'stale', dims: [] };
    if (s && !s.code && s.lexical < 0.25 && Math.max(s.semantic || 0, s.neural || 0) < 0.5)
        return { reason: 'generic', dims: [] };
    return { reason: null, dims: [] };
}

/**
 * Обновить выученную строгость измерений по отзыву.
 * @param {object} learning
 * @param {{title?:string, mismatch?:string[], suitability?:object}} m
 * @param {'up'|'down'} signal
 * @returns {{reason:string|null, dims:string[]}}
 */
export function learnFromRating(learning, m, signal) {
    const r = dislikeReason(m);
    const strict = (learning.strict ||= {});
    if (signal === 'down') {
        for (const d of r.dims)
            strict[d] = Math.min(STRICT_MAX, round((strict[d] || 0) + STRICT_STEP_DOWN));
        if (r.reason) {
            const counts = (learning.dislikeReasons ||= {});
            counts[r.reason] = (counts[r.reason] || 0) + 1;
        }
    } else if (signal === 'up') {
        for (const d of r.dims)
            if (strict[d]) strict[d] = Math.max(0, round(strict[d] - STRICT_STEP_UP));
    }
    return r;
}

const round = (x) => Math.round(x * 1000) / 1000;

/** Сводка для «Качества»: какие причины встречались и что стало строже. */
export function strictnessSummary(learning) {
    const strict = Object.entries(learning?.strict || {}).filter(([, v]) => v > 0);
    const reasons = Object.entries(learning?.dislikeReasons || {});
    if (!strict.length && !reasons.length) return null;
    return {
        strict: strict.map(([d, v]) => ({ dim: d, label: REASON_LABELS[d] || d, value: v })),
        reasons: reasons
            .sort((a, b) => b[1] - a[1])
            .map(([r, n]) => ({ reason: r, label: REASON_LABELS[r] || r, count: n })),
    };
}
