import { describe, it, expect } from 'vitest';
import { periodDelta, plainInsights, suggestedActions } from './client-analytics-dashboard.js';
import { compactContactsHtml } from './client-analytics.js';

function rec(id, ymd) {
    return { id, inn: '7707083893', question: 'вопрос', appealDate: ymd, appealDateSource: 'text' };
}

function days(from, n, perDay) {
    const out = [];
    let id = 1;
    const d = new Date(`${from}T00:00:00Z`);
    for (let i = 0; i < n; i++) {
        const ymd = d.toISOString().slice(0, 10);
        for (let k = 0; k < perDay(i); k++) out.push(rec(id++, ymd));
        d.setUTCDate(d.getUTCDate() + 1);
    }
    return out;
}

describe('periodDelta', () => {
    const all = days('2026-01-01', 60, (i) => (i < 30 ? 1 : 2));
    const ov = { from: '2026-01-01', to: '2026-03-01' };
    it('«всё время»: последние 30 дней против предыдущих 30', () => {
        const d = periodDelta(all, { period: 'all', query: '', frog: 'all' }, ov);
        expect(d.days).toBe(30);
        expect(d.cur).toBe(60);
        expect(d.prev).toBe(30);
    });
    it('«7 дней»: сравнение с предыдущими 7 днями', () => {
        const d = periodDelta(all, { period: '7', query: '', frog: 'all' }, ov);
        expect(d.days).toBe(7);
        expect(d.cur).toBe(14);
        expect(d.prev).toBe(14);
    });
    it('свой диапазон с перепутанными датами не сравнивается', () => {
        expect(periodDelta(all, { period: 'custom', from: '2026-02-10', to: '2026-02-01', query: '', frog: 'all' }, ov)).toBeNull();
    });
    it('данных меньше чем на два окна — сравнения нет', () => {
        expect(periodDelta(all, { period: 'all', query: '', frog: 'all' }, { from: '2026-02-20', to: '2026-03-01' })).toBeNull();
    });
});

function fakeInsights(over = {}) {
    return {
        overview: { records: 100, clients: 10, dateReliable: 1, repeatRate: 0.5, repeatClients: 5, noInn: 0, perActiveDay: { median: 3, max: 9 } },
        time: { insufficient: false, trend: { trend: 'рост', p: 0.001 }, anomalies: [{ date: '2026-01-05', count: 20, z: 5 }], deadlineEffect: null, dips: [] },
        fcr: { insufficient: false, w7: { fcr: 0.4 }, topics: [{ id: 'eds', label: 'ЭП', fcr: 0.3, repeats: 12, n: 40 }] },
        topics: { list: [{ id: 'eds', label: 'ЭП', count: 40, significant: true, deltaPp: 5 }] },
        quality: { checks: [] },
        frogs: { insufficient: true },
        duplicates: { templates: [{ text: 'Как продлить сертификат?', count: 9, clients: 4 }] },
        clients: { total: 10, top: [{ inn: '7707083893', count: 12, topics: ['ЭП'] }] },
        ...over,
    };
}

describe('выводы обычным языком', () => {
    it('без p-значений и названий тестов, не больше пяти', () => {
        const list = plainInsights(fakeInsights());
        expect(list.length).toBeGreaterThan(0);
        expect(list.length).toBeLessThanOrEqual(5);
        for (const x of list) {
            expect(x.text).not.toMatch(/p\s*[=<]|Манна|Кендалла|z =|Джини/);
        }
        expect(list.some((x) => /больше/.test(x.text))).toBe(true);
    });
    it('тема «без темы» не превращается в ссылку на несуществующую тему', () => {
        const I = fakeInsights({ fcr: { insufficient: false, w7: { fcr: 0.4 }, topics: [{ id: '__none', label: 'Без темы', fcr: 0.2, repeats: 5, n: 10 }] } });
        const row = plainInsights(I).find((x) => /Без темы/.test(x.text));
        expect(row.drill).toBe('');
    });
    it('действия: шаблон ответа, разбор темы, звонок клиенту', () => {
        const acts = suggestedActions(fakeInsights());
        expect(acts.map((a) => a.title)).toEqual(expect.arrayContaining(['Подготовить шаблон ответа', 'Связаться с самым активным клиентом']));
        expect(acts.length).toBeLessThanOrEqual(4);
    });
});

describe('compactContactsHtml', () => {
    it('показывает первые три и счётчик остальных', () => {
        const html = compactContactsHtml(['1', '2', '3', '4', '5']);
        expect(html).toContain('1, 2, 3');
        expect(html).toContain('и ещё 2');
        expect(html).toContain('title="1, 2, 3, 4, 5"');
    });
    it('пустой список — прочерк, экранирование', () => {
        expect(compactContactsHtml([])).toBe('—');
        expect(compactContactsHtml(['<b>'])).toBe('&lt;b&gt;');
    });
});
