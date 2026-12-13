'use strict';

/**
 * Модель журнала изменений: чистые функции без DOM (сравнение версий, «что нового с прошлого
 * раза», группировка, фильтры, поиск, текст для копирования). Данные — js/data/changelog.js.
 */

import { CHANGELOG, CHANGE_TYPES } from '../data/changelog.js';
import { smartFilterItems } from './smart-search.js';

const MONTHS_GEN = [
    'января',
    'февраля',
    'марта',
    'апреля',
    'мая',
    'июня',
    'июля',
    'августа',
    'сентября',
    'октября',
    'ноября',
    'декабря',
];
const MONTHS_NOM = [
    'Январь',
    'Февраль',
    'Март',
    'Апрель',
    'Май',
    'Июнь',
    'Июль',
    'Август',
    'Сентябрь',
    'Октябрь',
    'Ноябрь',
    'Декабрь',
];

/** '3.10.2' → [3, 10, 2]; мусор → нули. */
export function parseVersion(v) {
    const parts = String(v || '')
        .trim()
        .replace(/^v/i, '')
        .split('.')
        .map((n) => Number.parseInt(n, 10));
    return [0, 1, 2].map((i) => (Number.isFinite(parts[i]) ? parts[i] : 0));
}

/** Сравнение версий: < 0, 0, > 0 (числовое, а не строковое: 3.10 > 3.9). */
export function compareVersions(a, b) {
    const x = parseVersion(a);
    const y = parseVersion(b);
    for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
    return 0;
}

/** Масштаб выпуска по семантической версии. */
export function releaseKind(version) {
    const [, minor, patch] = parseVersion(version);
    if (patch > 0) return { id: 'patch', label: 'Исправления' };
    if (minor > 0) return { id: 'minor', label: 'Новые возможности' };
    return { id: 'major', label: 'Крупный выпуск' };
}

/** '2026-12-13' → Date в местном часовом поясе (полночь). */
export function parseDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/** '2026-12-13' → '13 декабря 2026'. */
export function formatDate(iso) {
    const d = parseDate(iso);
    return d ? `${d.getDate()} ${MONTHS_GEN[d.getMonth()]} ${d.getFullYear()}` : String(iso || '');
}

/** '2026-12-13' → '13.12.2026'. */
export function formatDateShort(iso) {
    const d = parseDate(iso);
    if (!d) return String(iso || '');
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`;
}

/** Относительная дата: «сегодня», «вчера», «3 дня назад», «2 недели назад», иначе ''. */
export function relativeDate(iso, now = new Date()) {
    const d = parseDate(iso);
    if (!d) return '';
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const days = Math.round((today.getTime() - d.getTime()) / 86400000);
    if (days < 0) return '';
    if (days === 0) return 'сегодня';
    if (days === 1) return 'вчера';
    if (days < 7) return `${days} ${plural(days, 'день', 'дня', 'дней')} назад`;
    if (days < 35) {
        const w = Math.round(days / 7);
        return `${w} ${plural(w, 'неделю', 'недели', 'недель')} назад`;
    }
    return '';
}

/** Русское склонение по числу. */
export function plural(n, one, few, many) {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    if (b === 1) return one;
    return many;
}

/**
 * Нормализованные релизы: от новых к старым, у каждого изменения — объект и ссылка на релиз.
 * @param {typeof CHANGELOG} [source]
 */
export function normalizeReleases(source = CHANGELOG) {
    const list = source.map((r, index) => {
        const release = {
            version: String(r.version),
            date: String(r.date),
            title: String(r.title || ''),
            summary: String(r.summary || ''),
            ref: r.ref ? String(r.ref) : '',
            kind: releaseKind(r.version),
            month: String(r.date).slice(0, 7),
            order: index,
            changes: [],
        };
        release.changes = (r.changes || []).map(([type, area, text], i) => ({
            id: `${release.version}#${i}`,
            type: CHANGE_TYPES[type] ? type : 'improved',
            area: String(area || 'Прочее'),
            text: String(text || ''),
            release,
        }));
        return release;
    });
    return list.sort((a, b) => compareVersions(b.version, a.version) || a.order - b.order);
}

