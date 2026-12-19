'use strict';

/**
 * Компактное хранение моделей (данные вымышленные): счётчики модели формулировок и веса
 * модели тем ведут себя в точности как Map, а ответы моделей не меняются.
 */

import { describe, it, expect } from 'vitest';
import { SmallCounts, PhraseModel } from './novice-lm.js';
import { TopicModel } from './novice-diagnosis.js';

describe('SmallCounts', () => {
    it('ведёт себя как Map: get/set/has/size и порядок перебора', () => {
        const words = ['а', 'б', 'в', 'г', 'а', 'д', 'б'];
        for (let n = 0; n <= words.length; n++) {
            const m = new Map();
            const s = new SmallCounts();
            words.slice(0, n).forEach((w, i) => {
                m.set(w, (m.get(w) || 0) + i + 0.5);
                s.set(w, (s.get(w) || 0) + i + 0.5);
            });
            expect([...s]).toEqual([...m]);
            expect([...s.keys()]).toEqual([...m.keys()]);
            expect([...s.values()]).toEqual([...m.values()]);
            expect(s.size).toBe(m.size);
            for (const w of ['а', 'в', 'я']) {
                expect(s.get(w)).toBe(m.get(w));
                expect(s.has(w)).toBe(m.has(w));
            }
        }
    });

    it('модель формулировок дописывает так же, как раньше', () => {
        const lm = new PhraseModel();
        lm.learn('Проверьте, пожалуйста, срок действия сертификата.', 2);
        lm.learn('Проверьте, пожалуйста, настройки прокси.', 1);
        lm.learn('Проверьте, пожалуйста, срок действия лицензии.', 1);
        expect(lm.suggest('Проверьте, пожалуйста, срок ')?.completion).toMatch(/^действия/);
    });
});

describe('TopicModel — веса в числовых массивах', () => {
    const items = [
        'не уходит отчёт в фнс, ошибка отправки',
        'истек сертификат, нужно перевыпустить подпись',
        'требование из налоговой, как ответить',
        'токен не виден, драйвер носителя',
    ];

    it('веса темы перебираются и читаются как Map; словарь — как Set', () => {
        const m = new TopicModel().train(items, { selfTrain: false });
        let entries = 0;
        for (const [, col] of m.counts)
            for (const [f, w] of col) {
                expect(col.get(f)).toBe(w);
                expect(m.vocab.has(f)).toBe(true);
                entries++;
            }
        expect(entries).toBeGreaterThan(0);
        expect(m.vocab.size).toBe([...m.vocab].length);
        expect(m.counts.values().next().value.get('нет-такого-признака')).toBeUndefined();
    });

    it('сохранённая и восстановленная модель отвечает так же', () => {
        const m = new TopicModel().train(items, { selfTrain: false });
        const r = TopicModel.revive(JSON.parse(JSON.stringify(m.serialize())));
        for (const q of ['сертификат истёк', 'отчёт не уходит в фнс', 'драйвер токена'])
            expect(r.posterior(q)).toEqual(m.posterior(q));
    });
});
