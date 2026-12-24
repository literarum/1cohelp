/** @vitest-environment jsdom */
import { describe, it, expect } from 'vitest';
import { statusOf } from './novice-panel.js';

describe('полоса состояния помощника', () => {
    it('ничего не происходит — полосы нет', () => {
        expect(statusOf({})).toBeNull();
    });

    it('чтение базы нейросетью: сколько из скольких и процент', () => {
        const s = statusOf({ neuralProgress: { step: 'материалы базы', done: 4744, total: 18976 } });
        expect(s.pct).toBe(25);
        expect(s.text).toMatch(/материалы базы/);
        expect(s.text.replace(/\s/g, '')).toMatch(/4744из18976/);
    });

    it('загрузка файлов модели важнее чтения базы, долгая операция — важнее всего', () => {
        const base = {
            neuralImport: 'Сжимаю таблицу векторов…',
            neuralProgress: { step: 'материалы базы', done: 1, total: 10 },
        };
        expect(statusOf(base)).toEqual({ text: 'Модель: Сжимаю таблицу векторов…', pct: null });
        expect(statusOf({ ...base, job: { title: 'Загрузка переписки', pct: 40 } })).toEqual({
            text: 'Загрузка переписки',
            pct: 40,
        });
    });

    it('сборка знаний и глубокое обучение — с понятным шагом', () => {
        expect(statusOf({ building: true, stage: 'Читаю обращения' }).text).toBe(
            'Изучаю базу: Читаю обращения',
        );
        const d = statusOf({ deepJob: { step: 'svd', done: 1, total: 4 } });
        expect(d.pct).toBe(25);
        expect(d.text).toMatch(/близко по смыслу/);
    });
});
