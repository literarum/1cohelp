import { describe, it, expect } from 'vitest';
import {
    addDaysYmd,
    dayKey,
    formatDate,
    formatDateLong,
    formatDateTime,
    formatTime,
    formatWhen,
    localFileTimestamp,
    toDate,
    toDatetimeLocal,
} from './datetime.js';

const d = new Date(2026, 0, 5, 9, 7, 3);

describe('localFileTimestamp', () => {
    it('локальное время, нули дополняются', () => {
        expect(localFileTimestamp(d)).toBe('2026-01-05_09-07-03');
        expect(localFileTimestamp(d, { seconds: false })).toBe('2026-01-05_09-07');
    });
});

describe('разбор даты', () => {
    it('пустое и непонятное — null, а не 1970 год', () => {
        for (const v of [null, undefined, '', '  ', 0, false, NaN, 'завтра', new Date(NaN)])
            expect(toDate(v)).toBeNull();
    });
    it('день без времени — полночь местного времени', () => {
        const x = toDate('2026-12-13');
        expect([x.getFullYear(), x.getMonth(), x.getDate(), x.getHours()]).toEqual([
            2026, 11, 13, 0,
        ]);
    });
    it('«05.03.2026» — 5 марта, а не 3 мая', () => {
        expect(formatDate('05.03.2026')).toBe('05.03.2026');
        expect(toDate('05.03.2026 14:20').getHours()).toBe(14);
        expect(toDate('31.02.2026')).toBeNull();
        expect(toDate('2026-02-31')).toBeNull();
    });
});

describe('показ', () => {
    it('виды даты', () => {
        expect(formatDate(d)).toBe('05.01.2026');
        expect(formatDateTime(d)).toBe('05.01.2026, 09:07');
        expect(formatDateTime(d.toISOString(), '', { seconds: true })).toBe('05.01.2026, 09:07:03');
        expect(formatTime(d)).toBe('09:07');
        expect(formatDateLong(d)).toMatch(/^5 января 2026/);
        expect(toDatetimeLocal(d)).toBe('2026-01-05T09:07');
        expect(dayKey(d)).toBe('2026-01-05');
    });
    it('без даты — запасной текст', () => {
        expect(formatDate('')).toBe('—');
        expect(formatDateTime('мусор', 'не указана')).toBe('не указана');
        expect(formatDate(undefined, null)).toBeNull();
        expect(dayKey(null)).toBe('');
    });
    it('сегодня, вчера, раньше', () => {
        const now = new Date(2026, 0, 6, 1, 0).getTime();
        expect(formatWhen(now, now)).toBe('сегодня в 1:00');
        expect(formatWhen(d, now)).toBe('вчера в 9:07');
        expect(formatWhen(new Date(2026, 0, 1), now)).toBe('1 января');
        expect(formatWhen(new Date(2025, 4, 12), now)).toMatch(/^12 мая 2025/);
    });
    it('сдвиг дня через год и високосный февраль', () => {
        expect(addDaysYmd('2026-12-31', 1)).toBe('2027-01-01');
        expect(addDaysYmd('2028-03-01', -1)).toBe('2028-02-29');
    });
});
