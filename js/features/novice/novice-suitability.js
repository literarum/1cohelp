'use strict';

/**
 * Абсолютная пригодность подсказки: не «лучший из найденного», а «годится ли вообще».
 *
 * Оценки поиска нормируются по лучшему результату запроса, поэтому среди совсем неподходящих
 * материалов всё равно находится «первый». Здесь каждый материал оценивается сам по себе:
 * - relevance — какая доля веса значимых слов обращения есть в материале (или точный код
 *   ошибки из заметок);
 * - applicability — применимость к условиям обращения (novice-applicability.js);
 * - evidence — надёжность источника (регламент и база знаний выше закладки и объявления);
 * - freshness — давность (старые объявления);
 * - contradiction — материал противоречит установленным измерениям обращения;
 * - completeness — хватает ли текста для рекомендации.
 * Ниже порога SUITABILITY.min материал не показывается: лучше промолчать, чем подсказать
 * не то. Если не прошёл ни один — помощник честно говорит, что уверенного ответа в базе нет.
 */

import { htmlToText, stems } from './novice-text.js';

/**
 * Пороги откалиброваны на ручной разметке 100 реальных обращений (80 с ответом в базе, 20 без
 * него) и 15 обращениях не по теме: P@1 56,3 → 56,3, nDCG@5 44,5 → 44,6, подсказки на вопросы
 * не по теме 15/15 → 2/15, молчание без ответа в базе 0/20 → 2/20 (query 0,35: выше уже
 * замолкают верные ответы). query — лучший материал обращения должен быть не ниже, иначе
 * помощник молчит; min — порог для каждого материала. Без смысловой модели (свежая база)
 * действуют мягкие пороги только по словам.
 */
export const SUITABILITY = {
    query: 0.35,
    min: 0.15,
    lexicalQuery: 0.1,
    lexicalMin: 0.05,
    // Слабое обращение: лучший материал ниже weakQuery, и ни у одного из трёх лучших в
    // названии нет значимых слов заметок (покрытие с весом редкости ниже titleCoverage) —
    // помощник молчит. Разметка: молчание без ответа в базе 2/20 → 3/20, P@1 и nDCG@5 те же
    // на всём плато weakQuery 0,37–0,39 и titleCoverage 0,05–0,15; с 0,40 замолкает верный
    // ответ (P@1 56,3 → 55,0).
    weakQuery: 0.38,
    titleCoverage: 0.1,
};

/**
 * Доля значимых слов заметок (с весом редкости), которые есть в названии материала.
 * @param {{title?:string}} m
 * @param {Array<{st:string, w:number}>} queryStems queryStemsOf
 * @param {(t:string)=>string} [expand] раскрытие сокращений (как у заметок)
 */
export function titleCoverage(m, queryStems, expand = (t) => t) {
    return queryStemShare(plain(m?.title), queryStems, expand);
}

/** Доля значимых слов обращения (по весу редкости), которые есть в тексте. */
export function queryStemShare(text, queryStems, expand = (t) => t) {
    if (!queryStems?.length) return 0;
    const title = new Set(stems(expand(text)));
    let all = 0;
    let hit = 0;
    for (const { st, w } of queryStems) {
        all += w;
        if (title.has(st)) hit += w;
    }
    return all ? hit / all : 0;
}
/** Косинус смысловой модели: ниже SEM_FLOOR — случайное сходство, от SEM_FULL — полное. */
export const SEM_FLOOR = 0.3;
/** Нижняя граница релевантности материала, который помогал в похожих обращениях. */
export const LEARNED_FLOOR = 0.5;
export const SEM_FULL = 0.7;

const EVIDENCE = {
    reglament: 1,
    algorithm: 1,
    step: 1,
    kb: 1,
    instruction: 0.95,
    pdf: 0.9,
    mentor: 0.9,
    bookmark: 0.85,
    tip: 0.85,
    notice: 0.8,
};

const plain = (t) => {
    const s = String(t || '');
    return /<[a-z/]/i.test(s) ? htmlToText(s) : s;
};

/**
 * Слово «частое» и не говорит о предмете, если встречается больше чем в COMMON_SHARE материалов
 * (на большой базе это idf < 2) и не реже COMMON_MIN раз: в маленькой базе из нескольких
 * статей доля любого слова велика, но частым оно от этого не становится.
 */
const COMMON_SHARE = 0.135;
const COMMON_MIN = 5;

/**
 * Значимые основы обращения с весами. Слово, которого нет в базе, весит как самое редкое:
 * «испечь пирог» не должно найти «годный» материал по одному случайному общему слову.
 * @param {string} text
 * @param {{idf:(st:string)=>number, df?:Map<string,number>, N?:number}} index
 * @returns {Array<{st:string, w:number}>}
 */
export function queryStemsOf(text, index) {
    const n = Math.max(1, index.N || 1);
    const rare = Math.log(1 + n);
    const out = new Map();
    // «До сих пор» — оборот речи, а не предмет обращения.
    for (const st of stems(String(text || '').replace(/до\s+сих\s+пор/giu, ' '))) {
        if (st.length <= 2 || out.has(st)) continue;
        const df = index.df?.get(st) || 0;
        if (df >= COMMON_MIN && df / n > COMMON_SHARE) continue;
        const w = index.idf(st);
        out.set(st, w > 0 ? w : rare);
    }
    return [...out].map(([st, w]) => ({ st, w }));
}

