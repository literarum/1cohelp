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
import { errorCodes, quotedPhrases, quoteSpecific } from './novice-graph.js';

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
 * Вероятность, что первая подсказка — именно то, что нужно. Главный признак — отрыв от второй:
 * когда несколько материалов почти равны, помощник выбирает между соседними статьями и чаще
 * ошибается. Ещё важно, какая доля названия — об обращении и сколько в совпадении редких слов
 * («Отказ…» есть всюду, «владелец ЭД не совпадает…» — в одной статье).
 *
 * Логистическая регрессия на 393 размеченных реальных обращениях. Слепая проверка на новых
 * обращениях при пороге LEAD: верны 52 из 62 таких подсказок (84 %), без метки — 48 %.
 * @param {{margin:number, share:number, mass:number}} x margin — отрыв от второго материала,
 *   share — доля названия из слов обращения, mass — сумма редкости общих слов
 */
export function leadChance({ margin, share, mass }) {
    const z = 0.565 * Math.min(3, margin) + 0.422 * share + 0.076 * mass - 0.835;
    return 1 / (1 + Math.exp(-z));
}
/** С этой вероятности первая подсказка помечается «Скорее всего, это». */
export const LEAD = 0.76;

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

/**
 * Есть ли в базе ответ на это обращение: логистическая регрессия на 100 размеченных настоящих
 * обращениях и 160 текстах ошибок. Каждое взято дважды: с полной базой и без верных материалов —
 * так видно, как выглядит обращение, на которое ответа точно нет. Качество (перекрёстная
 * проверка, обращение и его пара всегда вместе): AUC 0,92 на текстах ошибок и 0,66 на пересказе
 * своими словами — поэтому граница NEAR только меняет подачу («точного ответа, похоже, нет»),
 * а ниже NONE похожее свёрнуто, но остаётся доступным.
 */
export const ANSWER = Object.freeze({ near: 0.2, none: 0.15 });

const NN_W = Object.freeze({ lex: 1.378, nn: 0.806, title: 0.103, gap: 1.114, b: -2.103 });
const LEX_W = Object.freeze({ lex: 1.391, title: 1.188, gap: 2.16, b: -2.253 });

/**
 * @param {Array<{score:number, title?:string, neural?:number, learned?:boolean,
 *   suitability:ReturnType<typeof suitability>}>} list показанные материалы, лучший первым
 * @param {{neural:boolean, precision:(m:object)=>number}} ctx neural — работала ли нейросеть,
 *   precision — доля слов названия материала, которые есть в обращении
 * @returns {number} 0…1
 */
export function answerChance(list, { neural, precision }) {
    const top = list[0];
    if (!top) return 0;
    // Точный код ошибки и «помогало в похожих вопросах» — прямые подтверждения.
    if (list.some((m) => m.suitability?.code || m.learned)) return 0.95;
    const lex = top.suitability?.lexical || 0;
    const title = Math.max(...list.slice(0, 3).map(precision));
    const gap = (top.score - (list[1]?.score || 0)) / 5;
    const z = neural
        ? NN_W.lex * lex +
          NN_W.nn * (top.neural || 0) +
          NN_W.title * title +
          NN_W.gap * gap +
          NN_W.b
        : LEX_W.lex * lex + LEX_W.title * title + LEX_W.gap * gap + LEX_W.b;
    return 1 / (1 + Math.exp(-z));
}

/** «Ошибка: …», «пишет: …» — дальше до конца предложения идёт текст ошибки. */
const AFTER_ERROR_RE =
    /(?:ошибк\p{L}*|сообщени\p{L}*|пишет|выда[её]т)\s*(?:[:–—]|\s-\s)\s*([^\n]{12,300})/giu;
/** Строка, которая сама похожа на текст ошибки программы. */
const ERROR_LINE_RE =
    /^\s*((?:Ошибка|Не удалось|Невозможно|Не найден|Отсутству|Превышен|Недопустим|Некорректн|Error|Exception)[^\n]{8,300})/gmu;
/** Сколько значимых слов нужно, чтобы искать текст ошибки в базе. */
const ERROR_WORDS = 4;
/** Доля веса слов ошибки в одном месте материала, с которой текст считается найденным. */
const ERROR_FOUND = 0.6;
const WINDOW = 40;

/**
 * Тексты ошибок, процитированные в заметках: фразы в кавычках, текст после «ошибка:», строки,
 * которые начинаются как сообщение программы.
 * @param {string} notes
 * @returns {string[]}
 */
export function errorTexts(notes) {
    const s = String(notes ?? '');
    const out = quotedPhrases(s).filter(quoteSpecific);
    for (const re of [AFTER_ERROR_RE, ERROR_LINE_RE])
        for (const m of s.matchAll(re)) {
            const t = m[1].split(/(?<=[.!?])\s+(?=\p{Lu})/u)[0].trim();
            if (!out.some((x) => x.includes(t) || t.includes(x))) out.push(t);
        }
    return out;
}

/** Наибольшая доля веса слов запроса в одном месте текста (окно в 40 слов). */
export function windowShare(text, queryStems) {
    const list = stems(plain(text));
    let total = 0;
    for (const { w } of queryStems) total += w;
    if (!total) return 0;
    let best = 0;
    for (let i = 0; i < Math.max(1, list.length); i += WINDOW / 4) {
        const part = new Set(list.slice(i, i + WINDOW));
        let got = 0;
        for (const { st, w } of queryStems) if (part.has(st)) got += w;
        if (got > best) best = got;
        if (i + WINDOW >= list.length) break;
    }
    return best / total;
}

/**
 * Процитированная ошибка, которой нет ни в одном материале базы; '' — ошибки нет в заметках или
 * она нашлась. Это проверяемый факт, а не оценка похожести.
 * @param {string} notes
 * @param {{stemsOf:(t:string)=>Array<{st:string, w:number}>,
 *   find:(t:string)=>Array<{title?:string, text?:string}>}} ctx find — лучшие материалы по тексту
 */
export function unknownError(notes, { stemsOf, find }) {
    let missed = '';
    for (const t of errorTexts(notes)) {
        const q = stemsOf(t);
        if (q.length < ERROR_WORDS || errorCodes(t).length) continue;
        if (find(t).some((m) => windowShare(`${m.title || ''}\n${m.text || ''}`, q) >= ERROR_FOUND))
            return '';
        missed ||= t;
    }
    return missed;
}
