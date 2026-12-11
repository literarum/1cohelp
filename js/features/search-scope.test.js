import { describe, it, expect } from 'vitest';
import {
    parseSearchOperators,
    applySearchScope,
    resolveSearchScope,
    sourceGroupOf,
    loadSearchScopeSettings,
    saveSearchScopeSettings,
    isSearchScopeCustomized,
    defaultSearchScopeSettings,
    SEARCH_SOURCE_KEYS,
} from './search-scope.js';

const memoryStorage = () => {
    const m = new Map();
    return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) };
};

describe('parseSearchOperators', () => {
    it('снимает кавычки, запоминает фразу и оставляет слова для индекса', () => {
        expect(parseSearchOperators('"Договор аренды" сроки')).toEqual({
            text: 'Договор аренды сроки',
            phrases: ['договор аренды'],
            exclude: [],
        });
        expect(parseSearchOperators('«ёлка игрушка»').phrases).toEqual(['елка игрушка']);
    });
    it('исключает -слово, но не трогает коды и дефисы внутри слов', () => {
        expect(parseSearchOperators('отчёт -архив')).toEqual({
            text: 'отчёт',
            phrases: [],
            exclude: ['архив'],
        });
        expect(parseSearchOperators('ПВСО-12 1-2 кто-то').text).toBe('ПВСО-12 1-2 кто-то');
        expect(parseSearchOperators('отчёт -1').text).toBe('отчёт -1');
    });
    it('только исключения — пустой текст', () => {
        expect(parseSearchOperators('-архив').text).toBe('');
    });
});

describe('applySearchScope', () => {
    const results = [
        { type: 'section_link', title: 'Перейти в раздел' },
        { type: 'algorithm', title: 'Отчёт СЗВ', description: 'Как сдать отчёт в срок' },
        { type: 'bookmark', title: 'Архив отчётов', description: 'старое' },
        { type: 'reglament', title: 'Регламент', description: 'отчёт сдать в срок' },
        { type: 'sedoInfoItem', title: 'Код 12', description: '' },
    ];
    it('без ограничений возвращает тот же массив', () => {
        expect(applySearchScope(results, {})).toBe(results);
    });
    it('фильтрует по разделам, ссылки на разделы оставляет', () => {
        const out = applySearchScope(results, { sources: new Set(['algorithms']) });
        expect(out.map((r) => r.type)).toEqual(['section_link', 'algorithm']);
        expect(sourceGroupOf(results[4])).toBe('other');
    });
    it('точная фраза и исключения по началу слова', () => {
        expect(applySearchScope(results, { phrases: ['сдать в срок'] }).map((r) => r.type)).toEqual(
            ['reglament'],
        );
        expect(applySearchScope(results, { exclude: ['архив'] }).map((r) => r.type)).toEqual([
            'algorithm',
            'reglament',
            'sedoInfoItem',
        ]);
    });
});

describe('настройки панели', () => {
    it('по умолчанию — всё, точная фраза выключена', () => {
        const s = loadSearchScopeSettings(memoryStorage());
        expect(s).toEqual(defaultSearchScopeSettings());
        expect(isSearchScopeCustomized(s)).toBe(false);
    });
    it('сохраняет и читает, отбрасывая неизвестные разделы', () => {
        const st = memoryStorage();
        saveSearchScopeSettings(
            { sources: ['bookmarks', 'bogus'], exactPhrase: true, fields: ['title'] },
            st,
        );
        const s = loadSearchScopeSettings(st);
        expect(s).toEqual({ sources: ['bookmarks'], exactPhrase: true, fields: ['title'] });
        expect(isSearchScopeCustomized(s)).toBe(true);
    });
    it('режим «точная фраза» превращает многословный запрос во фразу', () => {
        const scope = resolveSearchScope('сдать отчёт', {
            ...defaultSearchScopeSettings(),
            exactPhrase: true,
        });
        expect(scope.phrases).toEqual(['сдать отчет']);
        expect(scope.sources.size).toBe(SEARCH_SOURCE_KEYS.length);
        expect(
            resolveSearchScope('отчёт', { ...defaultSearchScopeSettings(), exactPhrase: true })
                .phrases,
        ).toEqual([]);
    });
});
