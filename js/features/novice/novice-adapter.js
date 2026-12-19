'use strict';

/**
 * Дообучаемый слой поверх нейросетевой модели смысла предложений.
 *
 * Веса самой модели не меняются: учить её с нуля нужно на миллиардах слов, а дообучать целиком —
 * гигабайты памяти и часы в браузере. Вместо этого поверх готовых векторов учится небольшой слой
 *   f(v) = норм(v + A·(B·v)),   A: d×r, B: r×d, r ≪ d
 * на парах из базы самого пользователя: вопрос из переписки → ответ коллеги, симптом ошибки →
 * статья, где он описан. Слой сближает разговорные формулировки («не видит флешку с эцп») с
 * языком базы («ключевой носитель не обнаружен»).
 *
 * Обучение — контрастное (InfoNCE, van den Oord et al., 2018; как в Sentence-BERT и E5): в пачке
 * пар у каждого вопроса свой ответ ближе всех чужих. A начинается с нуля — до обучения слой
 * ничего не меняет; штраф за размер A·B не даёт уйти далеко от исходной модели.
 *
 * Самопроверка: пятая часть пар откладывается; слой включается, только если на отложенных парах
 * свой ответ находится среди первых чаще, чем без него, и это не случайность (знаковый критерий).
 * Иначе — модель как есть.
 */

/** Случайные числа с зерном — обучение воспроизводимо. */
function rng(seed) {
    let s = seed >>> 0 || 1;
    return () => {
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        return (s >>> 0) / 4294967296;
    };
}

function normalize(v) {
    let n = 0;
    for (let i = 0; i < v.length; i++) n += v[i] * v[i];
    n = Math.sqrt(n) || 1;
    for (let i = 0; i < v.length; i++) v[i] /= n;
    return v;
}

/**
 * Применить слой к вектору.
 * @param {{d:number, r:number, A:Float32Array, B:Float32Array}} ad
 * @param {Float32Array} v
 * @returns {Float32Array} новый нормированный вектор
 */
export function adapt(ad, v) {
    if (!ad || !v) return v;
    const { d, r, A, B } = ad;
    const h = new Float32Array(r);
    for (let j = 0; j < r; j++) {
        let s = 0;
        const row = j * d;
        for (let i = 0; i < d; i++) s += B[row + i] * v[i];
        h[j] = s;
    }
    const y = Float32Array.from(v);
    for (let i = 0; i < d; i++) {
        let s = 0;
        const row = i * r;
        for (let j = 0; j < r; j++) s += A[row + j] * h[j];
        y[i] += s;
    }
    return normalize(y);
}

/** Векторы через слой (новый массив). */
export const adaptAll = (ad, vecs) => vecs.map((v) => adapt(ad, v));

/** То же по частям, отдавая управление интерфейсу (тысячи векторов — сотни миллисекунд). */
export async function adaptAllAsync(ad, vecs, { chunk = 256, isStale } = {}) {
    const out = new Array(vecs.length);
    for (let i = 0; i < vecs.length; i += chunk) {
        const end = Math.min(vecs.length, i + chunk);
        for (let j = i; j < end; j++) out[j] = adapt(ad, vecs[j]);
        if (end < vecs.length) {
            await new Promise((res) => setTimeout(res, 0));
            if (isStale?.()) return null;
        }
    }
    return out;
}

const dot = (a, b) => {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
};

/**
 * Доля пар, у которых свой ответ среди первых k по близости ко всем ответам набора.
 * @param {Array<[Float32Array, Float32Array]>} pairs
 * @param {(v:Float32Array)=>Float32Array} [f]
 */
export function pairRecall(pairs, f = (v) => v, k = 5) {
    const hits = pairHits(pairs, f, k);
    return hits.length ? hits.filter(Boolean).length / hits.length : 0;
}

/** Для каждой пары: свой ответ среди первых k (true/false). */
function pairHits(pairs, f = (v) => v, k = 5) {
    const qs = pairs.map((p) => f(p[0]));
    const as = pairs.map((p) => f(p[1]));
    return qs.map((q, i) => {
        const own = dot(q, as[i]);
        let above = 0;
        for (let j = 0; j < as.length && above < k; j++)
            if (j !== i && dot(q, as[j]) > own) above++;
        return above < k;
    });
}

/**
 * Проверить готовый слой (например, из профиля обучения другого приложения) на своих парах:
 * включать, только если свой ответ среди первых k находится чаще, чем без слоя, и это не
 * случайность. Пар меньше minPairs — не проверить, слой не включается.
 * @returns {{on:boolean, before:number, after:number, pairs:number}}
 */
