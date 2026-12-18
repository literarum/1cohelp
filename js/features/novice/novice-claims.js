'use strict';

/**
 * Атомарные утверждения «нужно / не нужно / можно / нельзя» и их проверка по базе.
 *
 * novice-facts.js сверяет числа и сроки. Но ошибка в ответе клиенту чаще в другом:
 * «заявление отправлять не нужно», когда в базе — «необходимо отправить заявление». Здесь из
 * текста выделяются утверждения с модальностью (обязанность или разрешение) и полярностью
 * (утверждение или отрицание), и каждое сравнивается с предложениями базы о том же предмете.
 *
 * Состояния:
 * - confirmed — база говорит то же;
 * - partial — то же, но совпадает лишь часть предмета (сверьте детали);
 * - refuted — база говорит обратное;
 * - conditional — обратное, но в базе это с условием («если…», «при…», «только…»);
 * - conflict — источники базы расходятся между собой;
 * - outdated — подтверждает только устаревший материал («OLD», «утратил силу»);
 * - не найдено — утверждение не показывается (молчание лучше догадки).
 */

import { htmlToText, sentences, stems } from './novice-text.js';

/** Модальность и полярность: need — обязанность, allow — разрешение. */
const PREDICATES = [
    // Порядок важен: отрицательные формы раньше положительных («не нужно» содержит «нужно»).
    [
        'need',
        -1,
        /(?<![\p{L}])не\s+(?:(?:является|являются|был[аио]?|будет)\s+)?(?:нужн\p{L}*|надо|требуется|требуются|обязательн\p{L}*|необходим\p{L}*|следует\s+(?:отправлять|указывать|подавать))(?![\p{L}])/iu,
    ],
    [
        'allow',
        -1,
        /(?<![\p{L}])(?:нельзя|запрещен\p{L}*|не\s+допускается|не\s+разрешается|не\s+может\s+быть|невозможно)(?![\p{L}])/iu,
    ],
    [
        'need',
        1,
        /(?<![\p{L}])(?:нужн\p{L}*|надо|требуется|требуются|обязательн\p{L}*|необходим\p{L}*|следует|должн\p{L}*|должен)(?![\p{L}])/iu,
    ],
    [
        'allow',
        1,
        /(?<![\p{L}])(?:можно|допускается|разрешается|разрешено|возможн[оа])(?![\p{L}])/iu,
    ],
];
const PREDICATE_WORDS =
    /(?<![\p{L}])(?:не|нужн\p{L}*|надо|требу\p{L}*|обязательн\p{L}*|необходим\p{L}*|следует|должн\p{L}*|должен|нельзя|запрещен\p{L}*|допускается|разреш\p{L}*|можно|возможн\p{L}*|невозможно|может|быть)(?![\p{L}])/giu;
const CONDITION_RE =
    /(?<![\p{L}])(?:если|при|в\s+случае|только|кроме|за\s+исключением)(?![\p{L}])/iu;
const OLD_RE =
    /(?:^|\s)(?:old|устар\p{L}*|утратил\p{L}*\s+силу|не\s+актуальн\p{L}*|архив\p{L}*)(?![\p{L}])/iu;
const TRUSTED = new Set([
    'kb',
    'reglament',
    'algorithm',
    'step',
    'pdf',
    'bookmark',
    'tip',
    'notice',
    'mentor',
    'instruction',
]);

/**
 * Утверждения текста.
 * @returns {Array<{sentence:string, family:'need'|'allow', pol:1|-1, cond:boolean,
 *   stems:Set<string>}>}
 */
