import { describe, expect, it } from 'vitest';
import { adviceDelay, stabilize } from './novice-stability.js';

const list = (pairs) => pairs.map(([key, score]) => ({ key, score }));
const keys = (l) => l.map((x) => x.key);

describe('стабильная выдача при наборе заметок', () => {
    it('почти равные карточки остаются на прежних местах', () => {
        const prev = list([
            ['a', 1],
            ['b', 0.9],
            ['c', 0.5],
        ]);
        const next = list([
            ['b', 0.92],
            ['a', 0.9],
            ['c', 0.5],
        ]);
        expect(keys(stabilize(next, prev))).toEqual(['a', 'b', 'c']);
    });

    it('заметно лучший материал поднимается сразу', () => {
        const prev = list([
            ['a', 1],
            ['b', 0.9],
        ]);
        const next = list([
            ['b', 1.5],
            ['a', 0.9],
        ]);
        expect(keys(stabilize(next, prev))).toEqual(['b', 'a']);
    });

    it('новые материалы и пустая прошлая выдача не мешают', () => {
        const next = list([
            ['n', 1],
            ['a', 0.95],
        ]);
        expect(keys(stabilize(next, null))).toEqual(['n', 'a']);
        expect(keys(stabilize(next, list([['a', 1]])))).toEqual(['n', 'a']);
    });

    it('пауза короче после законченной фразы и длиннее при медленном пересчёте', () => {
        expect(adviceDelay('Не уходит отчёт.')).toBeLessThan(adviceDelay('Не уходит отч'));
        expect(adviceDelay('Не уходит ')).toBeLessThan(adviceDelay('Не уходит'));
        expect(adviceDelay('Не уходит', 200)).toBeGreaterThan(adviceDelay('Не уходит', 40));
        expect(adviceDelay('Не уходит', 5000)).toBeLessThanOrEqual(900);
    });
});
