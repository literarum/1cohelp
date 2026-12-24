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

    it('правка материала: в индексе заменяется только он, поиск — как после полной сборки', async () => {
        const K = await import('./novice-knowledge.js?incr-edit');
        await K.buildKnowledge(depsOf(BOOKMARKS));
        const edited = BOOKMARKS.map((b) =>
            b.id === 2 ? { ...b, description: 'Носитель не виден — поменяйте порт USB.' } : b,
        );
        const k = await K.buildKnowledge(depsOf(edited));
        expect(k.build.stages.get('materials').incremental).toBe(1);
        expect(k.build.stages.get('facets')).toMatchObject({ made: 1, reused: 2 });
        expect(k.materials.search('порт usb', { match: 'some' }).hits.length).toBeGreaterThan(0);
        expect(
            k.materials.search('переустановите', { match: 'some' }).hits.map((h) => h.id),
        ).not.toContain('bm:2');
        const full = await K.buildKnowledge({ ...depsOf(edited), isolated: true });
        same(k, full, ['порт usb', 'носитель не виден', 'сертификат истёк', 'драйвер токена']);
        // Без изменений — все этапы из прошлой сборки.
        const again = await K.buildKnowledge(depsOf(edited));
        for (const [, v] of again.build.stages) expect(v.cached).toBe(true);
    });
});

/** Поиск, словари и граф инкрементальной сборки — те же, что у полной. */
function same(k, full, queries) {
    const hits = (x, q) =>
        x.materials
            .search(q, { match: 'some' })
            .hits.map((h) => [h.id, Math.round(h.score * 1e9)])
            .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
    for (const q of queries) expect(hits(k, q)).toEqual(hits(full, q));
    expect(k.materials.avgLen).toBeCloseTo(full.materials.avgLen, 9);
    expect([...k.materials.df].sort()).toEqual([...full.materials.df].sort());
    expect([...k.materials.titleStems].sort()).toEqual([...full.materials.titleStems].sort());
    expect([...k.titlePhrases]).toEqual([...full.titlePhrases]);
    expect(k.graph.nodes.map((n) => n.symptom)).toEqual(full.graph.nodes.map((n) => n.symptom));
}

describe('buildKnowledge — удаление и большая база', () => {
    it('удалённая закладка пропадает из поиска и названий', async () => {
        const K = await import('./novice-knowledge.js?incr-del');
        await K.buildKnowledge(depsOf(BOOKMARKS));
        const left = BOOKMARKS.filter((b) => b.id !== 1);
        const k = await K.buildKnowledge(depsOf(left));
        expect(k.build.stages.get('materials').incremental).toBe(1);
        expect(k.materials.search('продление сертификат', { match: 'some' }).hits).toEqual([]);
        same(k, await K.buildKnowledge({ ...depsOf(left), isolated: true }), [
            'драйвер токена',
            'требование налоговой',
        ]);
    });

    it('на большой базе словари после одной правки прежние, выражения материала — новые', async () => {
        const K = await import('./novice-knowledge.js?incr-big');
        const what = ['отчёт', 'сертификат', 'носитель', 'договор', 'счёт', 'доступ', 'архив'];
        const list = Array.from({ length: 700 }, (_, i) => ({
            id: i + 1,
            title: `Карточка ${what[i % 7]} ${i}`,
            description: `Проверьте ${what[(i * 3) % 7]} номер ${i} и ${what[(i * 5 + 1) % 7]}.${i % 9 ? '' : ' Нужен контейнер закрытого ключа.'}`,
        }));
        await K.buildKnowledge(depsOf(list));
        const edited = list.map((b) =>
            b.id === 5 ? { ...b, description: 'Найдите контейнер закрытого ключа.' } : b,
        );
        const k = await K.buildKnowledge(depsOf(edited));
        expect(k.build.stages.get('terms').settled).toBe(true);
        expect(k.build.stages.get('abbr').settled).toBe(true);
        const full = await K.buildKnowledge({ ...depsOf(edited), isolated: true });
        const at = (x) =>
            Object.fromEntries([...x.termIndex.byTerm].map(([t, s]) => [t, [...s].sort()]));
        const [mine, whole] = [at(k), at(full)];
        const key = Object.keys(whole).find((t) => t.includes('закр') && t.split(' ').length === 3);
        expect(key).toBeTruthy();
        expect(mine[key]).toEqual(whole[key]);
        expect(k.termIndex.N).toBe(full.termIndex.N);
        same(k, full, ['контейнер закрытого ключа', 'сертификат 12']);
    });

    it('settled: до 1 % от последнего полного расчёта; маленькая база — всегда полный', async () => {
        const { settled } = await import('./novice-knowledge.js');
        const of = (n, from = 0) =>
            new Map(Array.from({ length: n }, (_, i) => [`t${i + from}`, 1]));
        expect(settled(of(1000), of(1010))).toBe(true);
        expect(settled(of(1000), of(1011))).toBe(false);
        expect(settled(of(1000), of(1000, 11))).toBe(false);
        expect(settled(of(100), of(100))).toBe(false);
        expect(settled(undefined, of(1000))).toBe(false);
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
        expect(line).toContain('индекс материалов (обновлено: 1)');
        expect(line).toContain('измерения материалов (новых 1, из прошлой сборки 6423)');
        expect(line).toContain('порядок выдачи (прежние веса)');
        expect(line).toContain('без изменений: 1');
        expect(buildLine(null)).toBe('');
    });
});
