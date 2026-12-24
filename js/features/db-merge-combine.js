'use strict';

/**
 * Объединение двух версий одной записи без потерь.
 *
 * Когда одна и та же запись есть и в вашей базе, и в файле, выбирать «моя» или «из файла»
 * значит потерять половину. Здесь две версии складываются: пустое заполняется, списки
 * объединяются, более полный текст заменяет сокращённый. Если тексты действительно разные,
 * функция возвращает null — тогда слияние сохраняет обе записи.
 *
 * Модуль не читает базу и DOM: только данные на входе и данные на выходе.
 */

import { contentKey, factKey } from './novice/novice-text.js';
import { changeExcerpt } from './novice/novice-kb.js';
import { reconcileTrainingProgress } from './training-store.js';
import { buildArchiveRecord } from './appeal-archive.js';

/** Служебные записи: описывают состояние этой копии приложения и в другой базе не нужны. */
export const TECHNICAL_PREF_IDS = Object.freeze(
    new Set([
        'searchIndexStatus',
        'seedFlags',
        'schemaVersion',
        'extLinksCategoryMigrationDone_v1',
        'autoBackup',
        'employeeExtension',
    ]),
);

/** Внешний вид и расположение элементов: личное для каждого рабочего места. */
export const LOOK_PREF_IDS = Object.freeze(
    new Set([
        'uiSettings',
        'userGlobalPreferences',
        'viewPreferences',
        'customBackgroundImage',
        'myLooks',
        'clientAnalyticsOrgView',
        'mainAlgoCollapsedState_v1',
        'mainAlgoHeadersOnly_v1',
        'mainAlgoDensity_v1',
        'mainAlgoHeadersExpanded_v1',
        'mainAlgoGroupsOpen_v1',
    ]),
);

/** @returns {'technical'|'look'|'data'} вид записи хранилища preferences */
export function preferenceKind(id) {
    if (TECHNICAL_PREF_IDS.has(id)) return 'technical';
    return LOOK_PREF_IDS.has(id) ? 'look' : 'data';
}

const isEmpty = (v) =>
    v === undefined ||
    v === null ||
    (typeof v === 'string' && !v.trim()) ||
    (Array.isArray(v) && !v.length) ||
    (typeof v === 'object' &&
        !Array.isArray(v) &&
        Object.getPrototypeOf(v) === Object.prototype &&
        !Object.keys(v).length);

const canon = (v) => {
    if (Array.isArray(v)) return v.map(canon);
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
        const out = {};
        for (const k of Object.keys(v).sort()) out[k] = canon(v[k]);
        return out;
    }
    return v;
};
const keyOf = (v) => JSON.stringify(canon(v));
const same = (a, b) => keyOf(a) === keyOf(b);
const time = (v) => (typeof v === 'number' ? v : Date.parse(v || '') || 0);
const later = (a, b) => (time(b) > time(a) ? b : a);
const earlier = (a, b) => (isEmpty(a) ? b : isEmpty(b) ? a : time(b) < time(a) ? b : a);

