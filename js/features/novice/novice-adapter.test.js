// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { adapt, adaptAll, adaptAllAsync, pairRecall, trainAdapter } from './novice-adapter.js';

/** Детерминированные случайные числа для синтетических векторов. */
function rand(seed) {
    let s = seed;
    return () => {
        s = (s * 1103515245 + 12345) % 2147483648;
        return (s / 2147483648) * 2 - 1;
    };
}
const norm = (v) => {
    const n = Math.hypot(...v) || 1;
    return Float32Array.from(v, (x) => x / n);
};

/** Пары «вопрос → ответ», где ответ — вопрос, искажённый одним и тем же линейным сдвигом. */
function warpedPairs(n, d = 16, seed = 3) {
    const r = rand(seed);
    const M = Array.from({ length: d * d }, () => r() * 0.6);
    const out = [];
    for (let i = 0; i < n; i++) {
        const q = Array.from({ length: d }, r);
        const a = q.map((x, row) => {
            let t = x;
            for (let c = 0; c < d; c++) t += M[row * d + c] * q[c];
            return t + r() * 0.3;
        });
        out.push([norm(q), norm(a)]);
    }
    return out;
}

describe('дообучаемый слой поверх нейросети', () => {
    it('слой с нулевой поправкой не меняет направление вектора', () => {
        const d = 4;
        const ad = {
            d,
            r: 2,
            A: new Float32Array(d * 2),
            B: Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8]),
        };
        const v = norm([1, 2, 0, -1]);
        expect(Array.from(adapt(ad, v))).toEqual(Array.from(v));
    });

    it('выучивает общую закономерность и включается по отложенным парам', async () => {
        const res = await trainAdapter(warpedPairs(700), {
            rank: 16,
            epochs: 30,
            lr: 0.01,
            yieldEvery: 1000,
        });
        expect(res.adapter).not.toBeNull();
        expect(res.after).toBeGreaterThan(res.before + 0.05);
        expect(res.test).toBe(140);
    });

    it('150 пар: польза видна перекрёстной проверкой, случайные пары слой не включают', async () => {
        const res = await trainAdapter(warpedPairs(150), { yieldEvery: 1000 });
        expect(res.test).toBe(150);
        expect(res.adapter).not.toBeNull();
        expect(res.after).toBeGreaterThan(res.before);
        const p = warpedPairs(150);
        const mixed = p.map((x, i) => [x[0], p[(i + 61) % p.length][1]]);
        expect((await trainAdapter(mixed, { yieldEvery: 1000 })).adapter).toBeNull();
    });

    it('нет закономерности — слой не включается', async () => {
        const r = rand(11);
        const pairs = Array.from({ length: 200 }, () => [
            norm(Array.from({ length: 12 }, r)),
            norm(Array.from({ length: 12 }, r)),
        ]);
        const res = await trainAdapter(pairs, { yieldEvery: 1000 });
        expect(res.adapter).toBeNull();
    });

    it('мало пар — не учится; знания пересобраны — обучение прерывается', async () => {
        expect((await trainAdapter(warpedPairs(20))).adapter).toBeNull();
        const res = await trainAdapter(warpedPairs(300), { yieldEvery: 1, isStale: () => true });
        expect(res.adapter).toBeNull();
        expect(res.train).toBe(0);
    });

    it('сила слоя уменьшает поправку', async () => {
        const pairs = warpedPairs(300);
        const full = await trainAdapter(pairs, { minGain: -1, yieldEvery: 1000 });
        const half = await trainAdapter(pairs, { minGain: -1, strength: 0.5, yieldEvery: 1000 });
        const v = pairs[0][0];
        const dist = (ad) => 1 - adapt(ad, v).reduce((s, x, i) => s + x * v[i], 0);
        expect(dist(half.adapter)).toBeLessThan(dist(full.adapter));
    });

    it('pairRecall: свой ответ среди первых', () => {
        const pairs = warpedPairs(50);
        const same = pairs.map(([q]) => [q, q]);
        expect(pairRecall(same, undefined, 1)).toBe(1);
        expect(pairRecall(pairs, undefined, 5)).toBeGreaterThan(0);
    });

    it('по частям — то же, что сразу; знания пересобраны — null', async () => {
        const pairs = warpedPairs(300);
        const { adapter } = await trainAdapter(pairs, { minGain: -1, yieldEvery: 1000 });
        const vecs = pairs.map((p) => p[1]);
        const a = await adaptAllAsync(adapter, vecs, { chunk: 7 });
        expect(a.map((v) => Array.from(v))).toEqual(
            adaptAll(adapter, vecs).map((v) => Array.from(v)),
        );
        expect(await adaptAllAsync(adapter, vecs, { chunk: 7, isStale: () => true })).toBeNull();
    });
});