export function checkAdapter(ad, pairs, { k = 5, minPairs = 10, minGain = 0.02 } = {}) {
    const n = pairs.length;
    if (!ad || n < minPairs || pairs[0][0].length !== ad.d)
        return { on: false, before: 0, after: 0, pairs: n };
    const hb = pairHits(pairs, (v) => v, k);
    const ha = pairHits(pairs, (v) => adapt(ad, v), k);
    const rate = (h) => h.filter(Boolean).length / n;
    return {
        on: significantGain(hb, ha, { minGain }),
        before: rate(hb),
        after: rate(ha),
        pairs: n,
    };
}

/**
 * Стало ли лучше не случайно: знаковый критерий по отложенным парам. w — пары, где статья
 * нашлась только со слоем, l — только без него; нужно w − l ≥ z·√(w + l) (z = 2 — примерно
 * 95 %) и не меньше minGain от числа пар. Иначе на 40 парах шум в ±5 пунктов включал бы слой
 * и на данных без всякой закономерности.
 */
export function significantGain(before, after, { z = 2, minGain = 0.02 } = {}) {
    let w = 0;
    let l = 0;
    for (let i = 0; i < before.length; i++) {
        if (after[i] && !before[i]) w++;
        else if (before[i] && !after[i]) l++;
    }
    return w - l >= Math.max(1, z * Math.sqrt(w + l), minGain * before.length);
}

/**
 * Обучить слой на парах векторов.
 * @param {Array<[Float32Array, Float32Array]>} pairs [вопрос, ответ], векторы нормированы
 * @param {{ rank?:number, epochs?:number, batch?:number, lr?:number, tau?:number,
 *   decay?:number, holdout?:number, seed?:number, minGain?:number, k?:number,
 *   yieldEvery?:number, strength?:number, isStale?:()=>boolean }} [o]
 * @returns {Promise<{ adapter: null|{d:number,r:number,A:Float32Array,B:Float32Array},
 *   before:number, after:number, train:number, test:number }>}
 *   adapter — null, если на отложенных парах лучше не стало (significantGain)
 */
