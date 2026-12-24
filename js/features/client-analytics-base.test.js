import { describe, expect, it } from 'vitest';
import {
    computeInsights,
    displayQuestion,
    excludeCopies,
    needsUploadDates,
} from './client-analytics-insights.js';
import { createClientCard, readableQuestion } from './client-analytics.js';
import { dateFromFileName } from './client-analytics-parse.js';

let nextId = 1;
const rec = (over = {}) => ({
    id: nextId++,
    inn: '7707083893',
    phones: [],
    emails: [],
    question: 'не уходит отчёт в налоговую',
    sourceFileId: 1,
    uploadedAt: '2026-09-18T10:00:00.000Z',
    ...over,
});
const dated = (appealDate, over = {}) => rec({ appealDate, appealDateSource: 'file-name', ...over });

describe('копии повторно загруженных файлов', () => {
    it('то же обращение из другого файла не считается вторым', () => {
        const a = dated('2026-04-06');
        const b = dated('2026-04-06', { sourceFileId: 2, question: 'Не уходит отчёт в налоговую!' });
        const { list, copies } = excludeCopies([a, b]);
        expect(list.map((r) => r.id)).toEqual([a.id]);
        expect(copies.get(a.id)).toEqual([b.id]);
    });
    it('повтор в том же файле, в другой день или без реквизитов — самостоятельное обращение', () => {
        const rows = [
            dated('2026-04-06'),
            dated('2026-04-06'),
            dated('2026-04-07', { sourceFileId: 2 }),
            dated('2026-04-06', { inn: '', sourceFileId: 3 }),
            dated('2026-04-06', { inn: '', sourceFileId: 4 }),
        ];
        expect(excludeCopies(rows).list).toHaveLength(5);
    });
});

describe('даты обращений', () => {
    const stream = () =>
        Array.from({ length: 200 }, (_, i) =>
            dated(new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), { inn: '' }),
        );
    it('дата загрузки не создаёт ложный пиковый день, но записи остаются в общем числе', () => {
        const I = computeInsights([...stream(), ...Array.from({ length: 90 }, () => rec({ inn: '' }))]);
        expect(I.overview.records).toBe(290);
        expect(I.overview.to).toBe('2026-07-19');
        expect(I.time.daily.reduce((s, d) => s + d.count, 0)).toBe(200);
    });
    it('если своих дат почти нет, динамика строится по датам загрузки', () => {
        const rows = [rec(), rec(), rec()];
        expect(needsUploadDates(rows)).toBe(true);
        expect(computeInsights(rows).overview.from).toBe('2026-09-18');
    });
    it('одиночная старая дата не растягивает период на годы', () => {
        const I = computeInsights([dated('2010-01-08', { inn: '' }), ...stream()]);
        expect(I.overview.from).toBe('2026-01-01');
        expect(I.overview.early).toBe(1);
    });
    it('день без нуля в имени файла понимается', () => {
        expect(dateFromFileName('Обращения_2026-03-1.txt')).toBe('2026-03-01');
        expect(dateFromFileName('Обращения_2026-03-12.txt')).toBe('2026-03-12');
    });
});

describe('повторяющиеся вопросы', () => {
    it('список, скопированный в записи одного дня, не обгоняет вопрос из разных дней', () => {
        const copied = Array.from({ length: 20 }, () => dated('2026-04-17', { inn: '', question: 'как запросить акт сверки в налоговой' }));
        const real = [1, 2, 3, 4].map((d) => dated(`2026-04-0${d}`, { inn: '', question: 'не поступают входящие запросы' }));
        const [top, next] = computeInsights([...copied, ...real]).duplicates.templates;
        expect([top.count, top.days]).toEqual([4, 4]);
        expect([next.count, next.days]).toEqual([20, 1]);
    });
});

describe('карточка клиента', () => {
    it('текст показывается без номера пункта и приписанных реквизитов', () => {
        expect(displayQuestion('12. Как запросить акт сверки? ИНН: 7707083893')).toBe('Как запросить акт сверки?');
    });
    it('одни реквизиты и нечитаемый текст — не вопрос', () => {
        expect(readableQuestion({ question: '7707083893 кпп 770701001' }).text).toBe('');
        expect(readableQuestion({ question: '\uFFFD\uFFFD\uFFFD отчёт' })).toEqual({ text: '', broken: true });
    });
    it('пустых полей нет, а вопрос берётся из последнего обращения, где он записан', () => {
        const el = createClientCard([dated('2026-05-02', { question: '15666' }), dated('2026-05-01')], {
            innKey: '7707083893',
            viewMode: 'cards',
        });
        expect(el.textContent).toContain('не уходит отчёт в налоговую');
        expect(el.textContent).toContain('2 обращения');
        expect(el.textContent).not.toMatch(/Тел|E-mail|—\s*$/m);
        expect(el.querySelector('.ca-client-contacts')).toBeNull();
        expect(el.dataset.innKey).toBe('7707083893');
    });
    it('найденный по телефону отмечен, но без ссылки на запись списка', () => {
        const el = createClientCard([dated('2026-05-01', { inn: '' })], { viewMode: 'list', level: 2, via: 'phone' });
        expect(el.dataset.blacklistLevel).toBe('2');
        expect(el.querySelector('[data-action="open-blacklist-by-inn"]')).toBeNull();
        expect(el.querySelector('.delete-ca-record')).not.toBeNull();
    });
});
