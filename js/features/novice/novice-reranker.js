'use strict';

/**
 * Обучаемый порядок выдачи (Learning to Rank) — по своим данным, локально.
 *
 * Гибридный балл материала — сумма признаков с весами: совпадение ключевых слов (bm), поиск по
 * всему тексту с весами слов из переписок (bmw), покрытие названия (tcov), название целиком в
 * заметках (ph), тема (tp), устойчивые выражения (term), смысловая близость к названию и тексту
 * (dt, db), к документу целиком (art) и нейросетевая близость (nn). Ручные веса подобраны по
 * размеченной выборке; здесь веса учатся отличать подходящий материал от похожего, но не
 * подходящего, на вопросах из ваших же данных:
 * - вопрос коллеги → статья или закладка из ответа наставника (ссылка);
 * - вопрос из переписки → материал, который ответ наставника почти дословно пересказывает
 *   (слабое свидетельство: открытия и копирования безусловным доказательством не считаются);
 * - 👍 и выбранные материалы по прошлым обращениям.
 * Функция потерь — попарная логистическая: L = log(1 + e^-(s⁺ − s⁻)), где s⁺ — балл подходящего
 * материала, s⁻ — неподходящего из тех же кандидатов.
 *
 * Защита от самообмана (утечки): вопросы делятся на обучение / подбор / независимую проверку
 * (70/15/15) по отпечатку вопроса, так что один и тот же вопрос не попадает в разные части.
 * Обученные веса используются, только если на независимой проверке порядок не хуже ручного, —
 * иначе остаются ручные. Отчёт о сравнении виден во вкладке «Обучение».
 */

import { hashText } from './novice-text.js';

export const RANK_FEATURES = Object.freeze([
    'bm',
    'bmw',
    'tcov',
    'ph',
    'tp',
    'term',
    'dt',
    'db',
    'art',
    'nn',
]);

const score = (w, r) => {
    let s = 0;
    for (const f of RANK_FEATURES) s += (w[f] || 0) * r.x[f];
    return s * r.mult;
};

/**
 * Качество порядка на группах: P@1, nDCG@5, Recall@20 (подходящие — rel > 0; несколько частей
 * одного документа — один ответ).
 * @param {Array<{rows:Array<{x:object, mult:number, rel:number, doc:string}>}>} groups
 * @param {Record<string, number>} w
 */
export function evaluateRanker(groups, w) {
    let p1 = 0;
    let nd = 0;
    let r20 = 0;
    for (const g of groups) {
        const sorted = [...g.rows].sort((a, b) => score(w, b) - score(w, a));
        const seen = new Set();
        const docs = [];
        for (const r of sorted) {
            if (seen.has(r.doc)) continue;
            seen.add(r.doc);
            docs.push(r);
        }
        if (docs[0]?.rel > 0) p1++;
        let dcg = 0;
        docs.slice(0, 5).forEach((r, i) => {
            if (r.rel > 0) dcg += 1 / Math.log2(i + 2);
        });
        const nRel = new Set(g.rows.filter((r) => r.rel > 0).map((r) => r.doc)).size;
        let ideal = 0;
        for (let i = 0; i < Math.min(5, nRel); i++) ideal += 1 / Math.log2(i + 2);
        nd += ideal ? dcg / ideal : 0;
        if (docs.slice(0, 20).some((r) => r.rel > 0)) r20++;
    }
    const n = groups.length || 1;
    return {
        n: groups.length,
        p1: Math.round((1000 * p1) / n) / 10,
        ndcg5: Math.round((1000 * nd) / n) / 10,
        recall20: Math.round((1000 * r20) / n) / 10,
    };
}

/**
 * Попарная логистическая регрессия с неотрицательными весами (признаки — «больше значит
 * лучше»; отрицательный вес на малой выборке — переобучение, а не знание).
 */
