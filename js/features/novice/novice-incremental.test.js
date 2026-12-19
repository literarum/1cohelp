'use strict';

/**
 * Инкрементальная пересборка знаний (данные вымышленные):
 *  • новая закладка дописывается в прошлый индекс, остальное берётся из прошлой сборки, а
 *    поиск находит то же, что после полной сборки;
 *  • правка материала пересчитывает его измерения, а не все;
 *  • дообучение модели тем добавляет и убирает тексты из счётчиков;
 *  • база формулировок дописывается так же, как собирается целиком;
 *  • порядок выдачи не переобучается из-за малой правки данных.
 */

import { describe, it, expect } from 'vitest';
import { TopicModel } from './novice-diagnosis.js';
import { PhraseBank } from './novice-rewrite.js';
import { buildLine } from './novice-panel.js';

const BOOKMARKS = [
    { id: 1, title: 'Продление подписи', description: 'Сертификат истёк — продлите подпись.' },
    { id: 2, title: 'Драйвер токена', description: 'Токен не виден — переустановите драйвер.' },
    {
        id: 3,
        title: 'Требование из налоговой',
        description: 'Ответ на требование отправляется из раздела документооборота.',
    },
];

const depsOf = (list) => ({
    starter: false,
    getAll: async (s) => (s === 'bookmarks' ? list : []),
    getOne: async () => undefined,
});

describe('buildKnowledge — инкрементальная пересборка', () => {
    it('новая закладка дописывается в индекс; поиск — как после полной сборки', async () => {
        const K = await import('./novice-knowledge.js?incr-add');
        const list = BOOKMARKS.slice(0, 2);
        await K.buildKnowledge(depsOf(list));
        const more = [
            ...list,
            {
                id: 4,
                title: 'Отчёт в фонд не принят',
                description: 'Протокол с ошибкой: исправьте СНИЛС и отправьте корректировку.',
            },
        ];
        const k = await K.buildKnowledge(depsOf(more));
        expect(k.build.stages.get('materials').incremental).toBe(1);
        expect(k.build.stages.get('facets')).toMatchObject({ made: 1, reused: 2 });
        const full = await K.buildKnowledge({ ...depsOf(more), isolated: true });
        expect(full.build.stages.get('materials').incremental).toBeUndefined();
        for (const q of ['снилс протокол фонд', 'истёк сертификат', 'драйвер токена']) {
            const a = k.materials.search(q, { match: 'some' }).hits.map((h) => [h.id, h.score]);
            const b = full.materials.search(q, { match: 'some' }).hits.map((h) => [h.id, h.score]);
            expect(a).toEqual(b);
        }
        const notes = 'клиент говорит фонд не принял отчёт, в протоколе ошибка снилс';
        expect(K.advise(k, { notes }).materials[0]?.key).toBe(
            K.advise(full, { notes }).materials[0]?.key,
        );
    });

    it('правка материала: индекс пересобирается, измерения — только у изменённого', async () => {
        const K = await import('./novice-knowledge.js?incr-edit');
        await K.buildKnowledge(depsOf(BOOKMARKS));
        const edited = BOOKMARKS.map((b) =>
            b.id === 2 ? { ...b, description: 'Носитель не виден — поменяйте порт USB.' } : b,
        );
        const k = await K.buildKnowledge(depsOf(edited));
        expect(k.build.stages.get('materials').incremental).toBeUndefined();
        expect(k.build.stages.get('materials').cached).toBe(false);
        expect(k.build.stages.get('facets')).toMatchObject({ made: 1, reused: 2 });
        expect(k.materials.search('порт usb', { match: 'some' }).hits.length).toBeGreaterThan(0);
        // Без изменений — все этапы из прошлой сборки.
        const again = await K.buildKnowledge(depsOf(edited));
        for (const [, v] of again.build.stages) expect(v.cached).toBe(true);
    });
});

describe('TopicModel.learnMore — дообучение', () => {
    const items = [
        'не уходит отчёт в фнс, ошибка отправки',
        'истек сертификат, нужно перевыпустить подпись',
        'требование из налоговой, как ответить',
        'токен не виден, драйвер носителя',
    ];

    it('добавить и убрать текст — счётчики как до этого', () => {
        const model = new TopicModel().train(items, { selfTrain: false });
        const before = JSON.stringify(model.serialize());
        const extra = { text: 'сертификат истёк, подпись не работает', weight: 2 };
        model.learnMore([extra]);
        expect(JSON.stringify(model.serialize())).not.toBe(before);
        model.learnMore([extra], -1);
        const after = model.serialize();
        const round = (x) =>
            JSON.parse(JSON.stringify(x), (_, v) =>
                typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v,
            );
        expect(round(after).counts).toEqual(round(JSON.parse(before)).counts);
    });

    it('дообученная модель узнаёт тему нового текста так же, как обученная заново', () => {
        const extra = 'не уходит отчёт в фнс, ошибка отправки декларации';
        const a = new TopicModel().train(items, { selfTrain: false }).learnMore([extra]);
        const b = new TopicModel().train([...items, extra], { selfTrain: false });
        const q = 'декларация не уходит в фнс';
        expect(a.posterior(q)[0].id).toBe(b.posterior(q)[0].id);
    });
});

describe('PhraseBank.add', () => {
    it('дописанная база равна собранной целиком', () => {
        const first = ['Проверьте, пожалуйста, срок действия сертификата.'];
        const more = [
            'Переустановите драйвер носителя и перезапустите программу.',
            'Проверьте, пожалуйста, срок действия сертификата.',
        ];
        const bank = new PhraseBank(first);
        bank.add(more);
        const whole = new PhraseBank([...first, ...more]);
        expect(bank.items.map((x) => x.text)).toEqual(whole.items.map((x) => x.text));
        expect([...bank.inv]).toEqual([...whole.inv]);
    });
});

describe('порядок выдачи — малая правка не требует переобучения', () => {
    it('closeBasis: до 5 % материалов и обращений, те же ссылки наставника', async () => {
        const { closeBasis } = await import('./novice-knowledge.js');
        const was = { materials: 1000, cases: 5000, assoc: 'a' };
        expect(closeBasis(was, { materials: 1001, cases: 5010, assoc: 'a' })).toBe(true);
        expect(closeBasis(was, { materials: 1100, cases: 5000, assoc: 'a' })).toBe(false);
        expect(closeBasis(was, { materials: 1000, cases: 5000, assoc: 'b' })).toBe(false);
        expect(closeBasis(undefined, { materials: 1, cases: 1, assoc: 'a' })).toBe(false);
    });
});

describe('buildLine — что пересчитала сборка', () => {
    it('называет пересчитанное и число этапов без изменений', () => {
        const line = buildLine({
            ms: 4550,
            stages: new Map([
                ['abbr', { ms: 600, cached: false }],
                ['materials', { ms: 9, cached: false, incremental: 1 }],
                ['facets', { ms: 5, cached: false, made: 1, reused: 6423 }],
                ['ranker', { ms: 0, cached: false, reusedWeights: true }],
                ['cases', { ms: 0, cached: true }],
            ]),
        });
        expect(line).toContain('4,6 с');
        expect(line).toContain('сокращения 0,6 с');
        expect(line).toContain('индекс материалов (дописано: 1)');
        expect(line).toContain('измерения материалов (новых 1, из прошлой сборки 6423)');
        expect(line).toContain('порядок выдачи (прежние веса)');
        expect(line).toContain('без изменений: 1');
        expect(buildLine(null)).toBe('');
    });
});
