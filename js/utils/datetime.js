'use strict';

/**
 * Даты и время — единое место разбора и показа.
 *
 * Показывать дату через toLocale*String в модулях нельзя: «Invalid Date» и 01.01.1970 вместо
 * пропуска, разные виды одной даты и «05.03» как 3 мая случались именно там. Здесь пустое или
 * непонятное значение всегда даёт запасной текст.
 */

const pad2 = (n) => String(n).padStart(2, '0');

const formats = {};
/** Intl-форматы дороги в создании — держим готовыми. */
function intl(key, options) {
    return (formats[key] ||= new Intl.DateTimeFormat('ru-RU', options));
}

const DATE = { day: '2-digit', month: '2-digit', year: 'numeric' };
const TIME = { hour: '2-digit', minute: '2-digit' };

/**
 * Значение → Date или null. Пустое, 0-подобное и непонятное — null, а не 1970 год.
 * «2026-12-13» — полночь местного времени; «13.12.2026 [ЧЧ:ММ[:СС]]» — день, месяц, год.
 * @param {unknown} value
 * @returns {Date|null}
 */
export function toDate(value) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean')
        return null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    if (typeof value === 'number') {
        const d = new Date(value);
        return value > 0 && !Number.isNaN(d.getTime()) ? d : null;
    }
    const s = String(value).trim();
    let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (m) return exact(+m[1], +m[2], +m[3]);
    m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
    if (m) return exact(+m[3], +m[2], +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
    const d = new Date(s);
    return s && !Number.isNaN(d.getTime()) ? d : null;
}

/** Дата без переноса: 31 февраля — это ошибка, а не 3 марта. */
function exact(y, m, d, h = 0, min = 0, s = 0) {
    const r = new Date(y, m - 1, d, h, min, s);
    return r.getMonth() === m - 1 && r.getDate() === d && h < 24 && min < 60 && s < 60 ? r : null;
}

/** «13.12.2026» */
export function formatDate(value, fallback = '—') {
    const d = toDate(value);
    return d ? intl('date', DATE).format(d) : fallback;
}

/** «13 декабря 2026 г.» */
export function formatDateLong(value, fallback = '—') {
    const d = toDate(value);
    return d
        ? intl('long', { day: 'numeric', month: 'long', year: 'numeric' }).format(d)
        : fallback;
}

/** «декабрь 2026» */
export function formatMonth(value, fallback = '—') {
    const d = toDate(value);
    return d
        ? intl('month', { month: 'long', year: 'numeric' }).format(d).replace(' г.', '')
        : fallback;
}

/** «13.12.2026, 09:05»; { seconds: true } — с секундами (подписи, отчёты). */
export function formatDateTime(value, fallback = '—', { seconds = false } = {}) {
    const d = toDate(value);
    if (!d) return fallback;
    return seconds
        ? intl('dts', { ...DATE, ...TIME, second: '2-digit' }).format(d)
        : intl('dt', { ...DATE, ...TIME }).format(d);
}

/** «13 дек. 2026 г., 09:05» — сроки напоминаний. */
export function formatDue(value, fallback = '—') {
    const d = toDate(value);
    return d
        ? intl('due', { day: 'numeric', month: 'short', year: 'numeric', ...TIME }).format(d)
        : fallback;
}

/** «09:05»; { seconds: true } — «09:05:07». */
export function formatTime(value, fallback = '', { seconds = false } = {}) {
    const d = toDate(value);
    if (!d) return fallback;
    return seconds
        ? intl('ts', { ...TIME, second: '2-digit' }).format(d)
        : intl('t', TIME).format(d);
}

/** «сегодня в 9:52», «вчера в 18:03», «12 мая»; пусто, если даты нет. */
export function formatWhen(value, now = Date.now()) {
    const d = toDate(value);
    if (!d) return '';
    const day = (x) => new Date(x).setHours(0, 0, 0, 0);
    const days = Math.round((day(now) - day(d)) / 86400000);
    if (days === 0 || days === 1)
        return `${days ? 'вчера' : 'сегодня'} в ${formatTime(d).replace(/^0/, '')}`;
    return d.getFullYear() === new Date(now).getFullYear()
        ? intl('dm', { day: 'numeric', month: 'long' }).format(d)
        : formatDateLong(d);
}

/** День по часам пользователя: «2026-12-13»; пусто, если даты нет. */
export function dayKey(value) {
    const d = toDate(value);
    return d ? `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` : '';
}

/** «2026-12-31» + 1 → «2027-01-01» (сдвиг по календарю, без влияния часового пояса). */
export function addDaysYmd(ymd, days) {
    const d = new Date(`${ymd}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

/** Значение для <input type="datetime-local">: «2026-12-13T09:05». */
export function toDatetimeLocal(value) {
    const d = toDate(value);
    return d ? `${dayKey(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}` : '';
}

/**
 * Метка времени для имени файла в ЛОКАЛЬНОМ времени: 2026-11-16_14-05-09.
 * toISOString() давал UTC, и имя файла «отставало» от часов пользователя.
 * @param {Date} [date]
 * @param {{ seconds?: boolean }} [opts]
 */
export function localFileTimestamp(date = new Date(), opts = {}) {
    const base = `${dayKey(date)}_${pad2(date.getHours())}-${pad2(date.getMinutes())}`;
    return opts.seconds !== false ? `${base}-${pad2(date.getSeconds())}` : base;
}
