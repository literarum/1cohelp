'use strict';

/** Чёрный список книгой Excel: лист со сводкой и лист со списком (js/services/xlsx.js). */

import { colName, excelDate } from '../services/xlsx.js';
import { formatDate } from '../utils/datetime.js';
import { pluralRu } from '../utils/plural.js';

const INK = '1F2937';
const MUTED = '6B7280';
const LINE = 'E5E7EB';
const BRAND = '5B21B6';
const LEVELS = {
    3: { name: 'Высокий', fill: 'FEE2E2', ink: '991B1B', solid: 'DC2626' },
    2: { name: 'Средний', fill: 'FEF3C7', ink: '92400E', solid: 'D97706' },
    1: { name: 'Низкий', fill: 'DCFCE7', ink: '166534', solid: '16A34A' },
};
const levelOf = (e) => (LEVELS[e.level] ? Number(e.level) : 1);
const under = { bottom: { color: LINE } };
const addedOf = (e) => excelDate(e.dateAdded || e.dateUpdated || NaN);
const chars = (s) => String(s || '').length;

const TITLE = { font: { b: true, sz: 20, color: 'FFFFFF' }, fill: BRAND, align: { indent: 1 } };
const SUBTITLE = { font: { sz: 11, color: 'DDD6FE' }, fill: BRAND, align: { indent: 1, v: 'top' } };
const SECTION = { font: { b: true, sz: 13, color: INK } };
const TH = {
    font: { b: true, sz: 10, color: 'FFFFFF' },
    fill: '374151',
    align: { wrap: true, indent: 1 },
};

/** Полоса заголовка во всю ширину листа: две строки. */
function band(title, subtitle, cols) {
    const fill = (v, s) => Array.from({ length: cols }, (_, i) => ({ v: i ? '' : v, s }));
    return [
        { h: 36, cells: fill(title, TITLE) },
        { h: 22, cells: fill(subtitle, SUBTITLE) },
    ];
}

/** Сколько строк займёт текст в столбце шириной w знаков. */
const linesIn = (text, w) =>
    String(text || '')
        .split('\n')
        .reduce((n, l) => n + Math.max(1, Math.ceil(l.length / Math.max(1, w - 2))), 0);

function listSheet(entries, appeals) {
    const name = Math.min(46, Math.max(24, ...entries.map((e) => chars(e.organizationName) + 3)));
    const phone = Math.min(26, Math.max(16, ...entries.map((e) => chars(e.phone) + 3)));
    const cols = [
        ['№', 6],
        ['Уровень', 13],
        ['Организация', name],
        ['ИНН', 17],
        ['Телефон', phone],
        ['Добавлен', 13],
        ...(appeals ? [['Обращений', 13]] : []),
        ['Примечание', 64],
    ];
    const rows = band(
        'Чёрный список',
        `${entries.length} ${pluralRu(entries.length, 'запись', 'записи', 'записей')} · сначала высокий уровень, внутри уровня — новые`,
        cols.length,
    );
    rows.push({ h: 24, cells: cols.map(([v]) => ({ v, s: TH })) });
    entries.forEach((e, i) => {
        const lv = LEVELS[levelOf(e)];
        const fill = i % 2 ? 'F9FAFB' : 'FFFFFF';
        const cell = (v, extra = {}) => ({
            v,
            s: {
                font: { sz: 11, color: INK, ...extra.font },
                fill: extra.fill || fill,
                border: under,
                align: { v: 'top', wrap: true, indent: 1, ...extra.align },
                fmt: extra.fmt,
            },
        });
        const center = { align: { h: 'center', indent: 0 } };
        rows.push({
            h: Math.min(
                400,
                Math.max(
                    22,
                    15.5 * Math.max(linesIn(e.notes, 64), linesIn(e.organizationName, name)) + 6,
                ),
            ),
            cells: [
                cell(i + 1, { ...center, font: { color: MUTED } }),
                cell(lv.name, { ...center, fill: lv.fill, font: { b: true, color: lv.ink } }),
                cell(e.organizationName || '', { font: { b: true } }),
                cell(e.inn || '', { font: { name: 'Consolas' }, fmt: '@' }),
                cell(e.phone || '', { fmt: '@' }),
                cell(addedOf(e) ?? '', { fmt: 'dd.mm.yyyy', ...center }),
                ...(appeals ? [cell(appeals.get(Number(e.id))?.count || 0, center)] : []),
                cell(e.notes || ''),
            ],
        });
    });
    const last = colName(cols.length - 1);
    return {
        name: 'Список',
        tab: LEVELS[3].solid,
        cols: cols.map(([, w]) => w),
        rows,
        merges: [`A1:${last}1`, `A2:${last}2`],
        freeze: { row: 3, col: 3 },
        filter: `A3:${last}${rows.length}`,
        titleRows: '3:3',
        landscape: true,
    };
}