/** Текст без номеров снимков и записей и без лишних пробелов — для проверки «одно входит в другое». */
const flat = (s) =>
    String(s ?? '')
        .replace(/(\sdata-shot=")\d+(")/g, '$1#$2')
        .replace(/(#app\/[A-Za-z_]+\/[^/?#\s"'<>()]+\/)[^/?#\s"'<>()]+/g, '$1#')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();

/** Более полный из двух текстов или null, если тексты разные. */
function fullerText(a, b) {
    const x = flat(a);
    const y = flat(b);
    if (x === y || x.includes(y)) return 'a';
    return y.includes(x) ? 'b' : null;
}

/** Две заметки подряд: повторы строк не дублируются. */
export function joinNotes(a, b) {
    const which = fullerText(a, b);
    if (which) return which === 'a' ? a : b;
    const seen = new Set(
        String(a)
            .split('\n')
            .map((l) => flat(l))
            .filter(Boolean),
    );
    const extra = String(b)
        .split('\n')
        .filter((l) => flat(l) && !seen.has(flat(l)));
    return extra.length ? `${String(a).trimEnd()}\n${extra.join('\n')}` : a;
}

/** Объединить два списка объектов по ключу; совпавшие складывает pick(a, b). */
export function unionBy(a, b, key, pick = (x) => x) {
    const map = new Map();
    for (const x of Array.isArray(a) ? a : []) {
        const k = key(x);
        map.set(k, map.has(k) ? pick(map.get(k), x) : x);
    }
    for (const x of Array.isArray(b) ? b : []) {
        const k = key(x);
        map.set(k, map.has(k) ? pick(map.get(k), x) : x);
    }
    return [...map.values()];
}

const maxField = (field) => (x, y) => ({
    ...y,
    ...x,
    [field]: Math.max(Number(x[field]) || 0, Number(y[field]) || 0),
});

// ---------------------------------------------------------------------------
// Настройки-данные (хранилище preferences)
// ---------------------------------------------------------------------------

/** Память помощника о переписках. */
function combineDialogs(a, b) {
    const dropped = {};
    for (const k of new Set([...Object.keys(a.dropped || {}), ...Object.keys(b.dropped || {})]))
        dropped[k] = Math.max(a.dropped?.[k] || 0, b.dropped?.[k] || 0);
    const out = {
        ...b,
        ...a,
        version: Math.max(a.version || 1, b.version || 1),
        sources: unionBy(a.sources, b.sources, (s) => `${s?.name}|${s?.kind}|${s?.importedAt}`),
        pairs: unionBy(a.pairs, b.pairs, (p) => `${p?.q}\u0001${p?.a}`),
        replies: unionBy(a.replies, b.replies, (r) => String(r)),
        tips: unionBy(a.tips, b.tips, (t) => contentKey(t?.text)),
        rules: unionBy(a.rules, b.rules, (r) => String(r).toLowerCase()),
        banned: unionBy(
            a.banned,
            b.banned,
            (x) =>
                String(x?.phrase || '')
                    .toLowerCase()
                    .replace(/ё/g, 'е'),
            maxField('count'),
        ),
        facts: unionBy(a.facts, b.facts, (f) => factKey(f), maxField('n')),
        phones: unionBy(a.phones, b.phones, (p) => `${p?.route}|${p?.phone}`, maxField('n')),
        updatedAt: later(a.updatedAt, b.updatedAt),
    };
    if (Object.keys(dropped).length) out.dropped = dropped;
    return dropEmptyAdded(out, a, b);
}

/** Списки, которых не было ни в одной из версий, не добавляются (иначе запись «изменилась»). */
function dropEmptyAdded(out, a, b) {
    for (const k of Object.keys(out)) if (!(k in a) && !(k in b)) delete out[k];
    return out;
}

/** База знаний помощника: статьи обеих баз; у одной статьи остаётся более свежая версия. */
function combineKb(a, b) {
    const dateOf = (kb) => new Map((kb.sources || []).map((s) => [s?.name, time(s?.importedAt)]));
    const da = dateOf(a);
    const db = dateOf(b);
    const idOf = (x) =>
        `${x?.src || ''}\u0001${x?.id ? `id:${x.id}` : String(x?.title || '').toLowerCase()}`;
    // Разные части с одинаковым названием внутри одного источника — разные статьи.
    const index = (list) => {
        const seen = new Map();
        return (list || []).map((x) => {
            const base = idOf(x);
            const n = (seen.get(base) || 0) + 1;
            seen.set(base, n);
            return { key: `${base}#${n}`, x };
        });
    };
    const map = new Map(index(a.articles).map(({ key, x }) => [key, x]));
    const texts = new Set([...map.values()].map((x) => `${x.title}\u0001${contentKey(x.text)}`));
    for (const { key, x } of index(b.articles)) {
        const mine = map.get(key);
        if (!mine) {
            const same = `${x.title}\u0001${contentKey(x.text)}`;
            if (!texts.has(same)) {
                map.set(key, x);
                texts.add(same);
            }
            continue;
        }
        if (contentKey(mine.text) === contentKey(x.text)) continue;
        const at = (v, dates) => time(v.changedAt) || dates.get(v.src) || 0;
        const newer = at(x, db) > at(mine, da) ? x : mine;
        const older = newer === x ? mine : x;
        const entry = {
            at: older.changedAt || '',
            hash: contentKey(older.text),
            ...changeExcerpt(older.text, newer.text),
        };
        const history = unionBy(
            [...(newer.history || []), entry],
            older.history,
            (h) => h?.hash || keyOf(h),
        ).slice(0, 5);
        map.set(key, { ...newer, history });
    }
    return dropEmptyAdded(
        {
            ...b,
            ...a,
            articles: [...map.values()],
            sources: unionBy(
                a.sources,
                b.sources,
                (s) => s?.name,
                (x, y) => (time(y.importedAt) > time(x.importedAt) ? y : x),
            ),
        },
        a,
        b,
    );
}

/** Числа — большее, списки — объединение, вложенное — рекурсивно (отзывы и связи помощника). */
function combineCounters(a, b) {
    if (isEmpty(a)) return b;
    if (isEmpty(b)) return a;
    if (typeof a === 'number' && typeof b === 'number') return Math.max(a, b);
    if (Array.isArray(a) && Array.isArray(b)) {
        // [успехи, неудачи, дата] — одна строка опыта, а не список.
        if (a.length === b.length && [...a, ...b].every((x) => typeof x === 'number'))
            return a.map((x, i) => Math.max(x, b[i]));
        return unionBy(a, b, keyOf);
    }
    if (typeof a === 'object' && typeof b === 'object') {
        const out = { ...a };
        for (const [k, v] of Object.entries(b)) out[k] = k in a ? combineCounters(a[k], v) : v;
        return out;
    }
    return a;
}

function combineLearning(a, b) {
    return { ...combineCounters(a, b), id: a.id, updatedAt: later(a.updatedAt, b.updatedAt) };
}

/** Быстрые фразы: одинаковый ключ с другим текстом получает номер — «/итог» и «/итог-2». */
function combineSnippets(a, b) {
    const items = [...(a.items || [])];
    const keys = new Set(items.map((s) => s.key));
    for (const s of b.items || []) {
        if (items.some((x) => flat(x.text) === flat(s.text))) continue;
        let key = s.key;
        for (let n = 2; keys.has(key); n++) key = `${s.key}-${n}`;
        keys.add(key);
        items.push({ ...s, key });
    }
    return { ...a, items };
}

/** Справочник СЭДО: собственные правки обеих сторон; отличающиеся строки сохраняются обе. */
function combineSedo(a, b) {
    if (!b.userHasCustomSedo) return a;
    if (!a.userHasCustomSedo) return b;
    const rows = (t, u) => {
        const code = t.codeField || u.codeField;
        const out = [...(t.items || [])];
        for (const it of u.items || []) {
            if (out.some((x) => same(x, it))) continue;
            const i = out.findIndex((x) => code && x[code] === it[code] && !isEmpty(it[code]));
            const merged = i < 0 ? null : combineFields(out[i], it, {});
            if (merged) out[i] = merged;
            else out.push(it);
        }
        return { ...u, ...t, items: out };
    };
    return {
        ...b,
        ...a,
        articleLinks: unionBy(a.articleLinks, b.articleLinks, (l) =>
            typeof l === 'string' ? l : `${l?.url}|${l?.text}`,
        ),
        tables: unionBy(a.tables, b.tables, (t) => flat(t?.title), rows),
    };
}

function combineCategories(a, b) {
    const data = { ...(b.data || {}), ...(a.data || {}) };
    for (const k of Object.keys(data))
        if (a.data?.[k] && b.data?.[k]) data[k] = { ...b.data[k], ...a.data[k] };
    return { ...a, data };
}

const PREF_COMBINERS = {
    noviceDialogs: combineDialogs,
    noviceKnowledgeBase: combineKb,
    noviceLearning: combineLearning,
    novicePdfText: (a, b) => ({ ...a, items: { ...(b.items || {}), ...(a.items || {}) } }),
    notesSnippets: combineSnippets,
    bookmarkSavedFilters: (a, b) => ({
        ...a,
        // Номер папки у каждой базы свой, поэтому фильтр узнаётся по названию и условиям.
        items: unionBy(a.items, b.items, (f) => keyOf([flat(f?.name), f?.search, f?.sort])),
    }),
    reglamentCategoryInfo: combineCategories,
    clientAnalyticsCustomTopics: (a, b) => ({
        ...a,
        topics: unionBy(a.topics, b.topics, (t) => t?.id || flat(t?.label || t?.name) || keyOf(t)),
        updatedAt: later(a.updatedAt, b.updatedAt),
    }),
    sedoTypesConfigGlobal: combineSedo,
};

// ---------------------------------------------------------------------------
// Обычные записи
// ---------------------------------------------------------------------------

/** Дата создания — ранняя, дата изменения — поздняя. */
const CREATED = new Set(['dateAdded', 'createdAt', 'uploadedAt']);
const UPDATED = new Set(['dateUpdated', 'updatedAt', 'reprocessedAt', 'timestamp']);
/** Оформление и порядок: терять нечего, остаётся ваше. */
const COSMETIC = new Set([
    'color',
    'icon',
    'order',
    'sortOrder',
    'originalItemSection',
    'organizationNameLc',
    'recordsCount',
    'recordsStructureSha256',
    'charCount',
    'parserVersion',
    'parseStatus',
    'parseError',
    'fileName',
    'filename',
    'sourceFileName',
    'size',
    'mime',
    'mode',
    'schemaVersion',
]);
/** Ссылки на другие записи разбирает само слияние: номера в разных базах свои. */
const REFERENCES = new Set([
    'id',
    '_id',
    'folder',
    'category',
    'categoryName',
    'parentId',
    'parentKey',
    'parentType',
    'originalItemId',
    'contextId',
    'sourceFileId',
    'folderId',
    'screenshotIds',
    'blob',
]);
/** Разделы, где копия бессмысленна (одна папка, одна карточка клиента): тексты складываются. */
const JOIN_STORES = new Set([
    'bookmarkFolders',
    'extLinkCategories',
    'favorites',
    'blacklistedClients',
    'reminders',
    'trainingWeakSpots',
    'clientAnalyticsFiles',
    'clientAnalyticsFolders',
    'clientAnalyticsTags',
]);
const NOTE_FIELDS = new Set(['notes', 'note', 'description', 'comment', 'reason']);

/**
 * Поля двух версий → одна запись или null (тексты разные — нужны обе записи).
 * @param {{join?: boolean, max?: Set<string>, newest?: Set<string>}} opts
 */
function combineFields(a, b, { join = false, max, newest } = {}) {
    const out = { ...a };
    const newer = time(b.updatedAt || b.dateUpdated) > time(a.updatedAt || a.dateUpdated) ? b : a;
    const sides = new Set();
    for (const key of Object.keys(b)) {
        if (REFERENCES.has(key)) continue;
        const x = a[key];
        const y = b[key];
        if (isEmpty(y) || same(x, y)) continue;
        if (isEmpty(x)) out[key] = y;
        else if (CREATED.has(key)) out[key] = earlier(x, y);
        else if (UPDATED.has(key)) out[key] = later(x, y);
        else if (COSMETIC.has(key)) continue;
        else if (max?.has(key)) out[key] = Math.max(Number(x) || 0, Number(y) || 0);
        else if (newest?.has(key)) out[key] = newer[key];
        else if (Array.isArray(x) && Array.isArray(y) && [...x, ...y].every((v) => typeof v !== 'object'))
            out[key] = [...new Set([...x, ...y])];
        else if (typeof x === 'string' && typeof y === 'string') {
            const which = fullerText(x, y);
            if (which) {
                if (flat(x) !== flat(y)) sides.add(which);
                out[key] = which === 'a' ? x : y;
            } else if (join) out[key] = NOTE_FIELDS.has(key) ? joinNotes(x, y) : newer[key];
            else return null;
        } else if (join) continue;
        else return null;
    }
    // Простой текст и его оформленная копия должны быть из одной версии.
    if (sides.size > 1 && !join) return null;
    return out;
}

const SRS_PROGRESS = [
    'repetitions',
    'easeFactor',
    'intervalDays',
    'dueAt',
    'intervalScale',
    'stability',
    'difficulty',
    'lapses',
    'state',
    'lastReviewedAt',
    'reviews',
    'lastReview',
];

function combineSrsCard(a, b) {
    const strip = (r) =>
        Object.fromEntries(Object.entries(r).filter(([k]) => !SRS_PROGRESS.includes(k)));
    const out = combineFields(strip(a), strip(b));
    if (!out) return null;
    const score = (r) => [Number(r.repetitions) || 0, time(r.updatedAt)];
    const [ra, ta] = score(a);
    const [rb, tb] = score(b);
    const best = rb > ra || (rb === ra && tb > ta) ? b : a;
    for (const k of SRS_PROGRESS) if (best[k] !== undefined) out[k] = best[k];
    return out;
}

/** Заметки текущего обращения: ваши остаются в поле, из файла — в архив обращений. */
function combineClientData(a, b) {
    const which = fullerText(a.notes, b.notes);
    const record = combineFields({ ...a, notes: '' }, { ...b, notes: '' }, { join: true });
    record.notes = which === 'b' ? b.notes : a.notes;
    if (which) return { record, extras: [] };
    const at = time(b.timestamp) ? new Date(time(b.timestamp)) : new Date();
    const archived = buildArchiveRecord(b.notes, at);
    return { record, extras: archived ? [{ storeName: 'appealArchive', record: archived }] : [] };
}

/**
 * Две версии одной записи → одна без потерь.
 * @returns {{record: object, extras: Array<{storeName:string, record:object}>} | null}
 *   null — объединить нельзя, нужно сохранить обе записи.
 */
export function combineRecords(storeName, local, incoming, { blobSame = true } = {}) {
    const wrap = (record) => (record ? { record, extras: [] } : null);
    if (!local || !incoming) return wrap(local || incoming);
    switch (storeName) {
        case 'preferences': {
            if (preferenceKind(local.id) === 'look') return null;
            const combine = PREF_COMBINERS[local.id];
            return wrap(combine ? combine(local, incoming) : combineCounters(local, incoming));
        }
        case 'clientData':
            return combineClientData(local, incoming);
        case 'trainingProgress':
            return wrap(
                local.trackProgress || incoming.trackProgress
                    ? { ...incoming, ...local, ...reconcileTrainingProgress(local, incoming), id: local.id }
                    : combineCounters(local, incoming),
            );
        case 'trainingSrsCards':
            return wrap(combineSrsCard(local, incoming));
        case 'clientAnalyticsCardMeta':
            return wrap({
                ...incoming,
                ...local,
                folderId: local.folderId ?? incoming.folderId ?? null,
                tagIds: [...new Set([...(local.tagIds || []), ...(incoming.tagIds || [])])],
            });
        case 'blacklistedClients':
            return wrap(combineFields(local, incoming, { join: true, max: new Set(['level']) }));
        case 'reminders':
            return wrap(
                combineFields(local, incoming, {
                    join: true,
                    newest: new Set(['status', 'completedAt']),
                }),
            );
        case 'pdfFiles':
        case 'screenshots':
            // Другое содержимое файла — другое вложение.
            return blobSame ? wrap(combineFields(local, incoming, { join: true })) : null;
        default:
            return wrap(combineFields(local, incoming, { join: JOIN_STORES.has(storeName) }));
    }
}