export function extractStatements(text) {
    const out = [];
    for (const s of sentences(text)) {
        if (s.length < 15 || s.length > 400 || /\?\s*$/.test(s)) continue;
        const p = PREDICATES.find(([, , re]) => re.test(s));
        if (!p) continue;
        // «можно и нельзя», «нужно или не нужно» — обе полярности сразу, это не утверждение.
        if (
            PREDICATES.some(
                ([f, pol, re]) => f === p[0] && pol !== p[1] && re.test(s.replace(p[2], ' ')),
            )
        )
            continue;
        const subject = new Set(stems(s.replace(PREDICATE_WORDS, ' ')).filter((x) => x.length > 2));
        // Предмет из двух слов («отчёт можно отправлять») слишком общий для сверки.
        if (subject.size < 3) continue;
        out.push({
            sentence: s,
            family: p[0],
            pol: p[1],
            cond: CONDITION_RE.test(s),
            stems: subject,
        });
    }
    return out;
}

/** Предложения базы с утверждениями «нужно / нельзя…». */
export class StatementIndex {
    constructor(materials = []) {
        this.items = [];
        const df = new Map();
        for (const m of materials) {
            if (!m?.text || !TRUSTED.has(m.kind)) continue;
            const text = /<[a-z/]/i.test(m.text) ? htmlToText(m.text) : String(m.text);
            if (
                !/нужн|надо|требу|обязат|необход|следует|должн|нельзя|запрещ|допуска|можно|разреш/i.test(
                    text,
                )
            )
                continue;
            const old = OLD_RE.test(m.title || '');
            for (const st of extractStatements(text)) {
                this.items.push({ ...st, key: m.key, title: m.title || '', kind: m.kind, old });
                for (const x of st.stems) df.set(x, (df.get(x) || 0) + 1);
            }
        }
        const n = this.items.length || 1;
        this.idf = (x) => Math.log(1 + n / (1 + (df.get(x) || 0)));
        this.byStem = new Map();
        this.items.forEach((it, i) => {
            for (const x of it.stems) {
                let list = this.byStem.get(x);
                if (!list) this.byStem.set(x, (list = []));
                list.push(i);
            }
        });
    }

    get size() {
        return this.items.length;
    }

    /** Предложения базы о том же предмете: доля веса предмета утверждения, покрытая ими. */
    match(st, { min = 0.4, limit = 4 } = {}) {
        let total = 0;
        for (const x of st.stems) total += this.idf(x);
        if (!total) return [];
        const shared = new Map();
        for (const x of st.stems) {
            const list = this.byStem.get(x);
            // Слишком частое слово предмета не отличает одно утверждение от другого.
            if (!list || list.length > 400) continue;
            for (const i of list) shared.set(i, (shared.get(i) || 0) + this.idf(x));
        }
        const hits = [];
        for (const [i, w] of shared) {
            const it = this.items[i];
            if (it.family !== st.family) continue;
            // Обе стороны о том же: покрыта и большая часть предмета базы.
            let other = 0;
            for (const x of it.stems) other += this.idf(x);
            const sim = Math.min(w / total, w / (other || 1));
            if (sim >= min) hits.push({ item: it, sim });
        }
        hits.sort((a, b) => b.sim - a.sim);
        const seen = new Set();
        return hits.filter((h) => !seen.has(h.item.key) && seen.add(h.item.key)).slice(0, limit);
    }
}

/**
 * Проверка утверждений текста по базе.
 * @param {string} text
 * @param {StatementIndex|null} index
 * @returns {Array<{sentence:string, state:'confirmed'|'partial'|'refuted'|'conditional'|
 *   'conflict'|'outdated', sources:Array<{text:string, title:string, key:string, sim:number}>}>}
 */
