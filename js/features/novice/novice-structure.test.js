import { describe, expect, it } from 'vitest';
import { segmentRoles, solutionOf } from './novice-chunking.js';
import { buildRelated } from './novice-related.js';
import { materialFacets } from './novice-facets.js';

// Только выдуманные материалы: ни одного текста из реальной базы.
const ARTICLE = [
    'Не отправляется отчёт в выдуманный сервис «Сфера».',
    'Причина: устарел модуль проверки подписи.',
    'Решение',
    'Переустановите модуль проверки подписи.',
    'Если модуль установлен на сервере, перезапустите службу сервера.',
    'Проверьте, что сертификат действителен.',
    'Не применяется для облачной версии.',
].join('\n');

describe('segmentRoles: роли фрагментов статьи', () => {
    it('находит причину, решение, проверку и исключение', () => {
        const roles = Object.fromEntries(segmentRoles(ARTICLE).map((x) => [x.text, x.role]));
        expect(roles['Не отправляется отчёт в выдуманный сервис «Сфера».']).toBe('problem');
        expect(roles['устарел модуль проверки подписи.']).toBe('cause');
        expect(roles['Переустановите модуль проверки подписи.']).toBe('solution');
        expect(roles['Проверьте, что сертификат действителен.']).toBe('checks');
        expect(roles['Не применяется для облачной версии.']).toBe('exceptions');
    });

    it('условие внутри раздела «Решение» с действием остаётся решением', () => {
        const r = segmentRoles(ARTICLE).find((x) => x.text.startsWith('Если модуль'));
        expect(r.role).toBe('solution');
    });

    it('условие вне раздела решения — условие применения', () => {
        const r = segmentRoles('При работе через прокси-сервер.\nОбновите настройки сети.');
        expect(r[0].role).toBe('conditions');
        expect(r[1].role).toBe('solution');
    });

    it('пустой текст — пустой список', () => {
        expect(segmentRoles('')).toEqual([]);
        expect(segmentRoles(null)).toEqual([]);
    });
});

describe('solutionOf: решение с условиями и исключениями', () => {
    it('собирает решение и исключение', () => {
        const s = solutionOf(ARTICLE);
        expect(s.solution).toContain('Переустановите модуль');
        expect(s.exceptions).toContain('облачной версии');
    });

    it('«если…» без явной оговорки — ветвь решения, а не условие применимости', () => {
        const s = solutionOf('Если окно не открылось, перезапустите программу.\nОбновите модуль.');
        expect(s.conditions).toBe('');
    });

    it('«только для…» и раздел «Условия» — явные условия', () => {
        const s = solutionOf(
            'Условия: выдуманная версия 2.0 и новее.\nТолько для облачной версии.\nОбновите модуль.',
        );
        expect(s.conditions).toContain('выдуманная версия 2.0');
        expect(s.conditions).toContain('Только для облачной версии');
    });

    it('«Внимание!» — замечание, не исключение', () => {
        expect(solutionOf('Только вы отвечаете за отчёт.\nОбновите модуль.').conditions).toBe('');
        expect(
            solutionOf('Ограничений по числу организаций нет.\nОбновите модуль.').exceptions,
        ).toBe('');
        const r = segmentRoles('Внимание! Требуется повторная отправка.\nОбновите модуль.');
        expect(r[0].role).toBe('notes');
        expect(
            solutionOf('Внимание! Требуется повторная отправка.\nОбновите модуль.').exceptions,
        ).toBe('');
    });

    it('без решения — null', () => {
        expect(solutionOf('Описание: отчёт не уходит.')).toBeNull();
    });

    it('ограничивает длину', () => {
        const long = `Решение\n${'Переустановите модуль проверки подписи полностью. '.repeat(20)}`;
        expect(solutionOf(long, { max: 120 }).solution.length).toBeLessThanOrEqual(120);
    });
});

describe('buildRelated: связанные материалы', () => {
    const mats = [
        {
            key: 'kb:1',
            title: 'Ошибка 0x8000ABCD при подписи',
            url: 'https://kb.example.test/page/1',
            text: 'Подробнее о сертификатах: https://kb.example.test/page/2',
        },
        {
            key: 'kb:2',
            title: 'Проверка сертификата',
            url: 'https://kb.example.test/page/2',
            text: 'Откройте сертификат.',
        },
        {
            key: 'reg:3',
            title: 'Код 0x8000ABCD в выдуманном модуле',
            text: 'Ошибка 0x8000ABCD возникает при подписи.',
        },
        { key: 'reg:4', title: 'Не связанный материал', text: 'Совсем о другом.' },
    ];
    const facets = new Map(mats.map((m) => [m.key, materialFacets(m)]));
    const rel = buildRelated(mats, facets);

    it('связывает по явной ссылке в обе стороны', () => {
        expect(rel.get('kb:1').map((x) => x.key)).toContain('kb:2');
        expect(rel.get('kb:2').map((x) => x.key)).toContain('kb:1');
    });

    it('связывает по общему коду ошибки', () => {
        const r = rel.get('reg:3') || [];
        expect(r.find((x) => x.key === 'kb:1')?.why).toMatch(/код/i);
    });

    it('не связывает материалы без общих признаков', () => {
        expect(rel.get('reg:4')).toBeUndefined();
    });

    it('код, которого нет ни в одном названии, не связывает', () => {
        const pair = [
            { key: 'reg:p', title: 'Смена PIN', text: 'Например, PIN 87650000.' },
            { key: 'reg:q', title: 'Пример', text: 'Например, 87650000.' },
        ];
        const r = buildRelated(pair, new Map(pair.map((m) => [m.key, materialFacets(m)])));
        expect(r.size).toBe(0);
    });

    it('номер страницы в адресе — не код ошибки', () => {
        const pair = [
            {
                key: 'reg:u',
                title: 'Статья 123456789',
                text: 'https://kb.example.test/pages/123456789',
            },
            { key: 'reg:v', title: 'Другая', text: 'См. https://kb.example.test/pages/123456789' },
        ];
        const r = buildRelated(pair, new Map(pair.map((m) => [m.key, materialFacets(m)])));
        expect(r.get('reg:v')?.some((x) => /код/.test(x.why))).toBeFalsy();
    });

    it('слишком частый код не связывает (не различает проблемы)', () => {
        const many = Array.from({ length: 12 }, (_, i) => ({
            key: `reg:${i}`,
            title: `Материал ${i}`,
            text: 'Ошибка 0x80001111 при запуске.',
        }));
        const r = buildRelated(many, new Map(many.map((m) => [m.key, materialFacets(m)])));
        expect(r.size).toBe(0);
    });

    it('семизначный код формы (КНД) не связывает материалы', () => {
        const forms = [
            { key: 'reg:a', title: 'Форма А', text: 'Код 1199999 по КНД.' },
            { key: 'reg:b', title: 'Форма Б', text: 'Код 1199999 по КНД.' },
        ];
        const r = buildRelated(forms, new Map(forms.map((m) => [m.key, materialFacets(m)])));
        expect(r.size).toBe(0);
    });

    it('части одной статьи не связываются друг с другом', () => {
        const parts = [
            { key: 'kb:7#1', title: 'Часть 1', text: 'Ошибка 0x8000BEEF.' },
            { key: 'kb:7#2', title: 'Часть 2', text: 'Ошибка 0x8000BEEF.' },
        ];
        const r = buildRelated(parts, new Map(parts.map((m) => [m.key, materialFacets(m)])));
        expect(r.size).toBe(0);
    });
});
