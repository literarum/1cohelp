import { describe, it, expect } from 'vitest';
import { buildKnowledge, advise } from './novice-knowledge.js';
import { recordFeedback } from './novice-feedback.js';

/**
 * Вымышленная база: два материала про рутокен (точный и запасной), один про другой вопрос
 * той же темы и посторонние, где совпадает лишь общее слово.
 */
function deps() {
    const stores = {
        bookmarks: [
            {
                id: 1,
                title: 'Рутокен не определяется в системе',
                description:
                    'Переустановите драйвер рутокена, проверьте USB-порт и индикатор носителя.',
            },
            {
                id: 2,
                title: 'Носитель рутокен не виден после обновления Windows',
                description:
                    'Рутокен не определяется: удалите старый драйвер, установите новый, перезагрузите компьютер.',
            },
            {
                id: 3,
                title: 'Сертификат истёк — продление подписи',
                description: 'Срок сертификата закончился: оформите продление в личном кабинете.',
            },
            ...['Драйвер принтера для печати', 'Как обновить драйвер видеокарты'].map((t, i) => ({
                id: 10 + i,
                title: t,
                description: 'Общие сведения для новых сотрудников.',
            })),
        ],
    };
    return { starter: false, getAll: async (s) => stores[s] || [], getOne: async () => null };
}

const ROUTOKEN = 'рутокен не определяется в системе, драйвер переустанавливали';

describe('👎 — «не подходит к этому обращению»', () => {
    it('в звонке: отвергнутое скрыто, на его место — следующий по смыслу, не мусор', async () => {
        const k = await buildKnowledge(deps());
        const before = advise(k, { notes: ROUTOKEN });
        const first = before.materials[0];
        expect(first.title).toMatch(/Рутокен/i);
        const after = advise(k, { notes: ROUTOKEN, exclude: new Set([`material|${first.key}`]) });
        const titles = after.materials.map((m) => m.title);
        expect(titles).not.toContain(first.title);
        expect(titles[0]).toMatch(/рутокен/i);
        expect(titles.join(' ')).not.toMatch(/принтера|видеокарты/);
    });

    it('отказ запоминается для этого обращения, но не для темы', async () => {
        const k = await buildKnowledge(deps());
        const learning = { topics: {}, feedback: {} };
        const a = advise(k, { notes: ROUTOKEN, learning });
        const first = a.materials[0];
        // Несколько 👎 подряд — раньше после этого материал пропадал по всей теме.
        for (let i = 0; i < 3; i++)
            recordFeedback(learning, {
                kind: 'material',
                item: first.key,
                ctx: a.topicId,
                signal: 'down',
                query: a.query,
            });
        // То же обращение позже: материал не предлагается.
        const again = advise(k, { notes: ROUTOKEN, learning });
        expect(again.materials.map((m) => m.key)).not.toContain(first.key);
        expect(again.materials.length).toBeGreaterThan(0);
        // Другой вопрос, где этот материал — точный ответ: он на месте и первым.
        const other = advise(k, {
            notes: 'рутокен не определяется в системе',
            learning: { ...learning, dislikes: [] },
        });
        expect(other.materials[0].key).toBe(first.key);
        const unrelated = advise(k, {
            notes: 'сертификат истёк, нужно продление подписи',
            learning,
        });
        expect(unrelated.materials[0].title).toMatch(/Сертификат/);
    });
});
