import { describe, it, expect } from 'vitest';
import {
    buildData,
    buildErrors,
    buildOverview,
    buildSettings,
    describePwa,
    formatBytes,
    formatUptime,
    groupErrorEntries,
} from './engineering-cockpit-dashboard.js';

const mount = (nodes) => {
    const box = document.createElement('div');
    box.append(...nodes.filter(Boolean));
    return box;
};

describe('инженерный режим: экраны', () => {
    it('объёмы и время — человеческим языком', () => {
        expect(formatBytes(512)).toBe('512 Б');
        expect(formatBytes(2048)).toBe('2.0 КБ');
        expect(formatBytes(-1)).toBe('—');
        expect(formatBytes(NaN)).toBe('—');
        expect(formatUptime(9000)).toBe('9 с');
        expect(formatUptime(125000)).toBe('2 мин');
        expect(formatUptime(3 * 3600000 + 60000)).toBe('3 ч 1 мин');
    });

    it('работа без интернета', () => {
        expect(describePwa({ supported: false }).tone).toBe('warn');
        expect(
            describePwa({ supported: true, registration: { active: { state: 'activated' } } }),
        ).toEqual({ text: 'Готова', tone: 'ok' });
        expect(describePwa({ error: 'x' }).tone).toBe('bad');
        expect(describePwa(null).tone).toBe('bad');
    });

    it('обзор: вывод зависит от ошибок и чтения базы', () => {
        const o = { app: { online: true }, performance: { now: 125000, memory: 'n/a' } };
        const good = mount(buildOverview(o, { dbRows: [{ store: 'a', status: 'ok', count: 3 }] }));
        expect(good.querySelector('.nvl-hero--ok').textContent).toContain('Всё в порядке');
        const bad = mount(
            buildOverview(
                { ...o, app: { online: false } },
                { dbRows: [{ store: 'b', status: 'error' }], errorKinds: 2 },
            ),
        );
        const hero = bad.querySelector('.nvl-hero--warn').textContent;
        expect(hero).toContain('2\u00a0ошибки'.replace('\u00a0', ' '));
        expect(hero).toContain('1 раздел базы');
        expect(bad.textContent).toContain('Нет связи');
        expect(buildOverview(null)).toEqual([]);
        expect(() => buildOverview({})).not.toThrow();
    });

    it('данные: понятные названия, по убыванию, пустые свёрнуты, сбои сверху', () => {
        const el = mount(
            buildData([
                { store: '<b>x</b>', status: 'ok', count: 1 },
                { store: 'bookmarks', status: 'ok', count: 10 },
                { store: 'reminders', status: 'ok', count: 0 },
                { store: 'links', status: 'error', error: 'boom' },
            ]),
        );
        expect(el.querySelector('b b')).toBeNull();
        const text = el.textContent;
        expect(text.indexOf('boom')).toBeLessThan(text.indexOf('Закладки'));
        expect(text.indexOf('Закладки')).toBeLessThan(text.indexOf('<b>x</b>'));
        expect(el.querySelector('details .nvl-details').textContent).toBe('Напоминания');
    });

    it('ошибки: одно событие в двух буферах считается один раз, последние сверху', () => {
        const same = { source: 'net', message: 'fail\nstack' };
        const g = groupErrorEntries(
            [
                { ...same, tsIso: '2026-01-01T10:00:00Z' },
                { ...same, tsIso: '2026-01-01T10:05:00Z' },
            ],
            [
                { ...same, ts: '2026-01-01T10:00:00Z' },
                { ...same, ts: '2026-01-01T10:05:00Z' },
                { ts: '2026-01-01T09:00:00Z', source: 'ui', message: 'oops' },
            ],
        );
        expect(g.map((x) => [x.message, x.count])).toEqual([
            ['fail', 2],
            ['oops', 1],
        ]);
        expect(g[0].lastTs).toBe('2026-01-01T10:05:00Z');
        expect(groupErrorEntries(null, undefined)).toEqual([]);
        const el = mount(buildErrors(groupErrorEntries([{ source: '<i>', message: '<script>' }])));
        expect(el.querySelector('script')).toBeNull();
        expect(mount(buildErrors([])).textContent).toContain('Ошибок нет');
    });

    it('настройки: названия и значения словами, вложенные объекты пропускаются', () => {
        const el = mount(
            buildSettings({
                currentSection: 'main',
                dbAvailable: true,
                userPreferences: { theme: 'dark', nested: { a: 1 }, staticHeader: true, zz: 3 },
            }),
        );
        expect(el.textContent).toContain('Тематёмная');
        expect(el.textContent).toContain('Закреплённая шапкада');
        expect(el.textContent).not.toContain('nested');
        expect(el.querySelector('details').textContent).toContain('zz');
        expect(buildSettings(null)).toEqual([]);
    });
});
