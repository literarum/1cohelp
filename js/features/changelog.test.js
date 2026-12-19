/** @vitest-environment jsdom */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { CHANGELOG, CHANGE_TYPES } from '../data/changelog.js';
import {
    compareVersions,
    releaseKind,
    normalizeReleases,
    getReleases,
    latestRelease,
    releasesSince,
    filterReleases,
    groupByMonth,
    releaseToText,
    highlightTerms,
    splitHighlight,
    formatDate,
    relativeDate,
} from './changelog-model.js';
import { highlightHtml, groupedChangesHtml } from './changelog-render.js';
import {
    decideWhatsNew,
    readWhatsNewState,
    writeWhatsNewState,
    markWhatsNewSeen,
    showWhatsNew,
    WHATS_NEW_STORAGE_KEY,
    WHATS_NEW_MODAL_ID,
} from './whats-new.js';
import { detectExistingProfile } from '../app/boot-profile.js';
import { APP_VERSION } from '../app/app-version.js';
import { openChangelog, closeChangelog, CHANGELOG_MODAL_ID } from './changelog-viewer.js';

const fakeStorage = (init = {}) => {
    const m = new Map(Object.entries(init));
    return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: (k) => m.delete(k),
        map: m,
    };
};

describe('данные журнала', () => {
    it('номер версии в настройках — последняя запись журнала', () => {
        expect(APP_VERSION).toBe(CHANGELOG[0].version);
    });

    it('версии уникальны, в SemVer и идут от новой к старой', () => {
        const versions = CHANGELOG.map((r) => r.version);
        expect(new Set(versions).size).toBe(versions.length);
        for (const v of versions) expect(v).toMatch(/^\d+\.\d+\.\d+$/);
        for (let i = 1; i < versions.length; i++) {
            expect(compareVersions(versions[i - 1], versions[i]), versions[i]).toBeGreaterThan(0);
        }
        expect(versions.at(-1)).toBe('1.0.0');
    });

    it('даты корректны и не убывают вместе с версией', () => {
        for (let i = 0; i < CHANGELOG.length; i++) {
            const r = CHANGELOG[i];
            expect(r.date, r.version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
            expect(Number.isNaN(Date.parse(r.date))).toBe(false);
            if (i > 0) expect(CHANGELOG[i - 1].date >= r.date, r.version).toBe(true);
        }
    });

    it('у каждой версии есть заголовок и изменения допустимых типов', () => {
        for (const r of CHANGELOG) {
            expect(r.title, r.version).toBeTruthy();
            expect(r.changes.length, r.version).toBeGreaterThan(0);
            for (const [type, area, text] of r.changes) {
                expect(CHANGE_TYPES[type], `${r.version}: ${type}`).toBeTruthy();
                expect(area, r.version).toBeTruthy();
                expect(text, r.version).toBeTruthy();
            }
        }
    });

    it('каждый датированный раздел CHANGES.md записан в журнал (новая доработка без записи не пройдёт)', () => {
        const md = readFileSync('CHANGES.md', 'utf8');
        const heads = [...md.matchAll(/^#{2,3}\s+(.+?)\s+\((\d{4}-\d{2}-\d{2})[^)]*\)\s*$/gm)];
        expect(heads.length).toBeGreaterThan(40);
        const byRef = new Map(CHANGELOG.filter((r) => r.ref).map((r) => [r.ref, r]));
        for (const [, title, date] of heads) {
            const rel = byRef.get(title);
            expect(rel, `Нет версии в js/data/changelog.js для «${title}»`).toBeTruthy();
            expect(rel.date, title).toBe(date);
        }
        const titles = new Set(heads.map((h) => h[1]));
        for (const r of CHANGELOG) if (r.ref) expect(titles.has(r.ref), r.ref).toBe(true);
    });
});

describe('модель журнала', () => {
    it('сравнивает версии численно и определяет тип релиза', () => {
        expect(compareVersions('3.10.0', '3.9.2')).toBeGreaterThan(0);
        expect(compareVersions('3.9', '3.9.0')).toBe(0);
        expect(compareVersions('2.0.0', '10.0.0')).toBeLessThan(0);
        expect(releaseKind('4.0.0').id).toBe('major');
        expect(releaseKind('3.14.0').id).toBe('minor');
        expect(releaseKind('3.11.1').id).toBe('patch');
    });

    it('releasesSince возвращает только пропущенные версии', () => {
        const rel = getReleases();
        const latest = latestRelease(rel);
        expect(latest.version).toBe(CHANGELOG[0].version);
        expect(releasesSince(latest.version, rel)).toEqual([]);
        const since = releasesSince('3.12.0', rel).map((r) => r.version);
        expect(since).toContain('3.13.0');
        expect(since).not.toContain('3.12.0');
        expect(since[0]).toBe(latest.version);
    });

    it('фильтрует по номеру версии, типу, разделу и периоду', () => {
        const rel = getReleases();
        const byVersion = filterReleases(rel, { query: '3.10' });
        expect(byVersion.length).toBeGreaterThan(1);
        expect(byVersion.every((x) => x.release.version.startsWith('3.10.'))).toBe(true);

        const fixed = filterReleases(rel, { types: ['fixed'] });
        expect(fixed.length).toBeGreaterThan(0);
        expect(fixed.every((x) => x.changes.every((c) => c.type === 'fixed'))).toBe(true);

        const area = rel[0].changes[0].area;
        const byArea = filterReleases(rel, { area });
        expect(byArea.every((x) => x.changes.every((c) => c.area === area))).toBe(true);

        const now = new Date(`${rel[0].date}T12:00:00`);
        const week = filterReleases(rel, { period: '7', now });
        expect(week.length).toBeGreaterThan(0);
        expect(week.length).toBeLessThan(rel.length);
        expect(filterReleases(rel, {}).length).toBe(rel.length);
    });

    it('текстовый поиск находит изменения по смыслу', () => {
        const rel = getReleases();
        const res = filterReleases(rel, { query: 'журнал изменений' });
        expect(res.some((x) => x.release.version === '4.0.0')).toBe(true);
        expect(filterReleases(rel, { query: 'zzqqxxnotfound' })).toEqual([]);
    });

    it('группирует по месяцам и форматирует даты', () => {
        const groups = groupByMonth(filterReleases(getReleases(), {}));
        expect(groups[0].label).toBe('Декабрь 2026');
        expect(groups.at(-1).label).toBe('Октябрь 2026');
        expect(formatDate('2026-12-13')).toBe('13 декабря 2026');
        expect(relativeDate('2026-12-13', new Date('2026-12-13T10:00:00'))).toBe('сегодня');
        expect(relativeDate('2026-12-12', new Date('2026-12-13T10:00:00'))).toBe('вчера');
    });

    it('releaseToText даёт Markdown со всеми группами', () => {
        const [rel] = normalizeReleases([
            {
                version: '9.1.0',
                date: '2027-01-01',
                title: 'Тест',
                summary: 'Кратко',
                changes: [
                    ['new', 'Поиск', 'Новый фильтр'],
                    ['fixed', 'Окна', 'Окно не прыгает'],
                ],
            },
        ]);
        const text = releaseToText(rel);
        expect(text).toContain('## 9.1.0 — Тест');
        expect(text).toContain('- Поиск: Новый фильтр');
        expect(text).toContain('- Окна: Окно не прыгает');
        expect(text.indexOf('Новый фильтр')).toBeLessThan(text.indexOf('Окно не прыгает'));
    });

    it('подсветка учитывает словоформы и экранирует HTML', () => {
        expect(highlightTerms('окна -тест "поиск" a')).toEqual(['окна', 'поиск']);
        const parts = splitHighlight('Окно и окнами', ['окна']);
        expect(parts.filter((p) => p.hit).map((p) => p.text)).toEqual(['Окно', 'окнами']);
        const html = highlightHtml('<b>окна</b>', ['окна']);
        expect(html).toContain('&lt;b&gt;');
        expect(html).toContain('<mark class="cl-mark">окна</mark>');
    });

    it('groupedChangesHtml ограничивает число показанных пунктов', () => {
        const rel = getReleases().find((r) => r.changes.length > 3);
        const { html, hidden } = groupedChangesHtml(rel.changes, { limit: 2 });
        expect((html.match(/class="cl-change"/g) || []).length).toBe(2);
        expect(hidden).toBe(rel.changes.length - 2);
    });
});

describe('решение «Что нового»', () => {
    const releases = getReleases();
    const latest = releases[0].version;

    it('новая установка — ничего не показывать, но запомнить версию', () => {
        const d = decideWhatsNew({ state: {}, releases, existingProfile: false });
        expect(d).toMatchObject({ show: false, markSeen: latest, reason: 'fresh-install' });
    });
    it('существующий профиль без состояния видит последнюю версию', () => {
        const d = decideWhatsNew({ state: {}, releases, existingProfile: true });
        expect(d.show).toBe(true);
        expect(d.releases.map((r) => r.version)).toEqual([latest]);
    });
    it('после обновления показываются все пропущенные версии', () => {
        const d = decideWhatsNew({
            state: { lastSeen: '3.12.0' },
            releases,
            existingProfile: true,
        });
        expect(d.reason).toBe('update');
        expect(d.releases.length).toBe(releasesSince('3.12.0', releases).length);
        expect(d.releases.length).toBeGreaterThan(1);
    });
    it('актуальная версия и отключённое окно', () => {
        expect(decideWhatsNew({ state: { lastSeen: latest }, releases }).reason).toBe('up-to-date');
        const off = decideWhatsNew({ state: { lastSeen: '3.0.0', enabled: false }, releases });
        expect(off).toMatchObject({ show: false, reason: 'disabled', markSeen: latest });
    });
    it('пустой журнал', () => {
        expect(decideWhatsNew({ state: {}, releases: [] }).reason).toBe('empty');
    });
});

describe('состояние и профиль', () => {
    beforeEach(() => localStorage.clear());

    it('читает и пишет состояние, переживает мусор', () => {
        const s = fakeStorage({ [WHATS_NEW_STORAGE_KEY]: '{oops' });
        expect(readWhatsNewState(s)).toEqual({});
        writeWhatsNewState({ lastSeen: '3.0.0' }, s);
        expect(readWhatsNewState(s).lastSeen).toBe('3.0.0');
    });

    it('markWhatsNewSeen не откатывает версию назад и ведёт историю', () => {
        markWhatsNewSeen('3.5.0');
        markWhatsNewSeen('3.4.0');
        let st = JSON.parse(localStorage.getItem(WHATS_NEW_STORAGE_KEY));
        expect(st.lastSeen).toBe('3.5.0');
        markWhatsNewSeen('4.0.0');
        st = JSON.parse(localStorage.getItem(WHATS_NEW_STORAGE_KEY));
        expect(st.lastSeen).toBe('4.0.0');
        expect(st.history).toEqual(['3.5.0', '4.0.0']);
        expect(st.seenAt).toBeTruthy();
    });

    it('профиль определяется по ключам приложения', () => {
        expect(detectExistingProfile(fakeStorage())).toBe(false);
        expect(detectExistingProfile(fakeStorage({ viewPreferences: '{}' }))).toBe(true);
        expect(detectExistingProfile(null)).toBe(false);
        expect(
            detectExistingProfile({
                getItem() {
                    throw new Error('denied');
                },
            }),
        ).toBe(false);
    });
});

describe('окна', () => {
    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('окно «Что нового» показывает сводку версии и кнопки', () => {
        const rel = releasesSince('3.12.0', getReleases());
        showWhatsNew(rel);
        const modal = document.getElementById(WHATS_NEW_MODAL_ID);
        expect(modal).toBeTruthy();
        // Обычное окно оконного менеджера: не исключено из него, шапка — первый ребёнок карточки.
        expect(modal.hasAttribute('data-mw-off')).toBe(false);
        const card = modal.querySelector('.wn-panel');
        expect(card?.firstElementChild?.classList.contains('wn-head')).toBe(true);
        expect(card?.querySelector('.wn-head .cl-version')?.textContent).toContain(rel[0].version);
        expect(modal.textContent).toContain(rel[0].version);
        expect(modal.querySelector('[data-wn-action="ok"]')).toBeTruthy();
        expect(modal.querySelector('[data-wn-action="log"]')).toBeTruthy();
        expect(modal.querySelectorAll('.wn-earlier [data-open-version]').length).toBe(
            rel.length - 1,
        );
        expect(modal.querySelectorAll('.cl-change').length).toBeLessThanOrEqual(7);
    });

    it('журнал открывается со всей историей, поиском и фильтрами', async () => {
        openChangelog();
        const modal = document.getElementById(CHANGELOG_MODAL_ID);
        expect(modal).toBeTruthy();
        expect(modal.getAttribute('role')).toBe('dialog');
        expect(modal.querySelector('#changelogSearch')).toBeTruthy();
        expect(modal.querySelectorAll('.cl-chip[data-type]').length).toBeGreaterThan(3);
        expect(modal.querySelectorAll('.cl-release').length).toBe(CHANGELOG.length);
        expect(modal.querySelector('#cl-v-1-0-0')).toBeTruthy();
        expect(modal.querySelectorAll('[data-goto]').length).toBe(CHANGELOG.length);

        const search = modal.querySelector('#changelogSearch');
        search.value = '3.10';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 250));
        const shown = [...modal.querySelectorAll('.cl-release')].map((el) => el.id);
        expect(shown.length).toBeGreaterThan(0);
        expect(shown.every((id) => id.startsWith('cl-v-3-10-'))).toBe(true);
        expect(modal.querySelector('#changelogReset').hidden).toBe(false);

        modal.querySelector('#changelogReset').click();
        expect(modal.querySelectorAll('.cl-release').length).toBe(CHANGELOG.length);
        closeChangelog();
    });
});