export async function trainAdapter(pairs, o = {}) {
    const n = pairs.length;
    const empty = { adapter: null, before: 0, after: 0, train: 0, test: 0 };
    if (n < 40) return empty;
    const d = pairs[0][0].length;
    const r = Math.min(o.rank ?? 32, d);
    const epochs = o.epochs ?? 12;
    const bs = Math.min(o.batch ?? 48, n);
    const lr = o.lr ?? 2e-3;
    const tau = o.tau ?? 0.05;
    const decay = o.decay ?? 1e-3;
    const rand = rng(o.seed ?? 7);
    // Пары перемешиваются и делятся на обучение и проверку.
    const order = [...pairs.keys()];
    for (let i = n - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }
    const nTest = Math.max(20, Math.round(n * (o.holdout ?? 0.2)));
    const test = order.slice(0, nTest).map((i) => pairs[i]);
    const train = order.slice(nTest).map((i) => pairs[i]);
    const k = o.k ?? 5;
    const hitsBefore = pairHits(test, undefined, k);
    const before = hitsBefore.filter(Boolean).length / test.length;

    const A = new Float32Array(d * r);
    const B = new Float32Array(r * d);
    const sB = 1 / Math.sqrt(d);
    for (let i = 0; i < B.length; i++) B[i] = (rand() * 2 - 1) * sB;
    // Adam (Kingma & Ba, 2015).
    const mA = new Float32Array(A.length);
    const vA = new Float32Array(A.length);
    const mB = new Float32Array(B.length);
    const vB = new Float32Array(B.length);
    let step = 0;
    const gA = new Float32Array(A.length);
    const gB = new Float32Array(B.length);

    // Прямой проход для пачки: h = B·v, y = v + A·h, ŷ = y/|y|.
    const forward = (v) => {
        const h = new Float32Array(r);
        for (let j = 0; j < r; j++) {
            let s = 0;
            const row = j * d;
            for (let i = 0; i < d; i++) s += B[row + i] * v[i];
            h[j] = s;
        }
        const y = Float32Array.from(v);
        for (let i = 0; i < d; i++) {
            let s = 0;
            const row = i * r;
            for (let j = 0; j < r; j++) s += A[row + j] * h[j];
            y[i] += s;
        }
        let len = 0;
        for (let i = 0; i < d; i++) len += y[i] * y[i];
        len = Math.sqrt(len) || 1;
        for (let i = 0; i < d; i++) y[i] /= len;
        return { v, h, y, len };
    };
    // Градиент по ŷ → по A и B.
    const backward = (f, gy) => {
        let p = 0;
        for (let i = 0; i < d; i++) p += f.y[i] * gy[i];
        const g = new Float32Array(d);
        for (let i = 0; i < d; i++) g[i] = (gy[i] - f.y[i] * p) / f.len;
        const gh = new Float32Array(r);
        for (let i = 0; i < d; i++) {
            const gi = g[i];
            if (!gi) continue;
            const row = i * r;
            for (let j = 0; j < r; j++) {
                gA[row + j] += gi * f.h[j];
                gh[j] += A[row + j] * gi;
            }
        }
        for (let j = 0; j < r; j++) {
            const ghj = gh[j];
            if (!ghj) continue;
            const row = j * d;
            for (let i = 0; i < d; i++) gB[row + i] += ghj * f.v[i];
        }
    };
    const adam = (w, gw, m, v, rate) => {
        const b1 = 0.9;
        const b2 = 0.999;
        const c1 = 1 - b1 ** step;
        const c2 = 1 - b2 ** step;
        for (let i = 0; i < w.length; i++) {
            const g = gw[i] + decay * w[i];
            m[i] = b1 * m[i] + (1 - b1) * g;
            v[i] = b2 * v[i] + (1 - b2) * g * g;
            w[i] -= (rate * (m[i] / c1)) / (Math.sqrt(v[i] / c2) + 1e-8);
        }
    };

    const yieldEvery = o.yieldEvery ?? 2;
    let batches = 0;
    for (let e = 0; e < epochs; e++) {
        for (let i = train.length - 1; i > 0; i--) {
            const j = Math.floor(rand() * (i + 1));
            [train[i], train[j]] = [train[j], train[i]];
        }
        for (let s = 0; s + 2 <= train.length; s += bs) {
            const part = train.slice(s, s + bs);
            const m = part.length;
            if (m < 2) break;
            const fq = part.map((p) => forward(p[0]));
            const fa = part.map((p) => forward(p[1]));
            // Логиты и симметричная InfoNCE: вопрос → ответы и ответ → вопросы.
            const L = new Float32Array(m * m);
            for (let i = 0; i < m; i++)
                for (let j = 0; j < m; j++) L[i * m + j] = dot(fq[i].y, fa[j].y) / tau;
            const G = new Float32Array(m * m);
            for (let i = 0; i < m; i++) {
                let mx = -Infinity;
                for (let j = 0; j < m; j++) mx = Math.max(mx, L[i * m + j]);
                let z = 0;
                for (let j = 0; j < m; j++) z += Math.exp(L[i * m + j] - mx);
                for (let j = 0; j < m; j++)
                    G[i * m + j] += (Math.exp(L[i * m + j] - mx) / z - (i === j ? 1 : 0)) / (2 * m);
            }
            for (let j = 0; j < m; j++) {
                let mx = -Infinity;
                for (let i = 0; i < m; i++) mx = Math.max(mx, L[i * m + j]);
                let z = 0;
                for (let i = 0; i < m; i++) z += Math.exp(L[i * m + j] - mx);
                for (let i = 0; i < m; i++)
                    G[i * m + j] += (Math.exp(L[i * m + j] - mx) / z - (i === j ? 1 : 0)) / (2 * m);
            }
            gA.fill(0);
            gB.fill(0);
            for (let i = 0; i < m; i++) {
                const gq = new Float32Array(d);
                for (let j = 0; j < m; j++) {
                    const w = G[i * m + j] / tau;
                    if (!w) continue;
                    const a = fa[j].y;
                    for (let x = 0; x < d; x++) gq[x] += w * a[x];
                }
                backward(fq[i], gq);
            }
            for (let j = 0; j < m; j++) {
                const ga = new Float32Array(d);
                for (let i = 0; i < m; i++) {
                    const w = G[i * m + j] / tau;
                    if (!w) continue;
                    const q = fq[i].y;
                    for (let x = 0; x < d; x++) ga[x] += w * q[x];
                }
                backward(fa[j], ga);
            }
            step++;
            adam(A, gA, mA, vA, lr);
            adam(B, gB, mB, vB, lr);
            if (++batches % yieldEvery === 0) {
                // Отдать управление интерфейсу; знания пересобраны — обучение не нужно.
                await new Promise((res) => setTimeout(res, 0));
                if (o.isStale?.()) return empty;
            }
        }
    }
    // Сила слоя: доля выученной поправки (1 — вся). Меньше — ближе к исходной модели.
    const strength = o.strength ?? 1;
    if (strength !== 1) for (let i = 0; i < A.length; i++) A[i] *= strength;
    const adapter = { d, r, A, B };
    const hitsAfter = pairHits(test, (v) => adapt(adapter, v), k);
    const after = hitsAfter.filter(Boolean).length / test.length;
    // Включается, только если на отложенных парах стало лучше не случайно.
    const ok =
        o.minGain != null && o.minGain < 0
            ? true
            : significantGain(hitsBefore, hitsAfter, { minGain: o.minGain ?? 0.02 });
    return { adapter: ok ? adapter : null, before, after, train: train.length, test: test.length };
}
