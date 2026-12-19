'use strict';

/**
 * Пошаговая сборка (данные вымышленные): частями получается то же, что целиком, а между
 * частями управление отдаётся браузеру.
 */

import { describe, it, expect } from 'vitest';
import { runSliced, runSync } from './novice-slice.js';
import { buildGraph, buildGraphAsync, collectFacts, collectFactsAsync } from './novice-graph.js';
import { recurringProblems, recurringProblemsAsync } from './novice-chat-meaning.js';

function* steps(n) {
    let sum = 0;
    for (let i = 1; i <= n; i++) {
        sum += i;
        yield;
    }
    return sum;
}

const SRC = {
    materials: [
        {
            key: 'b1',
            kind: 'bookmark',
            title: 'Ошибка 0x80090016 при подписании',
            text: 'Ошибка 0x80090016: набор ключей не существует. Причина: контейнер ключа повреждён. Решение: переустановите сертификат в контейнер.',
        },
    ],
    cases: [
        {
            key: 'c1',
            kind: 'colleague',
            text: 'Клиент пишет: ошибка 0x80090016 при подписании отчёта, что делать?',
            answer: 'Переустановите сертификат в контейнер, ошибка уйдёт.',
        },
        {
            key: 'c2',
            kind: 'colleague',
            text: 'Опять ошибка 0x80090016 при подписании декларации у клиента',
            answer: 'Переустановите сертификат через КриптоПро.',
            ok: true,
        },
    ],
};

describe('runSync / runSliced', () => {
    it('частями — тот же результат, с паузами', async () => {
        let pauses = 0;
        const sliced = await runSliced(
            steps(50),
            async () => {
                pauses++;
            },
            -1,
        );
        expect(sliced).toBe(runSync(steps(50)));
        expect(pauses).toBeGreaterThan(0);
    });

    it('граф и частые проблемы частями совпадают с расчётом целиком', async () => {
        const y = async () => {};
        const facts = collectFacts(SRC);
        expect(await collectFactsAsync(SRC, y)).toEqual(facts);
        const g = buildGraph(facts);
        const ga = await buildGraphAsync(facts, {}, y);
        expect(ga.nodes).toEqual(g.nodes);
        expect(ga.N).toBeGreaterThan(0);
        const p = recurringProblems(SRC.cases, { min: 2 });
        expect(await recurringProblemsAsync(SRC.cases, { min: 2 }, y)).toEqual(p);
        expect(p.length).toBe(1);
    });
});

describe('порядок выдачи — обучение вне основного потока', () => {
    it('без воркеров (тесты, старый браузер) — тот же результат здесь же', async () => {
        const { fitRankerOffThread } = await import('./novice-knowledge.js');
        const { fitRanker } = await import('./novice-reranker.js');
        const rows = (g) =>
            [0, 1, 2].map((i) => ({
                x: { bm: i === 0 ? 2 : 1, dt: (g % 3) / 3 },
                mult: 1,
                rel: i === 0 ? 1 : 0,
                doc: `d${g}-${i}`,
            }));
        const groups = Array.from({ length: 20 }, (_, g) => ({
            q: `вопрос ${g}`,
            weight: 1,
            rows: rows(g),
        }));
        const base = { bm: 1, dt: 1 };
        expect(typeof Worker).toBe('undefined');
        expect(await fitRankerOffThread(groups, base)).toEqual(fitRanker(groups, base));
    });
});

describe('остальные долгие шаги частями — тот же результат', () => {
    const TEXTS = [
        'Контейнер закрытого ключа не найден, переустановите контейнер закрытого ключа.',
        'Ошибка: контейнер закрытого ключа повреждён, контейнер закрытого ключа восстановить.',
        'Не найден плательщик в отчёте, проверьте ИНН — не найден плательщик.',
        'Отчёт не принят: не найден плательщик, исправьте реквизиты, контейнер закрытого ключа ок.',
        'Требование из налоговой приходит в раздел документооборота, ответ на требование.',
        'Ответ на требование отправляется из карточки требования, ответ на требование подписать.',
        'Сертификат истёк — продлите сертификат подписи и перевыпустите сертификат подписи.',
        'Сертификат подписи не виден в списке, установите сертификат подписи заново.',
    ];
    const pause = async () => {};

    it('устойчивые выражения и их индекс', async () => {
        const { learnTerms, learnTermsAsync, termIndex, termIndexAsync } =
            await import('./novice-terminology.js');
        const terms = learnTerms(TEXTS, { minCount: 2 });
        expect(terms.size).toBeGreaterThan(0);
        expect([...(await learnTermsAsync(TEXTS, { minCount: 2 }, pause))]).toEqual([...terms]);
        const docs = TEXTS.map((text, i) => ({ key: `m${i}`, title: '', text }));
        const a = termIndex(docs, terms);
        const b = await termIndexAsync(docs, terms, pause);
        expect([...b.byTerm].map(([t, s]) => [t, [...s]])).toEqual(
            [...a.byTerm].map(([t, s]) => [t, [...s]]),
        );
    });

    it('выученные связи слов индекса: частями — те же, что лениво при поиске', async () => {
        const { SemanticIndex } = await import('../semantic-engine.js');
        const docs = TEXTS.map((text, i) => ({ id: i, fields: [{ text, weight: 1 }] }));
        const lazy = new SemanticIndex(docs);
        lazy.ensureAssoc();
        const sliced = new SemanticIndex(docs);
        let pauses = 0;
        await sliced.ensureAssocAsync(async () => {
            pauses++;
        }, -1);
        expect(pauses).toBeGreaterThan(0);
        expect(sliced.assocBuilt).toBe(true);
        expect([...sliced.assoc]).toEqual([...lazy.assoc]);
        expect(lazy.assoc.size).toBeGreaterThan(0);
    });

    it('база формулировок частями — та же', async () => {
        const { PhraseBank } = await import('./novice-rewrite.js');
        const whole = new PhraseBank(TEXTS);
        const parts = new PhraseBank();
        await parts.addAsync(TEXTS, pause, -1);
        expect(parts.items).toEqual(whole.items);
        expect([...parts.inv]).toEqual([...whole.inv]);
    });

    it('калибровка модели тем частями — те же температура и точность', async () => {
        const { TopicModel } = await import('./novice-diagnosis.js');
        const items = [];
        for (let i = 0; i < 160; i++)
            items.push(
                i % 2
                    ? `Сертификат электронной подписи истёк, продление сертификата номер ${i}`
                    : `Отчёт в налоговую не отправляется, ошибка отправки декларации номер ${i}`,
            );
        const a = new TopicModel().train(items);
        const b = await new TopicModel().trainAsync(items, {}, pause, -1);
        expect(a.calibration?.n).toBeGreaterThan(0);
        expect(b.calibration).toEqual(a.calibration);
        expect(JSON.stringify(b.serialize())).toBe(JSON.stringify(a.serialize()));
    });

    it('словари измерений готовятся частями, измерения не меняются', async () => {
        const { warmFacets, materialFacets } = await import('./novice-facets.js');
        const m = {
            title: 'Требование ФНС',
            text: 'Ответ на требование не отправляется, ошибка 401',
        };
        const before = materialFacets(m);
        let pauses = 0;
        await warmFacets(async () => {
            pauses++;
        }, -1);
        expect(pauses).toBeGreaterThan(0);
        expect(materialFacets(m)).toEqual(before);
    });
});
