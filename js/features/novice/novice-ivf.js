'use strict';

/**
 * Приближённый поиск ближайших векторов (IVF — «инвертированный файл»): векторы делятся на
 * группы сферическим k-средних, запрос сравнивается с центрами групп и просматривает только
 * ближайшие группы.
 *
 * Включается только на больших базах (IVF_MIN векторов и больше). Замер на реальной базе
 * (3 208 материалов, 10 334 ответа из переписок, векторы размерности 100): полный проход
 * занимает доли миллисекунды, а точные границы по группам в такой размерности не отсекают
 * почти ничего — приближение там дало бы только потерю 1–5 % ближайших соседей. Поэтому на
 * обычных базах поиск остаётся точным, а IVF вступает, когда полный проход становится заметным.
 *
 * Замер на 27 116 реальных векторах реплик из переписок (150 реальных обращений как запросы):
 * полный проход — 3,6 мс на запрос, IVF (165 групп, просмотр четверти) — 1,6–1,8 мс; из 40
 * ближайших найдено 99,4 %, из 10 ближайших — 99,8 %. Сборка — 1,4 с (по частям, в фоне).
 */

/** С какого числа векторов включается IVF (ниже — точный полный проход). */
export const IVF_MIN = 20000;

/**
 * Построить IVF по плоскому массиву векторов (n × K подряд, векторы нормированы).
 * @param {Float32Array} X
 * @param {number} n
 * @param {number} K
 * @param {{ lists?: number, iters?: number, sample?: number, init?: Float32Array|null,
 *   tick?: () => Promise<void>|void }} [opts]
 *   init — центры прошлой сборки (дообучение: те же группы, меньше итераций).
 */
export async function buildIvf(X, n, K, opts = {}) {
    const tick = opts.tick || (() => {});
    const nl = Math.max(1, Math.min(n, opts.lists || Math.round(Math.sqrt(n))));
    const C = new Float32Array(nl * K);
    const warm = opts.init && opts.init.length === C.length;
    if (warm) C.set(opts.init);
    else {
        // Начальные центры — векторы, равномерно взятые по базе (результат воспроизводим).
        for (let c = 0; c < nl; c++) {
            const i = Math.floor((c * n) / nl);
            C.set(X.subarray(i * K, (i + 1) * K), c * K);
        }
    }
    // Центры уточняются по выборке (не по всей базе): 32 вектора на группу и 4 итерации дают ту
    // же полноту, что 64 и 6, за половину времени (замер на 27 116 векторах переписок).
    const m = Math.min(n, opts.sample || nl * 32);
    const sample = new Int32Array(m);
    for (let s = 0; s < m; s++) sample[s] = Math.floor((s * n) / m);
    const iters = opts.iters ?? (warm ? 2 : 4);
    const asg = new Int32Array(m);
    const sum = new Float64Array(nl * K);
    const cnt = new Int32Array(nl);
    for (let it = 0; it < iters; it++) {
        for (let s = 0; s < m; s++) {
            asg[s] = nearest(C, nl, K, X, sample[s] * K);
            if ((s & 255) === 255) await tick();
        }
        sum.fill(0);
        cnt.fill(0);
        for (let s = 0; s < m; s++) {
            const c = asg[s];
            const o = sample[s] * K;
            cnt[c]++;
            for (let j = 0; j < K; j++) sum[c * K + j] += X[o + j];
        }
        for (let c = 0; c < nl; c++) {
            if (!cnt[c]) continue; // пустая группа сохраняет прежний центр
            let norm = 0;
            for (let j = 0; j < K; j++) norm += sum[c * K + j] ** 2;
            norm = Math.sqrt(norm) || 1;
            for (let j = 0; j < K; j++) C[c * K + j] = sum[c * K + j] / norm;
        }
        await tick();
    }
    // Все векторы — по группам: списки номеров подряд, по возрастанию номера.
    const of = new Int32Array(n);
    const size = new Int32Array(nl);
    for (let i = 0; i < n; i++) {
        of[i] = nearest(C, nl, K, X, i * K);
        size[of[i]]++;
        if ((i & 255) === 255) await tick();
    }
    const off = new Int32Array(nl + 1);
    for (let c = 0; c < nl; c++) off[c + 1] = off[c] + size[c];
    const fill = off.slice(0, nl);
    const ids = new Int32Array(n);
    for (let i = 0; i < n; i++) ids[fill[of[i]]++] = i;
    return { n, K, nl, C, off, ids };
}

function nearest(C, nl, K, X, o) {
    let best = -Infinity;
    let at = 0;
    for (let c = 0; c < nl; c++) {
        let d = 0;
        const oc = c * K;
        for (let j = 0; j < K; j++) d += X[o + j] * C[oc + j];
        if (d > best) {
            best = d;
            at = c;
        }
    }
    return at;
}

/** Сколько групп просматривать по умолчанию: четверть (на реальных векторах ≈ 98 % соседей). */
export const ivfProbe = (ivf) => Math.max(1, Math.ceil(ivf.nl / 4));

/**
 * Номера векторов из nprobe групп, ближайших к запросу (по возрастанию номера).
 * @returns {Int32Array}
 */
export function ivfCandidates(ivf, q, nprobe = ivfProbe(ivf)) {
    const { nl, K, C, off, ids } = ivf;
    const p = Math.min(nl, nprobe);
    const score = new Float32Array(nl);
    for (let c = 0; c < nl; c++) {
        let d = 0;
        const oc = c * K;
        for (let j = 0; j < K; j++) d += q[j] * C[oc + j];
        score[c] = d;
    }
    const lists = topIndices(score, p, nl);
    let total = 0;
    for (const c of lists) total += off[c + 1] - off[c];
    const out = new Int32Array(total);
    let at = 0;
    for (const c of lists) {
        out.set(ids.subarray(off[c], off[c + 1]), at);
        at += off[c + 1] - off[c];
    }
    return out.sort();
}

/**
 * k лучших номеров по убыванию оценки, при равенстве — меньший номер первым (как у полной
 * стабильной сортировки), без сортировки всех n.
 * @param {ArrayLike<number>} score оценки по номеру
 * @param {number} k
 * @param {number} [n] сколько номеров рассматривать (0…n−1), если ids не задан
 * @param {ArrayLike<number>|null} [ids] только эти номера (по возрастанию)
 * @returns {number[]}
 */
export function topIndices(score, k, n = score.length, ids = null) {
    const best = [];
    if (k <= 0) return best;
    const m = ids ? ids.length : n;
    for (let t = 0; t < m; t++) {
        const i = ids ? ids[t] : t;
        const s = score[i];
        if (best.length === k) {
            const w = best[k - 1];
            // Номера идут по возрастанию: равный худшему не вытесняет его.
            if (!(s > score[w])) continue;
            best.pop();
        }
        // Вставка на место (k мало: десятки).
        let p = best.length;
        while (p > 0 && score[best[p - 1]] < s) p--;
        best.splice(p, 0, i);
    }
    return best;
}
