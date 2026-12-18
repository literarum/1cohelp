import { describe, it, expect } from 'vitest';
import { buildKnowledge, advise, continuesOtherTalk } from './novice-knowledge.js';

/** Вымышленная база: одна точная закладка и несколько, где совпадает лишь общее слово. */
function deps() {
    const stores = {
        bookmarks: [
            {
                id: 1,
                title: 'Рутокен не определяется в системе',
                description:
                    'Переустановите драйвер рутокена, проверьте USB-порт и индикатор носителя.',
            },
            // Совпадает только «драйвер» — к рутокену отношения не имеют.
            ...['Драйвер принтера для печати', 'Как обновить драйвер видеокарты'].map((t, i) => ({
                id: 10 + i,
                title: t,
                description: 'Общие сведения для новых сотрудников.',
            })),
        ],
    };
    return { starter: false, getAll: async (s) => stores[s] || [], getOne: async () => null };
}

describe('точность подсказок из своей базы', () => {
    it('слабый хвост выдачи отрезается: показано только то, что близко к лучшему', async () => {
        const k = await buildKnowledge(deps());
        const a = advise(k, {
            notes: 'рутокен не определяется в системе, драйвер переустанавливали',
        });
        expect(a.materials[0].title).toMatch(/Рутокен/);
        const best = a.materials[0].score;
        for (const m of a.materials) expect(m.score).toBeGreaterThanOrEqual(0.55 * best);
        expect(a.materials.map((m) => m.title).join(' ')).not.toMatch(/принтера|видеокарты/);
    });

    it('реплика из середины чужого разговора не годится в подсказку', () => {
        expect(continuesOtherTalk('Так это у них сервер лежал')).toBe(true);
        expect(continuesOtherTalk('Разобрался, они не тот сертификат выбрали')).toBe(true);
        expect(continuesOtherTalk('Ага, понял')).toBe(true);
        expect(continuesOtherTalk('Проверьте срок действия сертификата в разделе «Подписи»')).toBe(
            false,
        );
        expect(continuesOtherTalk('Таможенная декларация не отправляется')).toBe(false);
    });
});
