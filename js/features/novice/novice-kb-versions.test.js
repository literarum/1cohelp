'use strict';

/**
 * История версий статей базы знаний (данные вымышленные): повторная загрузка того же файла
 * не просто заменяет статьи — изменившиеся получают новую версию с выдержкой «было → стало»,
 * источник показывает, сколько изменилось, добавилось и пропало.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map();
vi.mock('../../db/indexeddb.js', () => ({
    getFromIndexedDB: async (_s, id) => store.get(id) ?? null,
    saveToIndexedDB: async (_s, row) => {
        store.set(row.id, JSON.parse(JSON.stringify(row)));
        return row.id;
    },
}));

const { appendKb, versionArticles, changeExcerpt, KB_HISTORY, loadKb } =
    await import('./novice-kb.js');
const { kbVersionView } = await import('./novice-panel.js');

const A1 = {
    id: '101',
    title: 'Ошибка отправки отчёта',
    text: 'Проверьте сертификат. Срок действия сертификата — один год.',
};
const A2 = { title: 'Драйвер носителя', text: 'Переустановите драйвер носителя.' };
const A3 = { title: 'Требование налоговой', text: 'Ответ отправляется из раздела документов.' };

beforeEach(() => store.clear());

describe('changeExcerpt', () => {
    it('выдержка: первое пропавшее и первое новое предложение', () => {
        const x = changeExcerpt(
            'Проверьте сертификат. Срок действия сертификата — один год.',
            'Проверьте сертификат. Срок действия сертификата — 15 месяцев.',
        );
        expect(x).toEqual({
            was: 'Срок действия сертификата — один год.',
            now: 'Срок действия сертификата — 15 месяцев.',
        });
    });
});

describe('versionArticles', () => {
    it('изменённая статья — новая версия, прежняя запоминается; пропавшие считаются', () => {
        const before = [
            { ...A1, src: 'kb.json' },
            { ...A2, src: 'kb.json' },
        ];
        const after = [
            { ...A1, text: 'Проверьте сертификат. Срок действия сертификата — 15 месяцев.' },
            A3,
        ];
        const r = versionArticles(before, after, '2026-12-19T10:00:00Z', '2026-11-01T10:00:00Z');
        expect(r.stats).toEqual({ added: 1, changed: 1, unchanged: 0, removed: 1 });
        expect(r.changedTitles).toEqual(['Ошибка отправки отчёта']);
        expect(r.removedTitles).toEqual(['Драйвер носителя']);
        const v = r.articles[0];
        expect(v.changedAt).toBe('2026-12-19T10:00:00Z');
        expect(v.history).toHaveLength(1);
        expect(v.history[0]).toMatchObject({
            at: '2026-11-01T10:00:00Z',
            was: 'Срок действия сертификата — один год.',
            now: 'Срок действия сертификата — 15 месяцев.',
        });
        // Прежний текст целиком не хранится — только выдержка и отпечаток.
        expect(JSON.stringify(v.history)).not.toContain('Проверьте сертификат.');
    });

    it('без изменений история сохраняется; глубина истории ограничена', () => {
        let arts = [{ ...A1, src: 'kb.json' }];
        for (let i = 0; i < KB_HISTORY + 3; i++) {
            const next = [{ ...A1, text: `Проверьте сертификат. Версия правила ${i}.` }];
            arts = versionArticles(
                arts,
                next,
                `2026-12-${String(i + 1).padStart(2, '0')}`,
            ).articles;
        }
        expect(arts[0].history).toHaveLength(KB_HISTORY);
        const same = versionArticles(arts, [{ ...arts[0] }], '2027-01-01');
        expect(same.stats.unchanged).toBe(1);
        expect(same.articles[0].history).toEqual(arts[0].history);
        expect(same.articles[0].changedAt).toBe(arts[0].changedAt);
    });
});

describe('appendKb — повторная загрузка источника', () => {
    it('первая загрузка — версия 1, повторная — счётчики изменений и версия 2', async () => {
        const first = await appendKb('kb.json', [A1, A2]);
        expect(first.sources[0]).toMatchObject({ name: 'kb.json', version: 1, articles: 2 });
        expect(first.sources[0].changed).toBeUndefined();
        const changed = { ...A1, text: 'Проверьте сертификат. Срок — 15 месяцев.' };
        const second = await appendKb('kb.json', [changed, A2, A3]);
        expect(second.sources).toHaveLength(1);
        expect(second.sources[0]).toMatchObject({
            version: 2,
            changed: 1,
            added: 1,
            unchanged: 1,
            removed: 0,
        });
        const saved = await loadKb();
        const art = saved.articles.find((a) => a.id === '101');
        expect(art.text).toBe(changed.text);
        expect(art.history[0].was).toBe('Срок действия сертификата — один год.');
        // Другой источник версии не затрагивает.
        const other = await appendKb('other.json', [{ ...A1 }]);
        expect(other.sources.find((s) => s.name === 'other.json').version).toBe(1);
    });

    it('строка источника: версия и что изменилось (без текста статей)', () => {
        expect(kbVersionView({ version: 1 })).toBeNull();
        const el = kbVersionView({
            version: 3,
            changed: 2,
            added: 1,
            removed: 4,
            changedTitles: ['Ошибка отправки отчёта'],
        });
        expect(el.textContent).toBe('версия 3 · изменилось 2 · новых 1 · пропало из выгрузки 4');
        expect(el.getAttribute('title')).toContain('Изменились: Ошибка отправки отчёта');
        expect(kbVersionView({ version: 2 }).textContent).toBe('версия 2 · без изменений');
    });
});

describe('версия статьи в материалах помощника', () => {
    it('изменённая статья несёт дату, номер версии и выдержку «было → стало»', async () => {
        await appendKb('kb.json', [A1, A2]);
        await appendKb('kb.json', [
            { ...A1, text: 'Проверьте сертификат. Срок действия сертификата — 15 месяцев.' },
            A2,
        ]);
        const { buildKnowledge } = await import('./novice-knowledge.js?kb-versions');
        const { KB_ID } = await import('./novice-kb.js');
        const k = await buildKnowledge({
            starter: false,
            isolated: true,
            getAll: async () => [],
            getOne: async (s, id) =>
                s === 'preferences' && id === KB_ID ? store.get(id) : undefined,
        });
        const mats = [...k.byKey.values()].filter((m) => m.kind === 'kb');
        const changed = mats.find((m) => m.title === A1.title);
        expect(changed).toMatchObject({ version: 2 });
        expect(changed.previous.was).toBe('Срок действия сертификата — один год.');
        expect(mats.find((m) => m.title === A2.title).version).toBeUndefined();
    });
});
