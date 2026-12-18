import { describe, expect, it } from 'vitest';
import { buildKnowledge, advise } from './novice-knowledge.js';
import { BENCH_MATERIALS, BENCH_QUERIES, benchDeps, runBench } from './novice-bench.js';

describe('эталонный набор: трудные соседи', () => {
    it('каждое обращение — с нужным материалом и трудным соседом из набора', () => {
        const ids = new Set(BENCH_MATERIALS.map((m) => m.id));
        for (const q of BENCH_QUERIES) {
            expect(ids.has(q.want)).toBe(true);
            expect(ids.has(q.against)).toBe(true);
            expect(q.want).not.toBe(q.against);
        }
        // Все измерения из аудита представлены.
        const dims = new Set(BENCH_QUERIES.map((q) => q.dim));
        for (const d of [
            'ведомство',
            'направление',
            'срок действия',
            'код ошибки',
            'отрицание',
            'решённая часть',
        ])
            expect(dims.has(d)).toBe(true);
    });

    it('регрессия: все обращения набора решаются, трудный сосед не выходит первым', async () => {
        const k = await buildKnowledge(benchDeps());
        const r = runBench(k, advise);
        // Если доработка ухудшила различение, здесь видно, какие обращения перестали решаться.
        expect(r.fails).toEqual([]);
        expect(r.p1).toBe(1);
        expect(r.confused).toBe(0);
    });
});