export function trainRanker(groups, init, { epochs = 40, lr = 0.05, l2 = 0.002, negatives = 12 } = {}) {
    const w = { ...init };
    const pairs = [];
    for (const g of groups) {
        const pos = g.rows.filter((r) => r.rel > 0);
        if (!pos.length) continue;
        // Самые опасные неподходящие — те, что ручной балл ставит высоко («трудные» примеры).
        const neg = g.rows
            .filter((r) => r.rel <= 0)
            .sort((a, b) => score(init, b) - score(init, a))
            .slice(0, negatives);
        for (const p of pos) for (const q of neg) pairs.push([p, q, g.weight || 1]);
    }
    if (!pairs.length) return { w, pairs: 0 };
    for (let e = 0; e < epochs; e++) {
        const grad = {};
        for (const f of RANK_FEATURES) grad[f] = 0;
        let total = 0;
        for (const [p, q, gw] of pairs) {
            const d = score(w, p) - score(w, q);
            // σ(−d): насколько пара ещё перепутана.
            const g = gw / (1 + Math.exp(Math.min(30, d)));
            for (const f of RANK_FEATURES) grad[f] += g * (p.x[f] * p.mult - q.x[f] * q.mult);
            total += gw;
        }
        for (const f of RANK_FEATURES) {
            const step = lr * (grad[f] / total - l2 * ((w[f] || 0) - (init[f] || 0)));
            w[f] = Math.max(0, (w[f] || 0) + step);
        }
    }
    for (const f of RANK_FEATURES) w[f] = Math.round(w[f] * 1000) / 1000;
    return { w, pairs: pairs.length };
}

/** Часть выборки по отпечатку вопроса: 0–69 обучение, 70–84 подбор, 85–99 проверка. */
const partOf = (q) => {
    const h = parseInt(hashText(String(q).toLowerCase().replace(/\s+/g, ' ')).slice(-4), 36) % 100;
    return h < 70 ? 'train' : h < 85 ? 'val' : 'test';
};

/**
 * Обучить, подобрать и проверить: обученные веса принимаются, только если на подборе они
 * лучше ручных, а на независимой проверке — не хуже.
 * @param {Array<{q:string, rows:Array<object>, weight?:number}>} groups
 * @param {Record<string, number>} base ручные веса
 * @returns {{w:Record<string,number>, used:boolean, report:object}}
 */
export function fitRanker(groups, base, { minGroups = 60, minTest = 12, prior = null } = {}) {
    const usable = groups.filter((g) => g.rows.some((r) => r.rel > 0) && g.rows.some((r) => r.rel <= 0));
    const split = { train: [], val: [], test: [] };
    for (const g of usable) split[partOf(g.q)].push(g);
    const report = {
        queries: usable.length,
        train: split.train.length,
        val: split.val.length,
        test: split.test.length,
        base: null,
        learned: null,
        reason: '',
    };
    if (usable.length < minGroups || split.val.length < minTest || split.test.length < minTest) {
        report.reason = `мало примеров для надёжной проверки (${usable.length} вопросов, на проверку ${split.test.length}; нужно от ${minGroups} и ${minTest})`;
        // Своих примеров мало — веса из профиля обучения (они прошли проверку там, где учились).
        if (prior) {
            report.reason += ' — порядок из профиля обучения';
            return { w: { ...prior }, used: true, fromProfile: true, report };
        }
        return { w: { ...base }, used: false, report };
    }
    const obj = (r) => r.ndcg5 + 0.5 * r.p1;
    let best = null;
    // Начальные точки: ручные веса и, если загружен профиль, веса профиля (дообучение от них
    // со штрафом за уход от них) и сами веса профиля без изменений.
    const starts = prior ? [base, prior] : [base];
    for (const init of starts) {
        for (const lr of [0.02, 0.05, 0.12]) {
            for (const l2 of [0.002, 0.02, 0.2]) {
                const t = trainRanker(split.train, init, { lr, l2 });
                const v = evaluateRanker(split.val, t.w);
                if (!best || obj(v) > obj(best.val))
                    best = { ...t, lr, l2, val: v, fromProfile: init === prior };
            }
        }
    }
    if (prior) {
        const v = evaluateRanker(split.val, prior);
        if (obj(v) > obj(best.val))
            best = { w: { ...prior }, pairs: 0, lr: 0, l2: 0, val: v, fromProfile: true };
    }
    const baseVal = evaluateRanker(split.val, base);
    const baseTest = evaluateRanker(split.test, base);
    const test = evaluateRanker(split.test, best.w);
    report.base = { val: baseVal, test: baseTest };
    report.learned = { val: best.val, test, pairs: best.pairs, lr: best.lr, l2: best.l2 };
    if (prior)
        report.prior = {
            val: evaluateRanker(split.val, prior),
            test: evaluateRanker(split.test, prior),
        };
    const used = obj(best.val) > obj(baseVal) && obj(test) >= obj(baseTest);
    report.reason = used
        ? best.fromProfile
            ? 'порядок от профиля обучения, дообученный на своих вопросах, лучше ручного на отложенных'
            : 'обученный порядок лучше ручного на отложенных вопросах'
        : 'обучение не дало прироста на отложенных вопросах — оставлен ручной порядок';
    return {
        w: used ? best.w : { ...base },
        used,
        fromProfile: used && best.fromProfile,
        report,
        learnedW: best.w,
    };
}
