import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildXlsx, colName, excelDate } from './xlsx.js';
import { blacklistBook } from '../features/blacklist-excel.js';

const module = { exports: {} };
new Function('module', 'exports', readFileSync('vendor/xlsx/0.20.3/xlsx.full.min.js', 'utf8'))(
    module,
    module.exports,
);
const XLSX = module.exports;
const read = (book) =>
    XLSX.read(buildXlsx(book), { type: 'array', cellStyles: true, cellDates: true });

describe('книга Excel', () => {
    it('имена столбцов и даты', () => {
        expect([0, 25, 26, 701, 702].map(colName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']);
        expect(excelDate(new Date(2026, 0, 1))).toBe(46023);
        expect(excelDate('не дата')).toBeNull();
    });

    it('чёрный список: порядок, текст без формул, даты датами, фильтр и ширины', () => {
        const entries = [
            {
                id: 1,
                organizationName: '=HYPERLINK("x")',
                inn: '0123456789',
                phone: '+7 900',
                level: 1,
                dateAdded: '2026-02-03T10:00:00',
                notes: 'строка\nвторая \u0001 <b>',
            },
            {
                id: 2,
                organizationName: 'ООО «Пример»',
                inn: '7700000000',
                level: 3,
                dateAdded: '2025-12-31T10:00:00',
                notes: '',
            },
        ];
        const wb = read(blacklistBook(entries, { appeals: new Map([[2, { count: 5 }]]) }));
        expect(wb.SheetNames).toEqual(['Сводка', 'Список']);
        const ws = wb.Sheets['Список'];
        expect(ws.C4.v).toBe('ООО «Пример»');
        expect(ws.B4.v).toBe('Высокий');
        expect(ws.G4.v).toBe(5);
        expect(ws.C5).toMatchObject({ t: 's', v: '=HYPERLINK("x")' });
        expect(ws.C5.f).toBeUndefined();
        expect(ws.D5.v).toBe('0123456789');
        expect(ws.F5.t).toBe('d');
        expect(ws.H5.v).toBe('строка\nвторая  <b>');
        expect(ws['!autofilter'].ref).toBe('A3:H5');
        expect(wb.Sheets['Сводка'].B4.v).toBe(2);
    });

    it('без базы клиентов столбца «Обращений» нет', () => {
        const wb = read(blacklistBook([{ id: 1, organizationName: 'А' }]));
        expect(wb.Sheets['Список'].G3.v).toBe('Примечание');
    });
});
