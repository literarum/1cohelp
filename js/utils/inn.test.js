import { describe, expect, it } from 'vitest';
import { isPhoneNotInn, isValidInn, looksLikePhone } from './inn.js';
import { findInvalidInns } from '../features/notes-inn-check.js';
import { scanRequisites } from '../features/requisites-scan.js';
import { parseTxtIntoRecords, pickPrimaryInn } from '../features/client-analytics-parse.js';
import { extractInnCandidate } from '../features/global-context-menu-shared.js';
import { maskPersonal } from '../features/novice/novice-text.js';

const inns = (t) => scanRequisites(t).filter((x) => x.kind === 'inn');

describe('телефон — не ИНН', () => {
    it('контрольная сумма', () => {
        expect(isValidInn('7707083893')).toBe(true);
        expect(isValidInn('500100732259')).toBe(true);
        expect(isValidInn('7707083894')).toBe(false);
    });

    // у 9161234567 случайно сходится контрольная сумма ИНН
    it.each([
        '9161234567',
        '9161234568',
        '9001234568',
        '4951234567',
        '375291234567',
        '89161234567',
    ])('%s — телефон', (d) => expect(looksLikePhone(d)).toBe(true));

    it.each(['7707083893', '7707083894', '9701049890', '9701234567', '9909000001', '500100732259'])(
        '%s — не телефон',
        (d) => expect(looksLikePhone(d)).toBe(false),
    );

    it.each([
        'ИНН 7707083893 89161234567',
        'ИНН 7707083893\n9161234568',
        'ИНН 7707083893 8 916 123 45 67',
        'ИНН 7707 083 893 89161234567',
        'ИНН 500100732259 +79161234567',
        'ИНН:\n89161234567',
        'ИНН 89161234567',
        'ИНН 8 916 123 45 67',
        'Телефон клиента Ивана 4951234567',
        '9161234568',
        '+375291234567',
    ])('%j не даёт ошибки в ИНН', (t) => {
        expect(findInvalidInns(t)).toEqual([]);
        expect(inns(t).filter((x) => x.status === 'error')).toEqual([]);
    });

    it('настоящая опечатка по-прежнему видна, в том числе рядом с телефоном', () => {
        expect(findInvalidInns('ИНН 7707083894 89161234567').map((x) => x.value)).toEqual([
            '7707083894',
        ]);
        expect(findInvalidInns('ИНН 9161234568')).toHaveLength(1);
        expect(findInvalidInns('ИНН 77070838931')).toHaveLength(1);
        expect(inns('7707083894')[0].status).toBe('error');
        const t = 'номер ИНН 7707083894';
        expect(isPhoneNotInn(t, t.indexOf('7'), '7707083894')).toBe(false);
    });

    it('база клиентов: телефон не становится ИНН, обращение не теряется', () => {
        expect(pickPrimaryInn('Иван 9161234568 не входит в кабинет')).toBeNull();
        const [rec, ...rest] = parseTxtIntoRecords('Иван 9161234568 не входит в кабинет', 'a.txt');
        expect(rest).toEqual([]);
        expect(rec.inn).toBe('');
        expect(rec.phones).toEqual(['79161234568']);
        expect(rec.question).toContain('не входит в кабинет');
    });

    it('меню выделения и скрытие личных данных', () => {
        expect(extractInnCandidate('9161234568')).toBe('');
        expect(extractInnCandidate('7707083893')).toBe('7707083893');
        expect(maskPersonal('звонить 9161234568, ИНН 7707083893')).toBe(
            'звонить {телефон}, ИНН 7707083893',
        );
    });
});