function summarySheet(entries, now) {
    const cols = [3, 24, 14, 26, 14, 3];
    const blank = (h = 10) => ({ h, cells: [] });
    const text = (v, font = {}, align = {}) => ({
        v,
        s: { font: { color: INK, ...font }, border: under, align },
    });
    const right = { h: 'right' };
    const rows = band('Чёрный список', `Сводка на ${formatDate(now)}`, cols.length);
    const merges = ['A1:F1', 'A2:F2'];
    const line = (...cells) => rows.push({ h: 21, cells: [null, ...cells] });
    const section = (title) => {
        rows.push(blank(16), { h: 22, cells: [null, { v: title, s: SECTION }] });
    };
    const range = (col, from) => `${col}${from}:${col}${rows.length}`;
    const bars = [];

    rows.push(blank(14), {
        h: 44,
        cells: [
            null,
            {
                v: entries.length,
                s: { font: { b: true, sz: 30, color: BRAND }, align: { h: 'left' } },
            },
        ],
    });
    rows.push({
        h: 18,
        cells: [
            null,
            {
                v: `${pluralRu(entries.length, 'запись', 'записи', 'записей')} в списке`,
                s: { font: { color: MUTED } },
            },
        ],
    });

    section('По уровням');
    let from = rows.length + 1;
    for (const level of [3, 2, 1]) {
        const n = entries.filter((e) => levelOf(e) === level).length;
        const lv = LEVELS[level];
        line(
            {
                v: lv.name,
                s: { font: { b: true, color: lv.ink }, fill: lv.fill, align: { indent: 1 } },
            },
            text(n, { b: true }, right),
            text(n, { color: 'FFFFFF' }),
            {
                v: n / entries.length,
                s: { font: { color: MUTED }, border: under, align: right, fmt: '0%' },
            },
        );
        bars.push({ ref: `D${rows.length}`, color: lv.solid });
    }
    // Общая шкала трёх полос: каждая на своём диапазоне иначе заняла бы всю ширину.
    bars.splice(0, bars.length, { ref: range('D', from), color: '8B5CF6' });

    const months = new Map();
    for (const e of entries) {
        const d = new Date(e.dateAdded || e.dateUpdated || NaN);
        if (Number.isNaN(d.getTime())) continue;
        const key = d.getFullYear() * 12 + d.getMonth();
        months.set(key, (months.get(key) || 0) + 1);
    }
    const recent = [...months].sort((a, b) => b[0] - a[0]).slice(0, 12);
    if (recent.length) {
        section('Добавлено по месяцам');
        from = rows.length + 1;
        for (const [key, n] of recent) {
            const label = new Date(Math.floor(key / 12), key % 12, 1).toLocaleDateString('ru-RU', {
                month: 'long',
                year: 'numeric',
            });
            line(
                text(label.replace(' г.', ''), {}, { indent: 1 }),
                text(n, { b: true }, right),
                text(n, { color: 'FFFFFF' }),
                text(''),
            );
        }
        bars.push({ ref: range('D', from), color: 'A78BFA' });
    }

    rows.push(blank(16), {
        h: 22,
        cells: [
            null,
            {
                v: 'Открыть список →',
                link: "'Список'!A4",
                s: { font: { b: true, u: true, color: BRAND } },
            },
        ],
    });
    return { name: 'Сводка', tab: BRAND, cols, rows, merges, bars };
}

/** Книга для buildXlsx: порядок — уровень по убыванию, затем новые записи сверху. */
export function blacklistBook(entries, { appeals = null, now = new Date() } = {}) {
    const sorted = [...entries].sort(
        (a, b) =>
            levelOf(b) - levelOf(a) ||
            (addedOf(b) || 0) - (addedOf(a) || 0) ||
            String(a.organizationName || '').localeCompare(String(b.organizationName || ''), 'ru'),
    );
    return {
        title: 'Чёрный список',
        sheets: [summarySheet(sorted, now), listSheet(sorted, appeals)],
    };
}