let cached = null;
/** Релизы приложения (кэш). */
export function getReleases() {
    if (!cached) cached = normalizeReleases();
    return cached;
}

/** Текущая (последняя) версия приложения по журналу. */
export function latestRelease(releases = getReleases()) {
    return releases[0] || null;
}

/** Релизы новее lastSeen (без lastSeen — пусто). */
export function releasesSince(lastSeen, releases = getReleases()) {
    if (!lastSeen) return [];
    return releases.filter((r) => compareVersions(r.version, lastSeen) > 0);
}

/** Изменения релиза по типам в порядке CHANGE_TYPES. */
export function groupByType(changes) {
    const map = new Map();
    for (const c of changes) {
        if (!map.has(c.type)) map.set(c.type, []);
        map.get(c.type).push(c);
    }
    return [...map.entries()]
        .sort((a, b) => CHANGE_TYPES[a[0]].order - CHANGE_TYPES[b[0]].order)
        .map(([type, items]) => ({ type, meta: CHANGE_TYPES[type], items }));
}

/** Счётчики по типам и областям (по всем изменениям списка релизов). */
export function countFacets(releases) {
    const types = new Map();
    const areas = new Map();
    for (const r of releases) {
        for (const c of r.changes) {
            types.set(c.type, (types.get(c.type) || 0) + 1);
            areas.set(c.area, (areas.get(c.area) || 0) + 1);
        }
    }
    return {
        types,
        areas: new Map(
            [...areas.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ru')),
        ),
    };
}

/** Общая статистика для шапки. */
export function stats(releases = getReleases()) {
    const changes = releases.reduce((n, r) => n + r.changes.length, 0);
    const first = releases[releases.length - 1];
    return { releases: releases.length, changes, since: first ? first.date : '' };
}

/** Период: 'all' | '7' | '30' | '90' | '365' (дней от сегодня). */
export function periodStart(period, now = new Date()) {
    const days = Number(period);
    if (!Number.isFinite(days) || days <= 0) return null;
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    d.setDate(d.getDate() - days + 1);
    return d;
}

/**
 * Фильтр журнала. Возвращает релизы, в каждом — только подходящие изменения
 * (релиз без подходящих изменений не показывается; совпадение в заголовке или описании
 * релиза оставляет все его изменения, прошедшие фильтры типа и области).
 * @param {{ query?: string, types?: Set<string>|string[], area?: string, period?: string,
 *           from?: string, to?: string, now?: Date }} f
 */
export function filterReleases(releases, f = {}) {
    const types = f.types instanceof Set ? f.types : new Set(f.types || []);
    const area = f.area || '';
    const fromDate = f.from ? parseDate(f.from) : periodStart(f.period || 'all', f.now);
    const toDate = f.to ? parseDate(f.to) : null;
    const query = String(f.query || '').trim();

    const inRange = releases.filter((r) => {
        const d = parseDate(r.date);
        if (fromDate && d && d < fromDate) return false;
        if (toDate && d && d > toDate) return false;
        return true;
    });

    const passes = (c) => (!types.size || types.has(c.type)) && (!area || c.area === area);

    let matchedChanges = null;
    let matchedReleases = null;
    if (query) {
        const versionLike = /^v?\d+(\.\d+){0,2}$/i.test(query);
        if (versionLike) {
            const q = query.replace(/^v/i, '');
            matchedReleases = new Set(
                inRange.filter((r) => r.version === q || r.version.startsWith(`${q}.`)),
            );
            if (!matchedReleases.size) matchedReleases = null;
        }
        if (!matchedReleases) {
            const all = inRange.flatMap((r) => r.changes);
            const hit = smartFilterItems(
                all,
                query,
                (c) => [
                    { text: c.text, weight: 2 },
                    { text: c.area, weight: 1.5 },
                    { text: CHANGE_TYPES[c.type].label, weight: 1 },
                    { text: `${c.release.title} ${c.release.version}`, weight: 0.6 },
                ],
                { keepOrder: true },
            );
            matchedChanges = new Set(hit.items);
            const relHit = smartFilterItems(
                inRange,
                query,
                (r) => [
                    { text: r.title, weight: 2 },
                    { text: r.summary, weight: 1 },
                ],
                { keepOrder: true },
            );
            matchedReleases = new Set(relHit.items);
        }
    }

    const out = [];
    for (const r of inRange) {
        const releaseHit = matchedReleases?.has(r) ?? false;
        const changes = r.changes.filter(
            (c) => passes(c) && (!query || releaseHit || matchedChanges?.has(c)),
        );
        const releaseOnlyMatch = !changes.length && releaseHit && !types.size && !area;
        if (changes.length || releaseOnlyMatch) out.push({ release: r, changes, releaseHit });
    }
    return out;
}

/** Группировка результатов по месяцам: [{ month:'2026-12', label:'Декабрь 2026', items }]. */
export function groupByMonth(items) {
    const groups = [];
    for (const item of items) {
        const r = item.release || item;
        const last = groups[groups.length - 1];
        if (last && last.month === r.month) last.items.push(item);
        else {
            const [y, m] = r.month.split('-').map(Number);
            groups.push({ month: r.month, label: `${MONTHS_NOM[m - 1]} ${y}`, items: [item] });
        }
    }
    return groups;
}

/** Текст релиза для буфера обмена (Markdown-список). */
export function releaseToText(release, changes = release.changes) {
    const lines = [
        `## ${release.version} — ${release.title} (${formatDateShort(release.date)})`,
        '',
    ];
    if (release.summary) lines.push(release.summary, '');
    for (const g of groupByType(changes)) {
        lines.push(`**${g.meta.plural}**`);
        for (const c of g.items) lines.push(`- ${c.area}: ${c.text}`);
        lines.push('');
    }
    return lines.join('\n').trim();
}

/** Слова запроса для подсветки (без служебных операторов, от 2 букв). */
export function highlightTerms(query) {
    return String(query || '')
        .toLowerCase()
        .replace(/["«»]/g, ' ')
        .split(/\s+/)
        .filter((w) => w && !w.startsWith('-'))
        .map((w) => w.replace(/[^\p{L}\p{N}]+/gu, ''))
        .filter((w) => w.length >= 2);
}

/**
 * Разбить текст на куски для подсветки: совпадение — по началу слова, у слова отбрасывается
 * окончание (1–2 буквы), чтобы «окна» подсвечивало и «окно», и «окнами». Возвращает [{ text, hit }].
 */
export function splitHighlight(text, terms) {
    const src = String(text || '');
    if (!terms?.length) return [{ text: src, hit: false }];
    const stems = terms.map((t) => {
        if (t.length <= 3) return t;
        if (t.length === 4) return t.slice(0, 3);
        if (t.length <= 6) return t.slice(0, -1);
        return t.slice(0, Math.max(5, t.length - 2));
    });
    const esc = stems.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp(`(?<![\\p{L}\\p{N}])(${esc.join('|')})[\\p{L}\\p{N}]*`, 'giu');
    const out = [];
    let last = 0;
    for (const m of src.matchAll(re)) {
        if (m.index > last) out.push({ text: src.slice(last, m.index), hit: false });
        out.push({ text: m[0], hit: true });
        last = m.index + m[0].length;
    }
    if (last < src.length) out.push({ text: src.slice(last), hit: false });
    return out.length ? out : [{ text: src, hit: false }];
}

export { CHANGE_TYPES };