export function checkStatements(text, index, { strong = 0.55 } = {}) {
    if (!index?.size) return [];
    const out = [];
    for (const st of extractStatements(text)) {
        const hits = index.match(st);
        if (!hits.length) continue;
        const best = hits[0];
        const near = hits.filter((h) => h.sim >= best.sim * 0.85);
        const fresh = near.filter((h) => !h.item.old);
        const pool = fresh.length ? fresh : near;
        const same = pool.filter((h) => h.item.pol === st.pol);
        const opposite = pool.filter((h) => h.item.pol !== st.pol);
        const cite = (list) =>
            list.slice(0, 2).map((h) => ({
                text: h.item.sentence.slice(0, 260),
                title: h.item.title,
                key: h.item.key,
                sim: Math.round(h.sim * 100) / 100,
            }));
        let state;
        let sources;
        if (same.length && opposite.length && same[0].sim >= strong && opposite[0].sim >= strong) {
            state = 'conflict';
            sources = cite([same[0], opposite[0]]);
        } else if (opposite.length && !same.length) {
            // Обратное утверждение базы — только при уверенном совпадении предмета.
            if (opposite[0].sim < strong) continue;
            state = opposite[0].item.cond && !st.cond ? 'conditional' : 'refuted';
            sources = cite(opposite);
        } else if (opposite.length) {
            // Источники расходятся, но слабо похожи на утверждение — молчим.
            continue;
        } else if (!fresh.length) {
            if (near[0].sim < strong) continue;
            state = 'outdated';
            sources = cite(near);
        } else {
            state = same[0].sim >= strong ? 'confirmed' : 'partial';
            sources = cite(same);
        }
        out.push({ sentence: st.sentence, state, sources });
    }
    return out;
}

const titleKey = (t) =>
    String(t || '')
        .replace(/\s*\(\d+\/\d+\)$/, '')
        .trim()
        .toLowerCase();

/**
 * Противоречия при загрузке базы: утверждения новых статей, обратные утверждениям уже
 * известных материалов или других новых статей. Та же статья (повторная загрузка, одно
 * название), устаревшие материалы и «только если…» против безусловного не считаются.
 * @param {Array<{title:string, text:string}>} articles
 * @param {StatementIndex|null} index — знания до загрузки
 * @returns {Array<{title:string, sentence:string, other:{title:string, text:string},
 *   inBatch:boolean, sim:number}>}
 */
export function findContradictions(articles, index, { strong = 0.6, limit = 50 } = {}) {
    const list = (articles || []).filter((a) => a?.text);
    const titles = new Set(list.map((a) => titleKey(a.title)));
    const own = new StatementIndex(
        list.map((a, i) => ({ key: `new:${i}`, kind: 'kb', title: a.title, text: a.text })),
    );
    const out = [];
    const seen = new Set();
    scan: for (let i = 0; i < list.length; i++) {
        const a = list[i];
        const text = /<[a-z/]/i.test(a.text) ? htmlToText(a.text) : String(a.text);
        for (const st of extractStatements(text)) {
            for (const [idx, inBatch] of [
                [own, true],
                [index, false],
            ]) {
                if (!idx?.size) continue;
                const hits = idx
                    .match(st, { min: strong, limit: 6 })
                    .filter(
                        (h) =>
                            !h.item.old &&
                            h.item.key !== `new:${i}` &&
                            (inBatch
                                ? titleKey(h.item.title) !== titleKey(a.title)
                                : !titles.has(titleKey(h.item.title))),
                    );
                if (!hits.length) continue;
                const top = hits[0];
                // Есть и согласное утверждение того же веса — источники расходятся, не новая статья.
                if (top.item.pol === st.pol || top.item.cond !== st.cond) continue;
                if (hits.some((h) => h.item.pol === st.pol && h.sim >= top.sim * 0.9)) continue;
                const pair = [titleKey(a.title), titleKey(top.item.title)].sort().join('\u0001');
                if (seen.has(pair)) continue;
                seen.add(pair);
                out.push({
                    title: a.title,
                    sentence: st.sentence.slice(0, 260),
                    other: { title: top.item.title, text: top.item.sentence.slice(0, 260) },
                    inBatch,
                    sim: Math.round(top.sim * 100) / 100,
                });
                if (out.length >= limit) break scan;
                break;
            }
        }
    }
    return out;
}

/** Индекс утверждений из знаний помощника (кешируется на объекте знаний). */
export function statementIndexOf(k) {
    if (!k) return null;
    if (!k.statements) k.statements = new StatementIndex(k.byKey ? [...k.byKey.values()] : []);
    return k.statements;
}
