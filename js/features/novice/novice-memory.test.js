import { describe, expect, it } from 'vitest';
import { buildKnowledge, advise } from './novice-knowledge.js';
import { recordFeedback } from './novice-feedback.js';
import { learnFromRating } from './novice-dislike.js';
import { recordCompletion } from './novice-lm-context.js';
import { MEMORY_LAYERS, layerOfKind, memoryLayers } from './novice-memory.js';

/** Вымышленная база: закладки-инструкции и прошлые обращения. */
function deps() {
    const stores = {
        bookmarks: [
            {
                id: 1,
                title: 'Рутокен не определяется в системе',
                description: 'Переустановите драйвер рутокена, проверьте USB-порт.',
            },
            {
                id: 2,
                title: 'Сертификат истёк — продление подписи',
                description: 'Срок сертификата закончился: оформите продление в кабинете.',
            },
        ],
        clientAnalyticsRecords: [
            {
                id: 1,
                question: 'Рутокен не виден, просили инструкцию по драйверу',
                inn: '7700000001',
                uploadedAt: '2030-01-10T09:00:00',
            },
        ],
    };
    return { starter: false, getAll: async (s) => stores[s] || [], getOne: async () => null };
}

const snapshot = (k) =>
    JSON.stringify([...k.byKey.values()].map((m) => [m.key, m.kind, m.title, m.text]));

describe('многослойная память', () => {
    it('семь слоёв, у каждого — своё правило записи', () => {
        expect(MEMORY_LAYERS.map((l) => l.id)).toEqual([
            'operative',
            'context',
            'episodic',
            'semantic',
            'procedural',
            'adaptive',
            'historical',
        ]);
        for (const l of MEMORY_LAYERS) expect(l.rule.length).toBeGreaterThan(10);
        expect(layerOfKind('reglament')).toBe('procedural');
        expect(layerOfKind('appeal')).toBe('episodic');
        expect(layerOfKind('notice')).toBe('historical');
    });

    it('👎 меняет только адаптивный слой: материалы и их тексты те же', async () => {
        const k = await buildKnowledge(deps());
        const before = snapshot(k);
        const learning = { topics: {}, feedback: {} };
        const notes = 'рутокен не определяется, драйвер переустанавливали';
        const a = advise(k, { notes, learning });
        const m = a.materials[0];
        recordFeedback(learning, {
            kind: 'material',
            item: m.key,
            signal: 'down',
            query: notes,
            sig: a.caseSig,
        });
        learnFromRating(learning, m, 'down');
        advise(k, { notes, learning });
        expect(snapshot(k)).toBe(before);
        const layers = memoryLayers(k, learning);
        expect(layers.find((l) => l.id === 'adaptive').items).toBeGreaterThan(0);
    });

    it('прошлое обращение — эпизод, а не инструкция', async () => {
        const k = await buildKnowledge(deps());
        const a = advise(k, { notes: 'рутокен не виден, драйвер' });
        expect(a.materials.every((m) => layerOfKind(m.kind) !== 'episodic')).toBe(true);
        const layers = Object.fromEntries(memoryLayers(k).map((l) => [l.id, l.items]));
        expect(layers.procedural).toBe(2);
        expect(layers.episodic).toBeGreaterThanOrEqual(1);
    });

    it('заметки обращения не попадают в общую модель; в личный контур — без цифр и почты', async () => {
        const k = await buildKnowledge(deps());
        const before = snapshot(k);
        const notes = 'Клиент 7700000001, почта test@example.org: рутокен не определяется';
        const a = advise(k, { notes });
        expect(snapshot(k)).toBe(before);
        const learning = {};
        recordCompletion(
            learning,
            'kept',
            'Переустановите драйвер носителя и перезагрузите компьютер.',
        );
        recordCompletion(learning, 'kept', 'Пишите на test@example.org, ИНН 7700000001');
        expect(learning.autocomplete.phrases).toEqual([
            'Переустановите драйвер носителя и перезагрузите компьютер.',
        ]);
        const layers = Object.fromEntries(
            memoryLayers(k, learning, { notes, advice: a }).map((l) => [l.id, l.items]),
        );
        expect(layers.operative).toBe(1);
    });
});
