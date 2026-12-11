// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll } from 'vitest';
import { initDB, getFromIndexedDB, getAllFromIndexedDB, saveToIndexedDB } from '../db/indexeddb.js';
import {
    updateSearchIndex,
    bulkAddToSearchIndex,
    addToSearchIndex,
    isExcludedFromGlobalSearch,
    searchAll,
} from './search.js';

const RECORD = {
    id: 1,
    inn: '7701234567',
    sourceFileName: 'обращения.xlsx',
    question: 'клиент жасминов просит выгрузку',
};

describe('база клиентов не участвует в глобальном поиске', () => {
    beforeAll(async () => {
        await initDB();
    });

    it('хранилище clientAnalyticsRecords исключено, остальные — нет', () => {
        expect(isExcludedFromGlobalSearch('clientAnalyticsRecords')).toBe(true);
        expect(isExcludedFromGlobalSearch('blacklistedClients')).toBe(false);
        expect(isExcludedFromGlobalSearch('links')).toBe(false);
        expect(isExcludedFromGlobalSearch(undefined)).toBe(false);
    });

    it('запись базы клиентов не попадает в индекс ни одним путём', async () => {
        await updateSearchIndex('clientAnalyticsRecords', 1, RECORD, 'add', null);
        await bulkAddToSearchIndex('clientAnalyticsRecords', [RECORD]);
        await addToSearchIndex('жасминов', 'clientAnalyticsRecords', 1, 'text');
        const entry = await getFromIndexedDB('searchIndex', 'жасминов');
        const refs = (entry?.refs || []).filter((r) => r.store === 'clientAnalyticsRecords');
        expect(refs).toHaveLength(0);
    });

    it('старая запись индекса (до пересборки) не выдаётся, остальные находятся', async () => {
        const link = { id: 7, title: 'Жасминов регламент', link: 'https://example.org' };
        await saveToIndexedDB('clientAnalyticsRecords', RECORD);
        await saveToIndexedDB('links', link);
        await updateSearchIndex('links', 7, link, 'add', null);
        const all = await getAllFromIndexedDB('searchIndex');
        const entry = all.find((e) => e.refs?.some((r) => r.store === 'links' && r.id === '7'));
        expect(entry).toBeTruthy();
        const legacyRef = {
            type: 'clientAnalyticsRecords',
            store: 'clientAnalyticsRecords',
            id: '1',
            field: 'question',
            weight: 1,
        };
        await saveToIndexedDB('searchIndex', { ...entry, refs: [...entry.refs, legacyRef] });

        const { results } = await searchAll('жасминов');
        expect(results.some((r) => r.type === 'clientAnalyticsRecord')).toBe(false);
        expect(results.some((r) => r.type === 'link' && String(r.id) === '7')).toBe(true);
    });
});
