import { describe, it, expect } from 'vitest';
import {
    extractQuantities,
    extractClaims,
    FactIndex,
    checkFacts,
    sameValue,
    formatDuration,
} from './novice-facts.js';

// Вымышленная база для проверки механики (не реальные регламенты).
const BASE = [
    {
        key: 'kb:1',
        kind: 'kb',
        title: 'Сроки ответов контролирующих органов',
        text: 'Протокол из СФР приходит в течение 4 рабочих дней после отправки отчёта. Подтверждение даты отправки — не позднее 2 часов с момента отправки отчёта.',
    },
    {
        key: 'reg:2',
        kind: 'reglament',
        title: 'Работа с требованиями',
        text: '<p>Квитанцию о приёме требования ФНС нужно отправить в течение шести рабочих дней.</p>',
    },
    {
        key: 'reg:3',
        kind: 'reglament',
        title: 'Перевыпуск сертификата',
        text: 'Новый сертификат нужно подгрузить в регистратор в течение 30 календарных дней.',
    },
    // Обращения клиентов — не источник фактов.
    {
        key: 'case:1',
        kind: 'appeal',
        title: 'Обращение',
        text: 'Протокол из СФР пришёл через 10 дней.',
    },
];

describe('проверка фактов: извлечение сроков', () => {
    it('числа цифрами и словами, рабочие дни, часы, сутки', () => {
        const q = (t) => extractQuantities(t).map((x) => [x.raw, x.lo, x.hi]);
        expect(q('придёт в течение 6 рабочих дней')).toEqual([['6 рабочих дней', 48, 48]]);
        expect(q('в течение шести рабочих дней')).toEqual([['шести рабочих дней', 48, 48]]);
        expect(q('не позднее 2 часов')).toEqual([['2 часов', 2, 2]]);
        expect(q('в течение суток')[0][1]).toBe(24);
        expect(q('обычно 1-2 дня')).toEqual([['1-2 дня', 24, 48]]);
        expect(q('в течение одного рабочего дня')).toEqual([['одного рабочего дня', 8, 8]]);
        expect(extractQuantities('сдать до 25 числа')[0]).toMatchObject({ type: 'dom', lo: 25 });
    });

    it('8 рабочих часов = 1 рабочий день; рабочие и календарные сравниваются с допуском', () => {
        const [a] = extractQuantities('8 рабочих часов');
        const [b] = extractQuantities('1 рабочий день');
        expect(sameValue(a, b)).toBe(true);
        const [c] = extractQuantities('5 рабочих дней');
        const [d] = extractQuantities('7 дней');
        expect(sameValue(c, d)).toBe(true);
        const [e] = extractQuantities('1 рабочий день');
        const [f] = extractQuantities('4 рабочих дня');
        expect(sameValue(e, f)).toBe(false);
    });

    it('предмет утверждения: тип документа и ведомство', () => {
        const [c] = extractClaims('Протокол из СФР придёт в течение одного рабочего дня.');
        expect(c.subject.anchors.size).toBeGreaterThan(0);
        expect([...c.subject.agencies]).toEqual(['sfr']);
    });

    it('СФР по направлениям: ЕФС-1 (бывш. ПФР) и СЭДО (бывш. ФСС) не смешиваются', () => {
        const [p] = extractClaims('Протокол по ЕФС-1 придёт в течение одного рабочего дня.');
        const [f] = extractClaims(
            'Ответ на запрос СЭДО нужно направить в течение трёх рабочих дней.',
        );
        expect([...p.subject.agencies]).toEqual(['pfr']);
        expect([...f.subject.agencies]).toEqual(['fss']);
    });
});

describe('проверка фактов: сверка с базой', () => {
    const index = new FactIndex(BASE);

    it('берёт факты только из надёжных материалов (без обращений клиентов)', () => {
        expect(index.facts.every((f) => f.kind !== 'appeal')).toBe(true);
        expect(index.size).toBeGreaterThanOrEqual(4);
    });

    it('находит расхождение и предлагает замену в нужном падеже', () => {
        const r = checkFacts('Протокол из СФР придёт в течение одного рабочего дня.', index);
        expect(r).toHaveLength(1);
        expect(r[0].verdict).toBe('conflict');
        expect(r[0].strong).toBe(true);
        expect(r[0].replace).toBe('4 рабочих дней');
        expect(r[0].facts[0].title).toBe('Сроки ответов контролирующих органов');
    });

    it('совпадение со сроком базы — «сверено»', () => {
        const r = checkFacts('Протокол из ПФР придёт в течение 4 рабочих дней.', index);
        expect(r[0].verdict).toBe('agree');
    });

    it('«в течение суток» против «не позднее 2 часов» — расхождение с заменой', () => {
        const r = checkFacts('Подтверждение даты отправки придёт в течение суток.', index);
        expect(r[0].verdict).toBe('conflict');
        expect(r[0].replace).toBe('в течение 2 часов');
    });

    it('разметка в материале не попадает в цитату', () => {
        const r = checkFacts(
            'Квитанцию о приёме требования отправьте в течение 3 рабочих дней.',
            index,
        );
        expect(r[0].verdict).toBe('conflict');
        expect(r[0].facts[0].text).not.toMatch(/<p>/);
        expect(r[0].replace).toBe('6 рабочих дней');
    });

    it('другое ведомство и посторонние сроки — молчит', () => {
        expect(
            checkFacts('Протокол из Росстата придёт в течение одного рабочего дня.', index),
        ).toEqual([]);
        expect(checkFacts('Перезвоню вам через 5 минут.', index)).toEqual([]);
        expect(checkFacts('15 минут на ответ', index)).toEqual([]);
    });

    it('без базы — ничего не придумывает', () => {
        expect(checkFacts('Протокол придёт за 1 день.', new FactIndex([]))).toEqual([]);
        expect(checkFacts('Протокол придёт за 1 день.', null)).toEqual([]);
    });
});

describe('formatDuration', () => {
    it('склоняет число, прилагательное и единицу', () => {
        expect(formatDuration(1, 'day', 'рабоч', 'nom')).toBe('1 рабочий день');
        expect(formatDuration(4, 'day', 'рабоч', 'nom')).toBe('4 рабочих дня');
        expect(formatDuration(4, 'day', 'рабоч', 'gen')).toBe('4 рабочих дней');
        expect(formatDuration(1, 'day', 'рабоч', 'gen')).toBe('1 рабочего дня');
        expect(formatDuration(30, 'day', 'календ', 'gen')).toBe('30 календарных дней');
        expect(formatDuration(21, 'hour', '', 'nom')).toBe('21 час');
        expect(formatDuration(2, 'hour', '', 'gen')).toBe('2 часов');
    });
});
