'use strict';

/**
 * Поиск по отрывкам для встроенной нейросети помощника (novice-bert-int8.js).
 *
 * 1. Материал читается не одним началом текста, а отрывками «название + кусок»: ответ часто лежит
 *    в середине статьи. Близость материала к заметкам — у лучшего отрывка, с добавкой за название.
 * 2. Из векторов убирается общий фон базы: среднее и три главных направления («all-but-the-top»,
 *    Mu, Viswanath, 2018). У e5 косинус двух любых текстов — 0,75–0,9, и всё в базе говорит об
 *    одной отчётности; после вычитания остаётся то, чем тексты различаются.
 *
 * Замер на 85 размеченных настоящих запросах (только нейросеть, полная база): nDCG@5 13 → 25; вся
 * выдача помощника: 41,0 → 48,6, верная первая подсказка 52 % → 58 %.
 */

/** Знаков в отрывке и сколько отрывков у одного материала. */
export const PASSAGE = Object.freeze({ chars: 500, max: 8 });
/** Доля близости к названию в общей близости материала. */
const TITLE_SHARE = 0.2;
/** Близость после вычитания фона: 0 — не связаны, 1 — об одном и том же. */
export const PASSAGE_SCALE = Object.freeze({ floor: 0.15, full: 0.55, candidate: 0.2 });
/** Сколько главных направлений фона убирать. */
const DIRECTIONS = 3;

/**
 * Отрывки текста по границам предложений.
 * @param {string} text
 * @returns {string[]}
 */
export function splitPassages(text, { chars = PASSAGE.chars, max = PASSAGE.max } = {}) {
    const out = [];
    let cur = '';
    for (const s of String(text || '').split(/(?<=[.!?\n])\s+/u)) {
        if (cur && cur.length + s.length > chars) {
            out.push(cur);
            cur = '';
        }
        cur = `${cur} ${s}`.trim();
        while (cur.length > chars * 1.6) {
            out.push(cur.slice(0, chars));
            cur = cur.slice(chars);
        }
        if (out.length >= max) return out.slice(0, max);
    }
    if (cur) out.push(cur);
    return out.slice(0, max);
}

const dot = (a, b, ao = 0, bo = 0, n = b.length) => {
    let s = 0;
    for (let j = 0; j < n; j++) s += a[ao + j] * b[bo + j];
    return s;
};

function normalize(v) {
    const n = Math.sqrt(dot(v, v)) || 1;
    for (let j = 0; j < v.length; j++) v[j] /= n;
    return v;
}

export function meanVector(vecs) {
    const list = vecs.filter((v) => v?.some((x) => x !== 0));
    if (!list.length) return null;
    const m = new Float32Array(list[0].length);
    for (const v of list) for (let j = 0; j < m.length; j++) m[j] += v[j] / list.length;
    return m;
}

/**
 * Фон базы: среднее и главные направления отклонений (итерации подпространства, по выборке).
 * @param {Float32Array[]} vecs
 */
export function backgroundOf(vecs, { directions = DIRECTIONS, sample = 2500 } = {}) {
    const mean = meanVector(vecs);
    if (!mean) return null;
    const D = mean.length;
    const step = Math.max(1, Math.floor(vecs.length / sample));
    const rows = [];
    for (let i = 0; i < vecs.length; i += step) {
        const v = vecs[i];
        if (!v?.some((x) => x !== 0)) continue;
        rows.push(normalize(v.map((x, j) => x - mean[j])));
    }
    // Мало текстов: направления были бы не фоном, а самими темами — хватает среднего.
    const r = rows.length < 200 ? 0 : directions;
    const dirs = [];
    for (let d = 0; d < r; d++) {
        let u = normalize(
            Float32Array.from({ length: D }, (_, j) => Math.sin((j + 1) * (d + 1.7))),
        );
        for (let it = 0; it < 20; it++) {
            const next = new Float32Array(D);
            for (const x of rows) {
                const p = dot(x, u);
                for (let j = 0; j < D; j++) next[j] += p * x[j];
            }
            for (const w of dirs) {
                const p = dot(next, w);
                for (let j = 0; j < D; j++) next[j] -= p * w[j];
            }
            u = normalize(next);
        }
        dirs.push(u);
    }
    return { mean, dirs };
}

/** Вектор без фона: минус среднее (своё у вопросов и у текстов), минус главные направления. */
export function withoutBackground(v, mean, dirs = []) {
    const out = new Float32Array(v.length);
    if (!v.some((x) => x !== 0)) return out;
    for (let j = 0; j < v.length; j++) out[j] = v[j] - (mean ? mean[j] : 0);
    normalize(out);
    for (const u of dirs) {
        const p = dot(out, u);
        for (let j = 0; j < out.length; j++) out[j] -= p * u[j];
    }
    return normalize(out);
}

/**
 * Набор отрывков материалов.
 * @param {string[]} keys ключи материалов
 * @param {number[]} own номер материала у каждого отрывка; первый отрывок материала — его название
 * @param {Float32Array[]} vecs
 * @param {{mean:Float32Array, dirs:Float32Array[]}} bg
 */
export function passageSet(keys, own, vecs, bg) {
    const D = vecs[0]?.length || 0;
    const data = new Float32Array(vecs.length * D);
    vecs.forEach((v, i) => data.set(withoutBackground(v, bg.mean, bg.dirs), i * D));
    return {
        keys,
        pos: new Map(keys.map((key, i) => [key, i])),
        own: Int32Array.from(own),
        data,
        dim: D,
        cache: new WeakMap(),
    };
}

/**
 * Близость вопроса (вектор без фона) к каждому материалу.
 * @returns {Float32Array}
 */
export function passageScores(set, q) {
    let out = set.cache.get(q);
    if (out) return out;
    const { own, data, dim: D, keys } = set;
    out = new Float32Array(keys.length).fill(-1);
    const title = new Float32Array(keys.length);
    let prev = -1;
    for (let i = 0; i < own.length; i++) {
        const k = own[i];
        const s = dot(data, q, i * D, 0, D);
        if (k !== prev) title[k] = s;
        if (s > out[k]) out[k] = s;
        prev = k;
    }
    for (let k = 0; k < out.length; k++)
        out[k] = (out[k] + TITLE_SHARE * title[k]) / (1 + TITLE_SHARE);
    set.cache.set(q, out);
    return out;
}

/** Близость → 0…1 (и чуть выше) по шкале PASSAGE_SCALE. */
export const passageScale = (s) =>
    Math.max(
        0,
        Math.min(1.2, (s - PASSAGE_SCALE.floor) / (PASSAGE_SCALE.full - PASSAGE_SCALE.floor)),
    );
