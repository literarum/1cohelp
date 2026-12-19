'use strict';

/** Приближённый поиск векторов (novice-ivf.js). Данные — случайные вымышленные векторы. */

import { describe, it, expect } from 'vitest';
import { buildIvf, ivfCandidates, ivfProbe, topIndices } from './novice-ivf.js';

function rng(seed) {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 2 ** 32;
    };
}

/** n нормированных векторов размерности K вокруг g случайных центров. */
function clustered(n, K, g, seed = 1) {
    const r = rng(seed);
    const centers = Array.from({ length: g }, () => Array.from({ length: K }, () => r() - 0.5));
    const X = new Float32Array(n * K);
    for (let i = 0; i < n; i++) {
        const c = centers[i % g];
        let norm = 0;
        for (let j = 0; j < K; j++) {
            const v = c[j] + (r() - 0.5) * 0.3;
            X[i * K + j] = v;
            norm += v * v;
        }
        norm = Math.sqrt(norm);
        for (let j = 0; j < K; j++) X[i * K + j] /= norm;
    }
    return X;
}

const dots = (X, n, K, q) => {
    const s = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        let d = 0;
        for (let j = 0; j < K; j++) d += q[j] * X[i * K + j];
        s[i] = d;
    }
    return s;
};

describe('topIndices — лучшие k без полной сортировки', () => {
    it('совпадает с полной стабильной сортировкой, в том числе при равных оценках', () => {
        const r = rng(7);
        for (let t = 0; t < 50; t++) {
            const n = 1 + Math.floor(r() * 300);
            const s = Float32Array.from({ length: n }, () => Math.round(r() * 20) / 20);
            const k = 1 + Math.floor(r() * 50);
            const full = [...s.keys()].sort((x, y) => s[y] - s[x]).slice(0, k);
            expect(topIndices(s, k)).toEqual(full);
        }
    });
    it('только среди заданных номеров', () => {
        const s = Float32Array.from([0.9, 0.1, 0.8, 0.7, 0.95]);
        expect(topIndices(s, 2, s.length, [1, 2, 3])).toEqual([2, 3]);
        expect(topIndices(s, 0)).toEqual([]);
    });
});

describe('IVF: группы векторов', () => {
    const K = 16;
    const n = 2000;
    const X = clustered(n, K, 20);

    it('каждый вектор ровно в одной группе; сборка воспроизводима', async () => {
        const a = await buildIvf(X, n, K);
        const b = await buildIvf(X, n, K);
        expect(a.nl).toBe(Math.round(Math.sqrt(n)));
        expect([...a.ids].sort((x, y) => x - y)).toEqual([...Array(n).keys()]);
        expect(a.off[a.nl]).toBe(n);
        expect([...a.ids]).toEqual([...b.ids]);
    });
    it('просмотр всех групп — все векторы; по умолчанию — четверть групп', async () => {
        const ivf = await buildIvf(X, n, K);
        const q = X.subarray(0, K);
        expect(ivfCandidates(ivf, q, ivf.nl)).toHaveLength(n);
        expect(ivfProbe(ivf)).toBe(Math.ceil(ivf.nl / 4));
        const c = ivfCandidates(ivf, q);
        expect(c.length).toBeLessThan(n);
        expect([...c]).toEqual([...c].sort((x, y) => x - y));
    });
    it('находит почти всех ближайших соседей', async () => {
        const ivf = await buildIvf(X, n, K);
        const r = rng(3);
        let found = 0;
        for (let t = 0; t < 20; t++) {
            const q = X.subarray(Math.floor(r() * n) * K).slice(0, K);
            const s = dots(X, n, K, q);
            const exact = topIndices(s, 10);
            const got = new Set(topIndices(s, 10, n, ivfCandidates(ivf, q)));
            found += exact.filter((i) => got.has(i)).length;
        }
        expect(found / 200).toBeGreaterThanOrEqual(0.95);
    });
    it('дообучение от прошлых центров: почти все векторы остаются в своих группах', async () => {
        const a = await buildIvf(X, n, K);
        const b = await buildIvf(X, n, K, { init: a.C });
        expect(b.nl).toBe(a.nl);
        const groupOf = (ivf) => {
            const g = new Int32Array(n);
            for (let c = 0; c < ivf.nl; c++)
                for (let t = ivf.off[c]; t < ivf.off[c + 1]; t++) g[ivf.ids[t]] = c;
            return g;
        };
        const ga = groupOf(a);
        const gb = groupOf(b);
        let same = 0;
        for (let i = 0; i < n; i++) if (ga[i] === gb[i]) same++;
        expect(same / n).toBeGreaterThan(0.8);
    });
    it('сборка отдаёт управление (tick) и не падает на пустых векторах', async () => {
        let ticks = 0;
        const Z = new Float32Array(600 * K);
        Z.set(X.subarray(0, 300 * K));
        const ivf = await buildIvf(Z, 600, K, { tick: () => void ticks++ });
        expect(ticks).toBeGreaterThan(0);
        expect(ivf.off[ivf.nl]).toBe(600);
    });
});
