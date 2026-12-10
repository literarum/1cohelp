import { describe, it, expect } from 'vitest';
import { mannKendall, mannKendallHamedRao, cusumChangePoint, mulberry32 } from './client-analytics-math.js';
import { forecastDaily } from './client-analytics-forecast.js';
import { computeInsights } from './client-analytics-insights.js';

function normal(rnd) {
    const u = Math.max(1e-12, rnd());
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
}

describe('механика: тренд с поправкой на автокорреляцию (Hamed — Rao)', () => {
    it('на автокоррелированном ряду без тренда ложных трендов заметно меньше, чем у обычного теста', () => {
        const rnd = mulberry32(11);
        let plain = 0;
        let corrected = 0;
        const sims = 300;
        for (let s = 0; s < sims; s++) {
            const xs = [];
            let prev = 0;
            for (let i = 0; i < 40; i++) {
                prev = 0.7 * prev + normal(rnd);
                xs.push(100 + 10 * prev);
            }
            if (mannKendall(xs).p < 0.05) plain++;
            if (mannKendallHamedRao(xs).p < 0.05) corrected++;
        }
        // при сильной автокорреляции (ρ = 0,7, n = 40) поправка известна как всё ещё либеральная,
        // но частоту ложных трендов должна снижать существенно
        expect(corrected).toBeLessThan(plain * 0.75);
        expect(plain / sims).toBeGreaterThan(0.25);
    });
    it('настоящий тренд по-прежнему находится', () => {
        const rnd = mulberry32(3);
        const xs = Array.from({ length: 30 }, (_, i) => 100 + 3 * i + 5 * normal(rnd));
        const r = mannKendallHamedRao(xs);
        expect(r.trend).toBe('рост');
        expect(r.slope).toBeGreaterThan(2);
    });
});

describe('механика: точка смены уровня (CUSUM + бутстреп)', () => {
    it('ступенька — значима, доверие ≥ 95 %; белый шум — обычно незначим', () => {
        const rnd = mulberry32(5);
        const step = Array.from({ length: 40 }, (_, i) => (i < 20 ? 50 : 70) + 4 * normal(rnd));
        const cp = cusumChangePoint(step);
        expect(cp.significant).toBe(true);
        expect(cp.confidence).toBeGreaterThanOrEqual(0.95);
        expect(Math.abs(cp.index - 19)).toBeLessThanOrEqual(2);
        let falsePos = 0;
        for (let s = 0; s < 40; s++) {
            const noise = Array.from({ length: 40 }, () => 50 + 4 * normal(rnd));
            if (cusumChangePoint(noise, { iterations: 200, seed: s + 1 }).significant) falsePos++;
        }
        expect(falsePos / 40).toBeLessThan(0.15);
    });
    it('детерминирован', () => {
        const xs = [1, 2, 3, 2, 1, 9, 9, 8, 9, 10, 9, 8];
        expect(cusumChangePoint(xs).confidence).toBe(cusumChangePoint(xs).confidence);
    });
});

describe('механика: всплески от локального уровня', () => {
    it('при росте потока свежие будни не считаются всплесками, настоящий всплеск находится', () => {
        const recs = [];
        let id = 1;
        for (let d = 0; d < 100; d++) {
            // до майских праздников: праздничный будний день с полной нагрузкой — сам по себе аномалия
            const date = new Date(Date.UTC(2025, 0, 13 + d));
            const ymd = date.toISOString().slice(0, 10);
            const wd = date.getUTCDay();
            if (wd === 0 || wd === 6) continue;
            let n = Math.round(4 + d * 0.15); // поток растёт ~в 4 раза
            if (d === 50) n = 45;
            for (let k = 0; k < n; k++) {
                recs.push({ id: id++, inn: '', kpp: '', phones: [], emails: [], question: 'Не уходит отчёт в ФНС', uploadedAt: '2025-06-01T10:00:00.000Z', sourceFileId: 1, appealDate: ymd, appealTime: '10:00', appealDateSource: 'block', parserVersion: 2 });
            }
        }
        const I = computeInsights(recs, { now: Date.UTC(2025, 6, 1) });
        const spikeDay = new Date(Date.UTC(2025, 0, 13 + 50)).toISOString().slice(0, 10);
        expect(I.time.anomalies.map((a) => a.date)).toContain(spikeDay);
        const lastWeek = I.time.daily.slice(-10).map((d) => d.date);
        expect(I.time.anomalies.filter((a) => lastWeek.includes(a.date))).toHaveLength(0);
    });
});

describe('механика: прогноз', () => {
    const rnd = mulberry32(9);
    const daily = [];
    for (let d = 0; d < 140; d++) {
        const date = new Date(Date.UTC(2025, 0, 6 + d));
        const wd = (date.getUTCDay() + 6) % 7;
        const base = [30, 28, 27, 26, 24, 6, 4][wd];
        daily.push({ date: date.toISOString().slice(0, 10), count: Math.max(0, Math.round(base + 3 * normal(rnd))) });
    }
    const F = forecastDaily(daily);
    it('комбинация участвует в отборе; калибровка считается вне выборки', () => {
        expect(F.insufficient).toBe(false);
        expect(F.candidates.map((c) => c.key)).toContain('combo');
        expect(F.coverage80).toBeGreaterThan(0.5);
        expect(F.coverage80).toBeLessThanOrEqual(1);
        expect(F.mase).toBeLessThan(1);
        expect(F.days).toHaveLength(14);
        // интервалы вокруг точки
        for (const d of F.days) expect(d.lo80).toBeLessThanOrEqual(d.hi80);
    });
});
