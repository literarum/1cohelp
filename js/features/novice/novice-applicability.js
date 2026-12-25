'use strict';

/**
 * Предметная проверка применимости материала к обращению.
 *
 * Похожие слова и близкие смысловые векторы не должны перекрывать противоречие по существу:
 * инструкция по 6-НДФЛ в ФНС не подходит к обращению про ЕФС-1 в СФР, даже если в обоих
 * «отправка», «ошибка» и «сертификат». Здесь сравниваются измерения обращения и материала
 * (novice-facets.js) и вычисляется множитель балла:
 * - жёсткое противоречие (другое ведомство или канал СФР, документ другого ведомства) — балл
 *   сильно снижается, и никакая близость текстов его не компенсирует;
 * - мягкое (другой документ того же ведомства, противоположная операция «отправка ↔
 *   получение», другой код ошибки) — снижается умеренно;
 * - совпадение (тот же документ, тот же код ошибки) — немного повышается.
 * Если измерение в материале не определено, оно не влияет: общий материал не наказывается.
 */

import { versionMismatch } from './novice-validity.js';

/** Совместимы ли ведомства: «СФР» без канала подходит к обоим каналам. */
export function agencyCompatible(a, b) {
    if (a === b) return true;
    if (a === 'sfr') return b === 'pfr' || b === 'fss';
    if (b === 'sfr') return a === 'pfr' || a === 'fss';
    return false;
}

/** Направления операций: отправка и получение — противоположны. */
const OUT_STAGES = new Set(['send', 'sent']);
const IN_STAGES = new Set(['receive']);

export const SPECIFIC_AGENCIES = new Set(['fns', 'pfr', 'fss', 'stat', 'sfr']);

/** Насколько сильно влияет каждое противоречие (обучается по отзывам: novice-feedback.js). */
export const APPLICABILITY = Object.freeze({
    hard: 0.42,
    soft: 0.82,
    docMatch: 1.12,
    docText: 1.04,
    codeMatch: 1.25,
    codeMiss: 0.85,
    min: 0.3,
    max: 1.4,
});

/**
 * Применимость материала к обращению.
 * @param {ReturnType<import('./novice-facets.js').caseFacets>} kase
 * @param {ReturnType<import('./novice-facets.js').materialFacets>} mat
 * @param {{strict?: Record<string, number>}} [opts] strict — выученная строгость по измерениям
 *   (👎 «не то ведомство» делает измерение строже).
 * @returns {{factor:number, conflict:boolean, reasons:string[], matches:string[]}}
 */
export function applicability(kase, mat, opts = {}) {
    const W = APPLICABILITY;
    const strict = opts.strict || {};
    let factor = 1;
    let conflict = false;
    const reasons = [];
    const matches = [];
    if (!kase || !mat) return { factor, conflict, reasons, matches };
    const pow = (dim, base) => Math.pow(base, 1 + (strict[dim] || 0));
    // Ведомство: только если в обращении ровно одно конкретное ведомство.
    const ka = [...kase.agency].filter((a) => SPECIFIC_AGENCIES.has(a));
    const ma = [...mat.agency].filter((a) => SPECIFIC_AGENCIES.has(a));
    if (ka.length === 1 && ma.length) {
        const ok = ma.some((a) => agencyCompatible(ka[0], a));
        if (!ok) {
            factor *= pow('agency', W.hard);
            conflict = true;
            reasons.push('другое ведомство');
        } else if (
            mat.title?.agency?.size &&
            ![...mat.title.agency].some((a) => agencyCompatible(ka[0], a))
        ) {
            // В названии — другое ведомство, наше упомянуто лишь в тексте.
            factor *= pow('agency', W.soft);
            reasons.push('в названии другое ведомство');
        }
    }
    // Документ: по названию материала (в тексте документы упоминаются мимоходом: «например,
    // декларации»). Упоминание только в тексте лишь немного поднимает.
    const tdoc = mat.title?.doc || new Set();
    if (kase.doc.size) {
        if ([...kase.doc].some((d) => tdoc.has(d))) {
            factor *= W.docMatch;
            matches.push('тот же документ');
        } else if ([...kase.doc].some((d) => mat.doc.has(d))) {
            factor *= W.docText;
        } else if (tdoc.size && !conflict) {
            factor *= pow('doc', W.soft);
            reasons.push('другой документ');
        }
    }
    // Направление: отправка ↔ получение (обращения — из карточки случая, материала — по названию).
    const tstage = mat.title?.stage || new Set();
    const mOut = [...tstage].some((s) => OUT_STAGES.has(s));
    const mIn = [...tstage].some((s) => IN_STAGES.has(s));
    if (kase.direction && mOut !== mIn && (kase.direction === 'out') !== mOut) {
        factor *= pow('stage', W.soft);
        reasons.push(
            kase.direction === 'out'
                ? 'про получение, а не отправку'
                : 'про отправку, а не получение',
        );
    }
    // Срок действия (сертификат, доверенность): по названию материала — «Сертификат просрочен»
    // не подходит к «сертификат действующий, но не виден».
    const kv = kase.validity || new Set();
    const tv = mat.title?.validity || new Set();
    if (kv.size === 1 && tv.size === 1 && !tv.has([...kv][0])) {
        factor *= pow('validity', W.soft);
        reasons.push(
            kv.has('valid')
                ? 'про просроченный, а у клиента действующий'
                : 'про действующий, а у клиента просроченный',
        );
    }
    // Версия программы: статья «в БП 2.0» и клиент с БП 3.0 — порядок действий другой.
    const ver = versionMismatch(kase.versions, mat.title?.versions);
    if (ver) {
        factor *= pow('versions', W.soft);
        reasons.push(`про ${ver.label} ${ver.material}, а у клиента ${ver.client}`);
    }
    // Код ошибки — самый точный признак.
    if (kase.codes.size) {
        if ([...kase.codes].some((c) => mat.codes.has(c))) {
            factor *= W.codeMatch;
            matches.push('тот же код ошибки');
        } else if (mat.codes.size) {
            factor *= pow('codes', W.codeMiss);
            reasons.push('другой код ошибки');
        }
    }
    factor = Math.max(W.min, Math.min(W.max, factor));
    return { factor, conflict, reasons, matches };
}

/**
 * Предметная подпись обращения для переноса отзывов (14.1): конкретное ведомство, документы,
 * коды ошибок, направление и срок действия. Хранится вместе с 👎 — отказ переносится на другое
 * обращение, только если подписи совместимы, а не просто похожи слова.
 * @returns {{a:string[], d:string[], c:string[], s:string, v:string[]}}
 */
export function contextSignature(kase) {
    if (!kase) return null;
    const list = (x) => [...(x || [])].map(String).slice(0, 6);
    return {
        a: list(kase.agency).filter((x) => SPECIFIC_AGENCIES.has(x)),
        d: list(kase.doc),
        c: list(kase.codes),
        s: kase.direction || '',
        v: kase.validity?.size === 1 ? list(kase.validity) : [],
    };
}

/** Совместимы ли подписи двух обращений (нет подписи у одного — совместимы). */
export function signaturesCompatible(x, y) {
    if (!x || !y) return true;
    const disjoint = (a = [], b = [], same = (p, q) => p === q) =>
        a.length > 0 && b.length > 0 && !a.some((p) => b.some((q) => same(p, q)));
    if (disjoint(x.a, y.a, agencyCompatible)) return false;
    if (disjoint(x.c, y.c)) return false;
    if (disjoint(x.d, y.d)) return false;
    if (x.s && y.s && x.s !== y.s) return false;
    if (disjoint(x.v, y.v)) return false;
    return true;
}
