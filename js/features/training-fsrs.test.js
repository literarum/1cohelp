import { describe, it, expect } from 'vitest';
import {
    FSRS6_DEFAULT_W,
    factorOf,
    forgettingCurve,
    nextIntervalDays,
    initialStability,
    initialDifficulty,
    nextDifficulty,
    fsrsStep,
    memoryOf,
    fuzzInterval,
    fuzzRange,
    retentionFromScale,
    scaleFromRetention,
    retrievabilityOf,
} from './training-fsrs.js';

describe('FSRS-6: формулы', () => {
    it('21 параметр по умолчанию; при t = S извлекаемость ровно 90 %', () => {
        expect(FSRS6_DEFAULT_W).toHaveLength(21);
        expect(forgettingCurve(7, 7)).toBeCloseTo(0.9, 10);
        expect(forgettingCurve(0, 7)).toBe(1);
        expect(forgettingCurve(30, 7)).toBeLessThan(forgettingCurve(10, 7));
        expect(factorOf()).toBeCloseTo(0.98035, 4);
    });
    it('при удерживаемости 90 % интервал равен стабильности; выше удерживаемость — короче интервал', () => {
        expect(nextIntervalDays(10, 0.9)).toBe(10);
        expect(nextIntervalDays(10, 0.95)).toBeLessThan(10);
        expect(nextIntervalDays(10, 0.85)).toBeGreaterThan(10);
        expect(nextIntervalDays(0.01, 0.9)).toBe(1);
        expect(nextIntervalDays(1e9, 0.9)).toBe(36500);
    });
    it('начальные S и D для четырёх оценок', () => {
        expect(initialStability(1)).toBe(0.212);
        expect(initialStability(3)).toBe(2.3065);
        expect(initialDifficulty(1)).toBeCloseTo(6.4133, 4);
        expect(initialDifficulty(4)).toBe(1); // ограничено снизу
        expect(initialDifficulty(2)).toBeGreaterThan(initialDifficulty(3));
    });
    it('сложность: «Заново» повышает, «Легко» понижает, всегда в [1, 10]', () => {
        expect(nextDifficulty(5, 1)).toBeGreaterThan(5);
        expect(nextDifficulty(5, 4)).toBeLessThan(5);
        expect(nextDifficulty(10, 1)).toBeLessThanOrEqual(10);
        expect(nextDifficulty(1, 4)).toBeGreaterThanOrEqual(1);
    });
    it('цепочка «Хорошо» в срок: интервалы растут (2 → ~11 → ~46 дней)', () => {
        let mem = fsrsStep(null, 3, 0);
        let ivl = nextIntervalDays(mem.stability);
        expect(ivl).toBe(2);
        const seq = [];
        for (let i = 0; i < 3; i++) {
            mem = fsrsStep(mem, 3, ivl);
            ivl = nextIntervalDays(mem.stability);
            seq.push(ivl);
        }
        expect(seq[0]).toBeGreaterThanOrEqual(10);
        expect(seq[0]).toBeLessThanOrEqual(12);
        expect(seq[1]).toBeGreaterThan(seq[0] * 3);
        expect(seq[2]).toBeGreaterThan(seq[1]);
    });
    it('забывание резко снижает стабильность, но не выше прежней', () => {
        const after = fsrsStep({ stability: 30, difficulty: 5 }, 1, 30);
        expect(after.stability).toBeLessThan(30);
        expect(after.stability).toBeLessThan(5);
        expect(after.difficulty).toBeGreaterThan(5);
    });
    it('повтор в тот же день: «Хорошо» не уменьшает стабильность, «Заново» уменьшает', () => {
        expect(fsrsStep({ stability: 3, difficulty: 5 }, 3, 0.1).stability).toBeGreaterThanOrEqual(3);
        expect(fsrsStep({ stability: 3, difficulty: 5 }, 1, 0.1).stability).toBeLessThan(3);
    });
    it('чем позже вспомнил (ниже R), тем больше прирост стабильности', () => {
        const early = fsrsStep({ stability: 10, difficulty: 5 }, 3, 3).stability;
        const late = fsrsStep({ stability: 10, difficulty: 5 }, 3, 20).stability;
        expect(late).toBeGreaterThan(early);
    });
});

describe('FSRS-6: перенос SM-2, разброс, удерживаемость', () => {
    it('новая карточка — без памяти; SM-2 карточка — S ≈ интервал, D из ease', () => {
        expect(memoryOf({ repetitions: 0 })).toBeNull();
        const m = memoryOf({ repetitions: 4, intervalDays: 20, easeFactor: 2.5, lastReviewedAt: 1 });
        expect(m.stability).toBe(20);
        expect(m.difficulty).toBeCloseTo(5, 5);
        expect(memoryOf({ repetitions: 4, intervalDays: 20, easeFactor: 1.3 }).difficulty).toBe(10);
        expect(memoryOf({ stability: 7, difficulty: 3 })).toEqual({ stability: 7, difficulty: 3 });
    });
    it('разброс детерминирован и держится в диапазоне py-fsrs', () => {
        const a = fuzzInterval(30, 'card:5');
        expect(fuzzInterval(30, 'card:5')).toBe(a);
        const { lo, hi } = fuzzRange(30);
        expect(a).toBeGreaterThanOrEqual(lo);
        expect(a).toBeLessThanOrEqual(hi);
        expect(fuzzInterval(2, 'x')).toBe(2); // короткие интервалы не трогаем
        const spread = new Set(Array.from({ length: 40 }, (_, i) => fuzzInterval(30, `c${i}`)));
        expect(spread.size).toBeGreaterThan(3);
    });
    it('множитель интервала ↔ удерживаемость (1 ↔ 90 %)', () => {
        expect(retentionFromScale(1)).toBeCloseTo(0.9, 10);
        expect(scaleFromRetention(0.9)).toBeCloseTo(1, 10);
        expect(retentionFromScale(scaleFromRetention(0.85))).toBeCloseTo(0.85, 6);
        expect(retentionFromScale(2)).toBeLessThan(0.9);
    });
    it('извлекаемость падает со временем', () => {
        const DAY = 86400000;
        const c = { stability: 10, difficulty: 5, lastReviewedAt: 0, repetitions: 1 };
        expect(retrievabilityOf(c, 10 * DAY)).toBeCloseTo(0.9, 6);
        expect(retrievabilityOf(c, 40 * DAY)).toBeLessThan(0.8);
        expect(retrievabilityOf({ repetitions: 0 }, 0)).toBeNull();
    });
});
