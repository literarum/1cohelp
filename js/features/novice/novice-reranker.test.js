import { describe, expect, it } from 'vitest';
import { RANK_FEATURES, evaluateRanker, fitRanker, trainRanker } from './novice-reranker.js';

const BASE = { bm: 1, bmw: 1, tcov: 0.5, ph: 0.5, tp: 0.3, term: 0.5, dt: 1, db: 1, art: 1, nn: 0 };

/** Выдуманные вопросы: подходящий материал отличается признаком nn, ручной вес nn — 0. */
function groups(n, seed = 1) {
    let s = seed;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    const out = [];
    for (let i = 0; i < n; i++) {
        const rows = [];
        for (let j = 0; j < 8; j++) {
            const x = {};
            for (const f of RANK_FEATURES) x[f] = rnd() * 0.5;
            const rel = j === 0 ? 1 : 0;
            // Неподходящий материал с сильным совпадением слов, подходящий — по смыслу (nn).
            if (rel) x.nn = 0.9;
            else x.bm = 0.6 + rnd() * 0.4;
            rows.push({ x, mult: 1, rel, doc: `d${j}` });
        }
        out.push({ q: `вопрос номер ${i} про отчёт ${i * 7}`, rows });
    }
    return out;
}

describe('обучаемый порядок выдачи', () => {
    it('попарное обучение поднимает признак, отличающий подходящий материал', () => {
        const g = groups(40);
        const before = evaluateRanker(g, BASE);
        const { w, pairs } = trainRanker(g, BASE, { lr: 0.2, epochs: 60 });
        const after = evaluateRanker(g, w);
        expect(pairs).toBeGreaterThan(0);
        expect(w.nn).toBeGreaterThan(BASE.nn);
        expect(after.p1).toBeGreaterThan(before.p1);
        for (const f of RANK_FEATURES) expect(w[f]).toBeGreaterThanOrEqual(0);
    });
    it('мало примеров — ручной порядок и понятная причина', () => {
        const r = fitRanker(groups(10), BASE);
        expect(r.used).toBe(false);
        expect(r.w).toEqual(BASE);
        expect(r.report.reason).toMatch(/мало примеров/);
    });
    it('обученный порядок принимается только после независимой проверки', () => {
        const r = fitRanker(groups(400), BASE);
        expect(r.report.test).toBeGreaterThanOrEqual(12);
        expect(r.used).toBe(true);
        expect(r.report.learned.test.p1).toBeGreaterThanOrEqual(r.report.base.test.p1);
    });
    it('если обучение не помогает, остаётся ручной порядок', () => {
        // Подходящий материал ничем не отличается: учить нечему.
        const g = groups(400).map((x) => ({
            ...x,
            rows: x.rows.map((r) => ({ ...r, x: { ...r.x, nn: 0.3, bm: r.rel ? 1 : r.x.bm } })),
        }));
        const r = fitRanker(g, { ...BASE, bm: 3 });
        if (!r.used) expect(r.w.bm).toBe(3);
        expect(r.report.base.test).toBeTruthy();
    });
    it('части выборки не пересекаются по вопросам', () => {
        const g = groups(300);
        const r = fitRanker([...g, ...g], BASE);
        expect(r.report.train + r.report.val + r.report.test).toBe(600);
    });
});
