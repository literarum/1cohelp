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