/**
 * @param {{kind?:string, title?:string, text?:string}} m
 * @param {{queryStems:Array<{st:string, w:number}>, codes?:string[],
 *   applicability?:{factor:number}|null, freshness?:number, semantic?:number,
 *   neural?:number, learned?:boolean}} ctx
 */
export function suitability(m, ctx) {
    const text = plain(m.text);
    const mine = new Set(stems(`${m.title || ''}\n${text}`));
    let total = 0;
    let got = 0;
    for (const { st, w } of ctx.queryStems || []) {
        total += w;
        if (mine.has(st)) got += w;
    }
    const lexical = total ? got / total : 0;
    // Смысловая близость в той же шкале: косинус от SEM_FLOOR (случайное сходство) до SEM_FULL.
    const semantic =
        typeof ctx.semantic === 'number'
            ? Math.max(0, Math.min(1, (ctx.semantic - SEM_FLOOR) / (SEM_FULL - SEM_FLOOR)))
            : 0;
    // Нейросетевая модель (своя шкала: доля пути от 90-го процентиля к полному совпадению).
    const neural = typeof ctx.neural === 'number' ? Math.min(1, ctx.neural) : 0;
    const hasSemantic = typeof ctx.semantic === 'number' || neural > 0;
    const sense = Math.max(semantic, neural);
    let relevance = hasSemantic ? 0.5 * lexical + 0.5 * sense : lexical;
    // Специалист отмечал материал полезным в похожем обращении — подтверждённая опора.
    if (ctx.learned) relevance = Math.max(relevance, LEARNED_FLOOR);
    let code = false;
    const low = text.toLowerCase();
    if ((ctx.codes || []).some((c) => c && low.includes(String(c).toLowerCase()))) {
        // Точный код ошибки из заметок — самый надёжный признак предмета.
        relevance = 1;
        code = true;
    }
    const applicability = ctx.applicability ? Math.min(1, ctx.applicability.factor) : 1;
    const contradiction = applicability < 0.5 ? 1 : 0;
    const evidence = EVIDENCE[m.kind] ?? 0.75;
    const freshness = ctx.freshness ?? 1;
    const completeness = Math.min(1, 0.4 + text.length / 600);
    const score =
        relevance *
        applicability *
        (0.6 + 0.4 * evidence) *
        freshness *
        (0.7 + 0.3 * completeness) *
        (contradiction ? 0.5 : 1);
    const r = (x) => Math.round(x * 1000) / 1000;
    return {
        lexical: r(lexical),
        semantic: r(semantic),
        neural: r(neural),
        relevance: r(relevance),
        hasSemantic,
        code,
        applicability: r(applicability),
        evidence,
        freshness: r(freshness),
        contradiction,
        completeness: r(completeness),
        score: r(score),
    };
}

/**
 * Вероятность, что материал действительно поможет: логистическая регрессия на 100 размеченных
 * реальных обращениях (проверка с перекрёстной проверкой по обращениям). При пороге SURE доля
 * полезных среди показанных — 45 % против 33 % без порога. Без нейросети — свои веса.
 * @param {{suitability:ReturnType<typeof suitability>, learned?:boolean}} m
 * @param {{ratio:number, coverage:number}} ctx ratio — балл относительно первого материала,
 *   coverage — titleCoverage
 */
export function relevanceChance(m, { ratio, coverage }) {
    const s = m.suitability || {};
    // Точный код ошибки и «помогало в похожих вопросах» — прямые подтверждения.
    if (s.code) return 0.95;
    const z =
        s.neural > 0
            ? 2.01 * s.neural + 1.3 * coverage + 1.41 * ratio - 2.62
            : 1.35 * (s.lexical || 0) +
              0.46 * (s.semantic || 0) +
              1.23 * coverage +
              1.56 * ratio -
              2.94;
    const p = 1 / (1 + Math.exp(-z));
    return m.learned ? Math.max(p, 0.6) : p;
}
/** С этой вероятности материал показывается сразу, ниже — в «Возможно, пригодится». */
export const SURE = 0.35;

/**
 * Отбор по пригодности: если даже лучший материал ниже порога обращения (и нет точного кода
 * ошибки) — не показывается ничего; иначе — материалы не ниже порога материала.
 * @template {{suitability:ReturnType<typeof suitability>}} T
 * @param {T[]} list
 * @returns {{kept:T[], withheld:T[]}}
 */
export function selectSuitable(list, opts = {}) {
    if (!list.length) return { kept: [], withheld: [] };
    const sem = list.some((m) => m.suitability.hasSemantic);
    const q = sem ? SUITABILITY.query : SUITABILITY.lexicalQuery;
    const min = sem ? SUITABILITY.min : SUITABILITY.lexicalMin;
    const best = Math.max(...list.map((m) => m.suitability.score));
    const code = list.some((m) => m.suitability.code);
    if (best < q && !code) return { kept: [], withheld: list.slice() };
    // Слабое обращение без опоры в названиях материалов (см. SUITABILITY.weakQuery).
    if (sem && !code && opts.coverage && best < SUITABILITY.weakQuery) {
        const top = [...list].sort((a, b) => b.suitability.score - a.suitability.score).slice(0, 3);
        if (top.every((m) => opts.coverage(m) < SUITABILITY.titleCoverage))
            return { kept: [], withheld: list.slice(), weak: true };
    }
    const kept = list.filter((m) => m.suitability.code || m.suitability.score >= min);
    return { kept, withheld: list.filter((m) => !kept.includes(m)) };
}
