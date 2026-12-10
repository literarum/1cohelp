import { describe, it, expect } from 'vitest';
import {
    transliterateLatinQuery,
    normalizePhoneQuery,
    joinAdjacentWordVariants,
    fuseRankedLists,
    extractRichMediaText,
    phoneDigitVariants,
} from './search-query-rewrite.js';
import { SemanticIndex } from './semantic-engine.js';
import { smartFilterItems } from './smart-search.js';

describe('транслит запроса', () => {
    it('латиница → кириллица', () => {
        expect(transliterateLatinQuery('kriptopro')).toBe('криптопро');
        expect(transliterateLatinQuery('rutoken')).toBe('рутокен');
        expect(transliterateLatinQuery('cryptopro')).toBe('криптопро');
        expect(transliterateLatinQuery('sertifikat')).toBe('сертификат');
    });
    it('не трогает кириллицу, URL и короткое', () => {
        expect(transliterateLatinQuery('криптопро')).toBe('');
        expect(transliterateLatinQuery('https://its.1c.ru')).toBe('');
        expect(transliterateLatinQuery('its.1c.ru')).toBe('');
        expect(transliterateLatinQuery('ok')).toBe('');
    });
});

describe('телефон в запросе', () => {
    it('8/+7 и разделители → 10 цифр', () => {
        expect(normalizePhoneQuery('89123456789')).toBe('9123456789');
        expect(normalizePhoneQuery('+7 (912) 345-67-89')).toBe('9123456789');
        expect(normalizePhoneQuery('912 345 67 89')).toBe('9123456789');
    });
    it('ИНН и коды ошибок не считает телефоном', () => {
        expect(normalizePhoneQuery('7701234567')).toBe('');
        expect(normalizePhoneQuery('0400300003')).toBe('');
        expect(normalizePhoneQuery('рутокен')).toBe('');
    });
    it('варианты цифр телефона в тексте записи', () => {
        const v = phoneDigitVariants('Тел.: +7 (912) 345-67-89, доб.');
        expect(v).toEqual(expect.arrayContaining(['9123456789', '79123456789', '89123456789']));
        expect(phoneDigitVariants('без цифр')).toEqual([]);
    });
});

describe('склейка слов', () => {
    it('«крипто про» → «криптопро», если такое слово известно', () => {
        const known = new Set(['криптопро']);
        expect(joinAdjacentWordVariants(['крипто', 'про', 'лицензия'], (w) => known.has(w))).toEqual([
            'криптопро лицензия',
        ]);
        expect(joinAdjacentWordVariants(['один'], () => true)).toEqual([]);
    });
});

describe('RRF', () => {
    it('элемент из двух списков выше элемента из одного', () => {
        const fused = fuseRankedLists(
            [
                { items: ['a', 'b', 'c'] },
                { items: ['c', 'd'], weight: 0.9 },
            ],
            (x) => x,
        );
        expect(fused[0].key).toBe('c');
        expect(fused.map((f) => f.key)).toEqual(expect.arrayContaining(['a', 'b', 'c', 'd']));
        expect(fused.find((f) => f.key === 'c').sources).toEqual([0, 1]);
    });
});

describe('текст из HTML, который теряется при снятии тегов', () => {
    it('figcaption, alt, title', () => {
        const t = extractRichMediaText(
            '<p>x</p><figure><img src="a.png" alt="Окно настроек СЭДО"><figcaption>Схема обмена с <b>Социальным</b> фондом</figcaption></figure><a href="#" title="Справка ИТС">y</a>',
        );
        expect(t).toContain('Схема обмена с Социальным фондом');
        expect(t).toContain('Окно настроек СЭДО');
        expect(t).toContain('Справка ИТС');
        expect(extractRichMediaText('просто текст')).toBe('');
    });
});

describe('семантический индекс: транслит и телефоны', () => {
    const idx = new SemanticIndex([
        { id: 1, fields: [{ text: 'КриптоПро CSP — лицензия', weight: 3 }, 'Серийный номер'] },
        { id: 2, fields: [{ text: 'ООО Ромашка', weight: 3 }, '+7 (912) 345-67-89'] },
        { id: 3, fields: [{ text: 'Возврат средств', weight: 3 }, 'по письму'] },
    ]);
    it('kriptopro находит КриптоПро', () => {
        expect(idx.search('kriptopro').hits[0]?.id).toBe(1);
    });
    it('телефон в любом виде находит запись', () => {
        expect(idx.search('89123456789').hits[0]?.id).toBe(2);
        expect(idx.search('912 345 67 89').hits[0]?.id).toBe(2);
    });
});

describe('умный фильтр раздела', () => {
    const items = [
        { t: 'Настройка обмена с ФСС', d: 'больничные через 1С', link: 'e1cib/app/Обработка.ОбменФСС' },
        { t: 'Возврат средств', d: 'по письму', link: 'e1cib/list/Документ.Возврат' },
    ];
    const fields = (x) => [{ text: x.t, weight: 3 }, x.d, x.link];
    it('находит по словоформе и синониму, сохраняя подстрочные совпадения', () => {
        expect(smartFilterItems(items, 'обмены', fields).items[0]).toBe(items[0]);
        expect(smartFilterItems(items, 'Обработка.Обмен', fields).items).toContain(items[0]);
        expect(smartFilterItems(items, 'e1cib', fields).items.length).toBe(2);
    });
    it('пустой запрос — исходный список', () => {
        expect(smartFilterItems(items, '  ', fields).items).toBe(items);
    });
});
