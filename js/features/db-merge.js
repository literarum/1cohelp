'use strict';

/**
 * Модуль слияния баз данных (IndexedDB).
 *
 * Основные этапы:
 *  1) Чтение экспортного JSON (формат exportAllData) и валидация schemaVersion.
 *  2) Загрузка «локальных» данных из IndexedDB для content‑store'ов.
 *  3) Анализ дублей/конфликтов по естественным ключам (identityKey).
 *  4) Построение MergePlan с учётом пользовательских решений.
 *  5) Применение MergePlan с ремаппингом ID и обновлением UI/поиска.
 */

import { createMergeWorkspace } from './db-merge-transaction.js';
import { localFileTimestamp } from '../utils/datetime.js';
import { State } from '../app/state.js';
import { CURRENT_SCHEMA_VERSION } from '../constants.js';
import { storeConfigs as currentStoreConfigs } from '../db/stores.js';
import {
    clearIndexedDBStore,
    getAllFromIndexedDB,
    getFromIndexedDB,
    saveToIndexedDB,
} from '../db/indexeddb.js';
import { escapeHtml } from '../utils/html.js';
import { base64ToBlob } from '../utils/helpers.js';

// ============================================================================
// ЗАВИСИМОСТИ (устанавливаются через setDbMergeDependencies)
// ============================================================================

let deps = {
    NotificationService: null,
    loadingOverlayManager: null,
    showNotification: null,
    showAppConfirm: null,
    storeConfigs: null,
    /** Полный экспорт БД (резервная копия и слияние). */
    exportAllData: null,
    /** Тот же диалог выбора бэкапа, что и при импорте (`performForcedBackup` из import-export). */
    performForcedBackup: null,
    // Функции для обновления UI/поиска после merge:
    loadBookmarks: null,
    loadExtLinks: null,
    loadCibLinks: null,
    renderReglamentCategories: null,
    renderRemindersPage: null,
    showReglamentsForCategory: null,
    initSearchSystem: null,
    buildInitialSearchIndex: null,
    updateSearchIndex: null,
    initDraggableVerticalSplitters: null,
    /** Перечитать algorithms/clientData из IndexedDB в память (после merge записей в БД напрямую). */
    loadFromIndexedDB: null,
};

/**
 * Устанавливает зависимости для модуля слияния БД.
 * @param {Object} dependencies
 */
export function setDbMergeDependencies(dependencies) {
    deps = { ...deps, ...dependencies };
    console.log('[DbMerge] Зависимости установлены');
}

// ============================================================================
// КОНСТАНТЫ И ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ
// ============================================================================

// Store'ы, входящие в content‑scope по умолчанию
export const CONTENT_STORES = [
    'algorithms',
    'bookmarkFolders',
    'bookmarks',
    'reglaments',
    'extLinks',
    'extLinkCategories',
    'favorites',
    'reminders',
    'pdfFiles',
    'screenshots',
    'links',
    'clientData',
    'appealArchive',
    'preferences',
    'blacklistedClients',
    'trainingProgress',
    'trainingSrsCards',
    'trainingWeakSpots',
    'trainingUserCurriculum',
    'trainingBuiltinCurriculum',
    'mentorQuizPackages',
    'clientAnalyticsFiles',
    'clientAnalyticsRecords',
    'clientAnalyticsFolders',
    'clientAnalyticsTags',
    'clientAnalyticsCardMeta',
];

const MERGE_SCOPE_TO_STORES = {
    algorithms: ['algorithms'],
    bookmarks: ['bookmarkFolders', 'bookmarks'],
    reglaments: ['reglaments'],
    extLinks: ['extLinkCategories', 'extLinks'],
    favorites: ['favorites'],
    reminders: ['reminders'],
    attachments: ['pdfFiles', 'screenshots'],
    links: ['links'],
    clientData: ['clientData', 'appealArchive'],
    /** Память помощника, быстрые фразы, категории, справочники — данные, а не оформление. */
    knowledge: ['preferences'],
    preferences: ['preferences'],
    blacklist: ['blacklistedClients'],
    training: [
        'trainingProgress',
        'trainingSrsCards',
        'trainingWeakSpots',
        'trainingUserCurriculum',
        'trainingBuiltinCurriculum',
        'mentorQuizPackages',
    ],
    analytics: [
        'clientAnalyticsFiles',
        'clientAnalyticsFolders',
        'clientAnalyticsTags',
        'clientAnalyticsRecords',
        'clientAnalyticsCardMeta',
    ],
};

/** Хранилище → раздел (значение флажка в окне слияния). */
const SCOPE_OF_STORE = Object.fromEntries(
    Object.entries(MERGE_SCOPE_TO_STORES).flatMap(([scope, list]) =>
        list.map((store) => [store, scope]),
    ),
);

/** Какие записи «Настроек» сливать: данные помощника и справочники, оформление или и то и другое. */
export function preferenceKindsForScopes(scopes) {
    return [
        ...(scopes.includes('knowledge') ? ['data'] : []),
        ...(scopes.includes('preferences') ? ['look'] : []),
    ];
}

const fixedKeyStore = (storeName) =>
    currentStoreConfigs.some(
        (config) => config.name === storeName && !config.options.autoIncrement,
    );

function resolveStoresFromSelectedScopes(selectedScopeValues) {
    if (!Array.isArray(selectedScopeValues)) return [];
    const seenStores = new Set();
    const stores = [];
    selectedScopeValues.forEach((scopeValue) => {
        const normalizedScope = String(scopeValue || '').trim();
        if (!normalizedScope) return;
        const mappedStores = MERGE_SCOPE_TO_STORES[normalizedScope];
        if (!Array.isArray(mappedStores)) return;
        mappedStores.forEach((storeName) => {
            if (!CONTENT_STORES.includes(storeName)) return;
            if (seenStores.has(storeName)) return;
            seenStores.add(storeName);
            stores.push(storeName);
        });
    });
    return stores;
}

/** Постоянное предупреждение при слиянии без резервной копии (аналог импорта). */
export const MERGE_WITHOUT_BACKUP_WARNING_ID = 'merge-without-backup-warning-permanent';

const MERGE_BACKUP_PREFLIGHT_DISMISS_IDS = [
    MERGE_WITHOUT_BACKUP_WARNING_ID,
    'backup-skipped-by-setting-merge-temp',
    'critical-backup-warning-prompt',
    'forced-backup-success-pfb',
    'forced-backup-failed-pfb',
    'backup-gesture-error-critical-pfb',
];

/**
 * Резервный контур перед apply: настройка «без бэкапа», либо тот же confirm, что при импорте.
 * @param {{
 *   disableForcedBackupOnDbMerge?: boolean,
 *   performForcedBackup?: null | ((opts: { operation: 'merge' }) => Promise<unknown>),
 *   exportAllData?: null | ((opts: { isForcedBackupMode?: boolean }) => Promise<unknown>),
 *   notificationService?: null | { dismissImportant?: Function, add?: Function },
 *   waitMs?: (n: number) => Promise<void>,
 * }} args
 * @returns {Promise<{ ok: boolean, outcome?: unknown, reason?: string }>}
 */
export async function runDbMergeBackupPreflight(args) {
    const {
        disableForcedBackupOnDbMerge,
        performForcedBackup,
        exportAllData,
        notificationService,
        waitMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    } = args || {};

    if (typeof exportAllData !== 'function') {
        return { ok: false, reason: 'no_export' };
    }

    MERGE_BACKUP_PREFLIGHT_DISMISS_IDS.forEach((id) => notificationService?.dismissImportant?.(id));

    if (disableForcedBackupOnDbMerge === true) {
        notificationService?.add?.(
            'Принудительное резервное копирование перед слиянием отключено в настройках. Слияние начнётся без бэкапа.',
            'warning',
            { important: true, duration: 7000, id: 'backup-skipped-by-setting-merge-temp' },
        );
        await waitMs(1000);
        return { ok: true, outcome: 'skipped_by_setting' };
    }

    if (typeof performForcedBackup !== 'function') {
        return { ok: false, reason: 'no_performForcedBackup' };
    }

    const backupOutcome = await performForcedBackup({ operation: 'merge' });
    if (backupOutcome === 'aborted_by_user') {
        return { ok: false, outcome: 'aborted_by_user' };
    }
    if (backupOutcome === true || backupOutcome === 'skipped_by_user') {
        return { ok: true, outcome: backupOutcome };
    }
    return { ok: false, outcome: backupOutcome };
}

function buildScopeSelectionSummary(selectedScopeValues) {
    const normalizedScopes = Array.isArray(selectedScopeValues)
        ? selectedScopeValues.map((scope) => String(scope || '').trim()).filter(Boolean)
        : [];
    const uniqueScopes = [...new Set(normalizedScopes)].filter((scope) =>
        Object.prototype.hasOwnProperty.call(MERGE_SCOPE_TO_STORES, scope),
    );
    const stores = resolveStoresFromSelectedScopes(uniqueScopes);
    return {
        scopeCount: uniqueScopes.length,
        storeCount: stores.length,
        stores,
    };
}

/**
 * Нормализует строку (для identityKey / дедупликации).
 * @param {string} value
 * @returns {string}
 */
function normalizeText(value) {
    if (!value) return '';
    return String(value).trim().toLowerCase();
}

/**
 * Очень грубая нормализация URL – домен + путь без протокола и слеша в конце.
 * @param {string} url
 * @returns {string}
 */
function normalizeUrl(url) {
    if (!url) return '';
    let value = String(url).trim();
    try {
        if (!/^https?:\/\//i.test(value)) {
            value = `https://${value}`;
        }
        const urlObj = new URL(value);
        let path = urlObj.pathname || '/';
        if (path !== '/' && path.endsWith('/')) {
            path = path.slice(0, -1);
        }
        return `${urlObj.hostname}${path}`.toLowerCase();
    } catch {
        return normalizeText(value);
    }
}

/**
 * Конфигурация «естественных ключей» для content‑store'ов.
 * identityKey(record, ctx) должен возвращать строку, по которой можно
 * надёжно сравнивать «один и тот же» объект из разных баз.
 */
/**
 * Тип родителя (как пишут избранное, вложения и напоминания) → хранилище родителя.
 * Числовые id автоинкрементных хранилищ в разных базах означают разные записи,
 * поэтому ссылки сравниваются по «естественному ключу» родителя, а не по id.
 */
const PARENT_TYPE_TO_STORE = {
    bookmark: 'bookmarks',
    extlink: 'extLinks',
    link: 'links',
    reglament: 'reglaments',
    clientanalyticsrecords: 'clientAnalyticsRecords',
};
/** Хранилища, которые читаются для сопоставления ссылок, даже если их раздел не выбран. */
const PARENT_CONTEXT_STORES = [
    'bookmarkFolders',
    'extLinkCategories',
    'bookmarks',
    'extLinks',
    'links',
    'reglaments',
];
/** Хранилища, записи которых ссылаются на родителя. */
const REFERENCE_STORES = ['favorites', 'reminders', 'pdfFiles', 'screenshots'];

function parentStoreOf(type) {
    return PARENT_TYPE_TO_STORE[normalizeText(type)] || null;
}

/** Ссылка на родителя в виде, сравнимом между базами. */
function parentRef(ctx, type, id) {
    const kind = normalizeText(type);
    if (id === undefined || id === null || id === '') return `${kind}:-`;
    const store = parentStoreOf(kind);
    if (!store) return `${kind}:${String(id)}`;
    const key = ctx?.parentKeys?.get(store)?.get(String(id));
    if (key) return `${kind}:${key}`;
    // Родителя нет в файле: файл мог быть выгружен из этой же базы — тогда id совпадает.
    const fallback = ctx?.fallbackParentKeys?.get(store)?.get(String(id));
    return fallback ? `${kind}:${fallback}` : `${kind}:missing:${String(id)}`;
}

/** Ссылки на снимки внутри HTML отличаются между базами: для сравнения их убираем. */
function stripForeignShotIds(html) {
    return typeof html === 'string' ? html.replace(/(\sdata-shot=")\d+(")/g, '$1#$2') : html;
}

function stableJson(value) {
    const norm = (v) => {
        if (v instanceof Blob) return { blob: v.size, type: v.type };
        if (Array.isArray(v)) return v.map(norm);
        if (v && typeof v === 'object') {
            const out = {};
            Object.keys(v)
                .sort()
                .forEach((k) => (out[k] = norm(v[k])));
            return out;
        }
        return v;
    };
    return JSON.stringify(norm(value));
}

const MERGE_VOLATILE_FIELDS = ['id', '_id', 'dateAdded', 'createdAt', 'updatedAt'];

/**
 * Поля, которые при сравнении записей «одна ли это версия» заменяются на сравнимые
 * между базами значения: id родителей, ссылки на снимки, бинарные данные.
 */
const MERGE_COMPARE_PREPARE = {
    algorithms: (r) => ({ section: 'all', data: comparableAlgorithms(r) }),
    bookmarks: (r) => ({
        ...r,
        folder: undefined,
        screenshotIds: undefined,
        descriptionHtml: stripForeignShotIds(r.descriptionHtml),
    }),
    extLinks: (r) => ({ ...r, category: undefined, categoryName: undefined }),
    favorites: (r) => ({ ...r, originalItemId: undefined }),
    reminders: (r) => ({ ...r, contextId: undefined }),
    pdfFiles: (r, ctx) => ({
        ...r,
        parentId: undefined,
        parentKey: undefined,
        blob: ctx?.fingerprints?.get(r),
    }),
    screenshots: (r, ctx) => ({ ...r, parentId: undefined, blob: ctx?.fingerprints?.get(r) }),
    clientAnalyticsFiles: (r, ctx) => ({
        ...r,
        blob: ctx?.fingerprints?.get(r) ?? r.blob,
        uploadedAt: undefined,
        reprocessedAt: undefined,
    }),
    // Номер файла в каждой базе свой: сравнивается отпечаток самого файла.
    clientAnalyticsRecords: (r, ctx) => ({
        ...r,
        sourceFileId: ctx?.analyticsFileKeys?.get(String(r.sourceFileId)),
        sourceFileName: undefined,
        uploadedAt: undefined,
    }),
    clientAnalyticsCardMeta: (r, ctx) => ({
        ...r,
        id: undefined,
        folderId:
            r.folderId === undefined || r.folderId === null
                ? undefined
                : (ctx?.analyticsFolderNames?.get(String(r.folderId)) ?? r.folderId),
        tagIds: (Array.isArray(r.tagIds) ? r.tagIds : [])
            .map((id) => ctx?.analyticsTagNames?.get(String(id)) ?? String(id))
            .sort(),
    }),
};

function comparableRecord(storeName, record, ctx) {
    const prepare = MERGE_COMPARE_PREPARE[storeName];
    const prepared = prepare ? prepare(record, ctx) : { ...record };
    for (const field of MERGE_VOLATILE_FIELDS) delete prepared[field];
    Object.keys(prepared).forEach((k) => prepared[k] === undefined && delete prepared[k]);
    return prepared;
}

/** Внутренние ссылки без номеров записей: у каждой базы номера свои. */
function neutralAppLinks(json) {
    return json.includes('#app/')
        ? json.replace(/(#app\/[A-Za-z_]+\/[^/?#\s"'<>()\\]+\/)[^/?#\s"'<>()\\]+/g, '$1#')
        : json;
}

/** Запись в виде строки, сравнимой между базами. */
const comparableKey = (storeName, record, ctx) =>
    neutralAppLinks(stableJson(comparableRecord(storeName, record, ctx)));

const MERGE_IDENTITY_CONFIG = {
    links: {
        identityKey: (record) =>
            `link|${normalizeUrl(record?.url || record?.url_full || record?.link)}|${normalizeText(record?.title)}`,
    },
    bookmarkFolders: {
        identityKey: (record) => `bookmarkFolder|${normalizeText(record?.name)}`,
    },
    bookmarks: {
        identityKey: (record, ctx) => {
            const urlKey = normalizeUrl(record?.url || record?.url_original || '');
            const folderName =
                ctx?.bookmarkFolderIdToName?.get(String(record?.folder)) ??
                normalizeText(String(record?.folder ?? ''));
            const titleKey = normalizeText(record?.title);
            return `bookmark|${folderName}|${urlKey}|${titleKey}`;
        },
    },
    reglaments: {
        // Категория регламента — строковый ключ раздела; если имени нет, сравниваем по ключу.
        identityKey: (record) => {
            const category =
                normalizeText(record?.categoryName || '') ||
                normalizeText(String(record?.category ?? ''));
            return `reglament|${category}|${normalizeText(record?.title)}`;
        },
    },
    extLinkCategories: {
        identityKey: (record) => `extLinkCategory|${normalizeText(record?.name)}`,
    },
    extLinks: {
        identityKey: (record, ctx) => {
            const categoryName =
                ctx?.extLinkCategoryIdToName?.get(String(record?.category)) ??
                normalizeText(record?.categoryName || '');
            const urlKey = normalizeUrl(record?.url_full || record?.url || '');
            const titleKey = normalizeText(record?.title);
            return `extLink|${categoryName}|${urlKey}|${titleKey}`;
        },
    },
    favorites: {
        identityKey: (record, ctx) =>
            `favorite|${parentRef(ctx, record?.itemType, record?.originalItemId)}`,
    },
    reminders: {
        identityKey: (record, ctx) => {
            const ct = normalizeText(record?.contextType || 'free');
            const due = String(record?.dueAt ?? '');
            const tit = normalizeText(record?.title);
            const int = normalizeText(record?.intent || 'other');
            return `reminder|${parentRef(ctx, ct, record?.contextId)}|${due}|${tit}|${int}`;
        },
    },
    pdfFiles: {
        identityKey: (record, ctx) =>
            `pdf|${parentRef(ctx, record?.parentType, record?.parentId)}|${normalizeText(record?.filename || record?.name)}`,
    },
    screenshots: {
        // Снимок без имени: «тот же» — это тот же родитель и то же содержимое файла.
        identityKey: (record, ctx) =>
            `screenshot|${parentRef(ctx, record?.parentType, record?.parentId)}|${ctx?.fingerprints?.get(record) ?? `id:${record?.id ?? ''}`}`,
    },
    blacklistedClients: {
        identityKey: (record) => {
            const inn = String(record?.inn ?? '').replace(/\D/g, '');
            const phone = String(record?.phone ?? '')
                .replace(/\D/g, '')
                .slice(-10);
            if (inn || phone) return `blacklist|${inn}|${phone}`;
            return `blacklist|${normalizeText(record?.organizationNameLc || record?.organizationName)}`;
        },
    },
    trainingSrsCards: {
        identityKey: (record) => `srs|${normalizeText(record?.front).replace(/\s+/g, ' ')}`,
    },
    trainingWeakSpots: {
        identityKey: (record) => `weak|${normalizeText(record?.stepKey)}`,
    },
    clientAnalyticsFiles: {
        identityKey: (record) =>
            record?.textSha256
                ? `caFile|${record.textSha256}`
                : `caFile|${normalizeText(record?.filename || record?.name)}|${record?.size ?? ''}`,
    },
    // Карточка без ИНН привязана к номеру записи, а номера в базах разные.
    clientAnalyticsCardMeta: {
        identityKey: (record, ctx) => {
            const id = String(record?.id ?? '');
            const rec = /^rec:(.+)$/.exec(id);
            return `caCard|${rec ? `rec:${ctx?.analyticsRecordKeys?.get(rec[1]) ?? rec[1]}` : id}`;
        },
    },
    clientAnalyticsFolders: { identityKey: (record) => `caFolder|${normalizeText(record?.name)}` },
    clientAnalyticsTags: { identityKey: (record) => `caTag|${normalizeText(record?.name)}` },
};
for (const storeName of CONTENT_STORES) {
    if (MERGE_IDENTITY_CONFIG[storeName]) continue;
    const keyPath =
        currentStoreConfigs.find((config) => config.name === storeName)?.options.keyPath || 'id';
    MERGE_IDENTITY_CONFIG[storeName] = {
        // Фиксированный ключ означает одну и ту же сущность в любой базе.
        // Автоинкрементный id — нет: такие записи сравниваются по содержимому.
        identityKey: (record, ctx) =>
            fixedKeyStore(storeName) && record[keyPath] !== undefined
                ? `${storeName}|${String(record[keyPath])}`
                : `${storeName}|c:${stableJson(comparableRecord(storeName, record, ctx))}`,
    };
}

const LEGACY_EXT_LINK_CATEGORY_KEY_TO_DEFAULT_NAME = {
    docs: 'Документация',
    gov: 'Гос. сайты',
    gos: 'Гос. сайты',
    tools: 'Инструменты',
    other: 'Прочее',
};

function normalizeCategoryName(value) {
    return normalizeText(String(value || '').replace(/\s+/g, ' '));
}

function normalizeImportedRecordForStore(storeName, record, ctx) {
    if (!record || typeof record !== 'object') return record;
    const normalized = { ...record };

    if (storeName === 'bookmarks') {
        if (
            typeof normalized.folder === 'undefined' &&
            typeof normalized.folderId !== 'undefined'
        ) {
            normalized.folder = normalized.folderId;
        }
        delete normalized.folderId;
    }

    if (storeName === 'reglaments') {
        if (
            typeof normalized.category === 'undefined' &&
            typeof normalized.categoryId !== 'undefined'
        ) {
            normalized.category = normalized.categoryId;
        }
        delete normalized.categoryId;
    }

    if (storeName === 'extLinks') {
        if (typeof normalized.category === 'string' && /^\d+$/.test(normalized.category.trim())) {
            normalized.category = Number(normalized.category);
        } else if (typeof normalized.category === 'string') {
            const raw = normalizeText(normalized.category);
            const legacyName = LEGACY_EXT_LINK_CATEGORY_KEY_TO_DEFAULT_NAME[raw] || raw;
            const normalizedName = normalizeCategoryName(legacyName);
            const mappedId = ctx.extLinkCategoryNameToId?.get(normalizedName);
            if (typeof mappedId !== 'undefined') {
                normalized.category = mappedId;
            } else {
                normalized.categoryName = legacyName;
                normalized.category = null;
            }
        }
    }

    if (storeName === 'favorites' && typeof normalized.originalItemId !== 'undefined') {
        normalized.originalItemId = String(normalized.originalItemId);
    }

    if (
        storeName === 'reminders' &&
        typeof normalized.contextId !== 'undefined' &&
        normalized.contextId !== null
    ) {
        normalized.contextId = String(normalized.contextId);
    }

    if (storeName === 'pdfFiles' && typeof normalized.parentId !== 'undefined') {
        normalized.parentId = String(normalized.parentId);
        if (typeof normalized.parentType !== 'undefined') {
            normalized.parentKey = `${normalized.parentType}:${normalized.parentId}`;
        }
    }

    if (storeName === 'screenshots') {
        if (
            typeof normalized.parentId === 'undefined' &&
            typeof normalized.algorithmId !== 'undefined'
        ) {
            normalized.parentId = String(normalized.algorithmId);
            normalized.parentType = 'algorithm';
        } else if (typeof normalized.parentId !== 'undefined') {
            normalized.parentId = String(normalized.parentId);
        }
        delete normalized.algorithmId;
    }

    return normalized;
}

/** Экспорт хранит blob как {base64,type}; для записи в IndexedDB нужен настоящий Blob. */
function restoreBlobField(record, label) {
    if (!record || typeof record !== 'object') return record;
    const b = record.blob;
    if (b && typeof b === 'object' && !(b instanceof Blob) && typeof b.base64 === 'string') {
        const converted = base64ToBlob(b.base64, typeof b.type === 'string' ? b.type : '');
        if (!(converted instanceof Blob)) {
            throw new Error(`Не удалось восстановить файл (${label}) из резервной копии`);
        }
        return { ...record, blob: converted };
    }
    if (b !== undefined && !(b instanceof Blob))
        throw new Error(`Некорректное вложение (${label}).`);
    return record;
}

function normalizeImportDataForMerge(importDataRaw, stores) {
    const importData = {};
    stores.forEach((storeName) => {
        importData[storeName] = Array.isArray(importDataRaw?.[storeName])
            ? importDataRaw[storeName]
            : [];
    });

    const extLinkCategoryNameToId = new Map();
    (importData.extLinkCategories || []).forEach((category) => {
        if (typeof category?.id === 'undefined') return;
        const name = normalizeCategoryName(category?.name);
        if (!name) return;
        extLinkCategoryNameToId.set(name, category.id);
    });

    // Старые выгрузки хранят категорию ссылки словом («docs»). Если такой категории нет в файле,
    // она создаётся: иначе ссылка попала бы в базу без раздела.
    if (stores.includes('extLinks') && stores.includes('extLinkCategories')) {
        for (const link of importData.extLinks || []) {
            if (typeof link?.category !== 'string' || !link.category.trim()) continue;
            const raw = normalizeText(link.category);
            if (/^\d+$/.test(raw)) continue;
            const title = LEGACY_EXT_LINK_CATEGORY_KEY_TO_DEFAULT_NAME[raw] || link.category.trim();
            const name = normalizeCategoryName(title);
            if (extLinkCategoryNameToId.has(name)) continue;
            const id = `legacy:${name}`;
            extLinkCategoryNameToId.set(name, id);
            importData.extLinkCategories = [
                ...(importData.extLinkCategories || []),
                { id, name: title },
            ];
        }
    }

    const normalizationContext = {
        extLinkCategoryNameToId,
    };

    stores.forEach((storeName) => {
        importData[storeName] = (importData[storeName] || []).map((record) =>
            normalizeImportedRecordForStore(storeName, record, normalizationContext),
        );
    });

    return importData;
}

/**
 * Типы конфликтов при анализе:
 *  - identical: записи эквивалентны, можно пропустить.
 *  - conflict: есть различия, нужно решение пользователя.
 */
export const CONFLICT_KIND = {
    IDENTICAL: 'identical',
    CONFLICT: 'conflict',
};

/** Алгоритм без номеров снимков: они у каждой базы свои и сравниваются отдельно, по содержимому. */
function withoutShotIds(item) {
    if (!item || !Array.isArray(item.steps)) return item;
    return {
        ...item,
        steps: item.steps.map((step) => {
            if (!step || typeof step !== 'object' || !('screenshotIds' in step)) return step;
            const { screenshotIds: _ids, ...rest } = step;
            return rest;
        }),
    };
}

/** Все алгоритмы без номеров снимков — для сравнения контейнеров двух баз. */
function comparableAlgorithms(container) {
    const data = extractAlgorithmsContainerRecord(container)?.data || {};
    return Object.fromEntries(
        Object.entries(data).map(([name, value]) => [
            name,
            Array.isArray(value) ? value.map(withoutShotIds) : withoutShotIds(value),
        ]),
    );
}

const COPY_TITLE_SUFFIX = ' (копия из файла)';

/** Такая копия уже есть (файл сливают повторно) — второй раз её добавлять не нужно. */
function findExistingCopy(list, incoming, baseId) {
    const plain = (x) => ({
        ...x,
        title: String(x?.title || '').replace(COPY_TITLE_SUFFIX, ''),
    });
    return (list || []).find(
        (x) =>
            String(x?.id ?? '').startsWith(`${baseId}__importCopy`) &&
            areRecordsSemanticallyEqual(plain(x), plain(incoming)),
    );
}

function areRecordsSemanticallyEqual(aRaw, bRaw) {
    const a = withoutShotIds(aRaw);
    const b = withoutShotIds(bRaw);
    if (!a && !b) return true;
    if (!a || !b) return false;
    const stableNormalize = (value) => {
        if (Array.isArray(value)) {
            return value.map((item) => stableNormalize(item));
        }
        if (value && typeof value === 'object') {
            const normalized = {};
            Object.keys(value)
                .sort()
                .forEach((key) => {
                    normalized[key] = stableNormalize(value[key]);
                });
            return normalized;
        }
        return value;
    };
    const strip = (obj) => {
        const clone = {};
        Object.keys(obj || {})
            .sort()
            .forEach((key) => {
                if (key === 'id' || key === '_id') return;
                if (key === 'dateAdded' || key === 'createdAt' || key === 'updatedAt') return;
                clone[key] = stableNormalize(obj[key]);
            });
        return clone;
    };
    return neutralAppLinks(JSON.stringify(strip(a))) === neutralAppLinks(JSON.stringify(strip(b)));
}

function clonePlain(value) {
    if (typeof structuredClone === 'function') {
        return structuredClone(value);
    }
    return JSON.parse(JSON.stringify(value));
}

function normalizeAlgorithmsMergePolicy(policy) {
    if (policy === 'import' || policy === 'preferImport') return 'preferImport';
    if (policy === 'both' || policy === 'keepBoth') return 'keepBoth';
    return 'keepLocal';
}

function extractAlgorithmsContainerRecord(record) {
    if (!record || typeof record !== 'object') return null;

    if (record.section === 'all' && record.data && typeof record.data === 'object') {
        return {
            section: 'all',
            data: clonePlain(record.data),
        };
    }

    if (record.data && typeof record.data === 'object') {
        return {
            section: 'all',
            data: clonePlain(record.data),
        };
    }

    const looksLikeAlgorithmsPayload = Object.keys(record).some((key) => key === 'main');
    if (looksLikeAlgorithmsPayload) {
        return {
            section: 'all',
            data: clonePlain(record),
        };
    }

    return null;
}

function generateAlgorithmImportCopyId(baseId, usedIds) {
    const normalizedBase =
        typeof baseId === 'undefined' || baseId === null || String(baseId).trim() === ''
            ? 'imported-algorithm'
            : String(baseId);

    let candidate = `${normalizedBase}__importCopy`;
    let counter = 1;
    while (usedIds.has(candidate)) {
        candidate = `${normalizedBase}__importCopy${counter}`;
        counter += 1;
    }
    return candidate;
}

function mergeMainAlgorithm(localMain, incomingMain, policy) {
    if (!localMain && !incomingMain) return null;
    if (!localMain && incomingMain) {
        return {
            id: 'main',
            ...clonePlain(incomingMain),
        };
    }
    if (localMain && !incomingMain) {
        return {
            id: 'main',
            ...clonePlain(localMain),
        };
    }

    if (areRecordsSemanticallyEqual(localMain, incomingMain)) {
        return {
            id: 'main',
            ...clonePlain(localMain),
        };
    }

    // «Обе»: главный алгоритм один — остаётся ваш, версия из файла сохраняется копией
    // (см. mergeAlgorithmsData), поэтому ничего не теряется.
    if (policy === 'preferImport') {
        return {
            id: 'main',
            ...clonePlain(incomingMain),
        };
    }

    return {
        id: 'main',
        ...clonePlain(localMain),
    };
}

function mergeAlgorithmSectionArray(
    sectionName,
    localArray,
    incomingArray,
    policy,
    algorithmIdMap,
    fromFile = new Set(),
) {
    const result = Array.isArray(localArray)
        ? localArray
              .filter((item) => item && typeof item === 'object')
              .map((item) => clonePlain(item))
        : [];

    const usedIds = new Set(
        result
            .map((item) =>
                typeof item?.id === 'undefined' || item?.id === null ? null : String(item.id),
            )
            .filter(Boolean),
    );
    const localIndexById = new Map();
    result.forEach((item, index) => {
        if (typeof item?.id !== 'undefined' && item?.id !== null) {
            localIndexById.set(String(item.id), index);
        }
    });

    const incomingItems = Array.isArray(incomingArray) ? incomingArray : [];

    incomingItems.forEach((incomingRaw) => {
        if (!incomingRaw || typeof incomingRaw !== 'object') return;
        const incoming = clonePlain(incomingRaw);
        const incomingId =
            typeof incoming.id === 'undefined' || incoming.id === null
                ? generateAlgorithmImportCopyId(sectionName, usedIds)
                : incoming.id;
        const incomingIdKey = String(incomingId);
        const existingIndex = localIndexById.get(incomingIdKey);

        if (typeof existingIndex === 'undefined') {
            incoming.id = incomingId;
            result.push(incoming);
            usedIds.add(incomingIdKey);
            localIndexById.set(incomingIdKey, result.length - 1);
            algorithmIdMap.set(incomingIdKey, incoming.id);
            fromFile.add(String(incoming.id));
            return;
        }

        const localItem = result[existingIndex];
        if (areRecordsSemanticallyEqual(localItem, incoming)) {
            algorithmIdMap.set(incomingIdKey, localItem.id);
            return;
        }

        if (policy === 'preferImport') {
            incoming.id = localItem.id;
            result[existingIndex] = incoming;
            fromFile.add(String(localItem.id));
            algorithmIdMap.set(incomingIdKey, localItem.id);
            return;
        }

        if (policy === 'keepBoth') {
            const existingCopy = findExistingCopy(result, incoming, incomingIdKey);
            if (existingCopy) {
                algorithmIdMap.set(incomingIdKey, existingCopy.id);
                return;
            }
            const generatedId = generateAlgorithmImportCopyId(incomingIdKey, usedIds);
            incoming.id = generatedId;
            result.push(incoming);
            usedIds.add(generatedId);
            localIndexById.set(generatedId, result.length - 1);
            algorithmIdMap.set(incomingIdKey, generatedId);
            fromFile.add(String(generatedId));
            return;
        }

        algorithmIdMap.set(incomingIdKey, localItem.id);
    });

    return result;
}

function mergeAlgorithmsData(localDataRaw, importDataRaw, mergePolicy) {
    const localData = localDataRaw && typeof localDataRaw === 'object' ? localDataRaw : {};
    const importData = importDataRaw && typeof importDataRaw === 'object' ? importDataRaw : {};
    const policy = normalizeAlgorithmsMergePolicy(mergePolicy);

    const mergedData = {};
    const algorithmIdMap = new Map();
    /** Номера алгоритмов, чьё содержимое взято из файла. */
    const fromFile = new Set();

    const mergedMain = mergeMainAlgorithm(localData.main, importData.main, policy);
    if (mergedMain) {
        mergedData.main = mergedMain;
    }
    if (
        importData.main &&
        (!localData.main ||
            (policy === 'preferImport' &&
                !areRecordsSemanticallyEqual(localData.main, importData.main)))
    )
        fromFile.add('main');

    const sectionNames = new Set([
        ...Object.keys(localData || {}).filter((name) => name !== 'main'),
        ...Object.keys(importData || {}).filter((name) => name !== 'main'),
    ]);

    sectionNames.forEach((sectionName) => {
        // Не список (служебное поле или раздел нового формата) — переносится как есть.
        const own = localData[sectionName];
        const theirs = importData[sectionName];
        if ((own !== undefined && !Array.isArray(own)) || (own === undefined && !Array.isArray(theirs))) {
            mergedData[sectionName] = clonePlain(
                own === undefined || (policy === 'preferImport' && theirs !== undefined) ? theirs : own,
            );
            return;
        }
        const mergedSection = mergeAlgorithmSectionArray(
            sectionName,
            localData[sectionName],
            importData[sectionName],
            policy,
            algorithmIdMap,
            fromFile,
        );
        mergedData[sectionName] = mergedSection;
    });

    if (
        policy === 'keepBoth' &&
        localData.main &&
        importData.main &&
        !areRecordsSemanticallyEqual(localData.main, importData.main)
    ) {
        const program = Array.isArray(mergedData.program) ? mergedData.program : [];
        const existing = findExistingCopy(program, importData.main, 'main');
        if (existing) {
            algorithmIdMap.set('main', existing.id);
        } else {
            const usedIds = new Set(program.map((item) => String(item?.id)));
            const copy = clonePlain(importData.main);
            copy.id = generateAlgorithmImportCopyId('main', usedIds);
            copy.title = `${String(copy.title || 'Главный алгоритм').trim()}${COPY_TITLE_SUFFIX}`;
            program.push(copy);
            mergedData.program = program;
            algorithmIdMap.set('main', copy.id);
            fromFile.add(String(copy.id));
        }
    }

    return {
        mergedData,
        algorithmIdMap,
        fromFile,
    };
}

// ============================================================================
// АНАЛИЗ ДАННЫХ ДЛЯ СЛИЯНИЯ
// ============================================================================

/**
 * Загружает «локальные» данные из IndexedDB по указанным store'ам.
 * @param {string[]} stores
 * @returns {Promise<Record<string, any[]>>}
 */
async function loadLocalDataForStores(stores) {
    const result = {};
    for (const storeName of stores) {
        try {
            result[storeName] = await getAllFromIndexedDB(storeName);
        } catch (e) {
            console.error(`[DbMerge] Ошибка чтения из хранилища ${storeName}:`, e);
            throw new Error(`Не удалось прочитать «${storeName}». Слияние не начато.`);
        }
    }
    return result;
}

/**
 * Отпечаток содержимого вложения (SHA-256, иначе FNV-1a): по нему «тот же снимок»
 * узнаётся в любой базе, а разные снимки с совпавшим id больше не путаются.
 */
async function fingerprintBytes(bytes) {
    try {
        const subtle = globalThis.crypto?.subtle;
        if (subtle) {
            const digest = new Uint8Array(await subtle.digest('SHA-256', bytes));
            return `sha:${Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('')}`;
        }
    } catch {
        /* ниже — запасной хеш */
    }
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < bytes.length; i++) {
        h1 = Math.imul(h1 ^ bytes[i], 16777619) >>> 0;
        h2 = Math.imul(h2 ^ bytes[i], 2246822519) >>> 0;
    }
    return `fnv:${bytes.length}:${h1.toString(16)}${h2.toString(16)}`;
}

async function blobFieldBytes(blob) {
    if (
        blob instanceof Blob ||
        (blob && typeof blob.arrayBuffer === 'function' && typeof blob.size === 'number')
    ) {
        try {
            return new Uint8Array(await blob.arrayBuffer());
        } catch {
            return null;
        }
    }
    if (blob && typeof blob === 'object' && typeof blob.base64 === 'string') {
        try {
            const raw = blob.base64.includes(',')
                ? blob.base64.slice(blob.base64.indexOf(',') + 1)
                : blob.base64;
            const bin = atob(raw);
            const out = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
            return out;
        } catch {
            return null;
        }
    }
    return null;
}

async function computeFingerprints(dataSets, stores) {
    const map = new WeakMap();
    for (const data of dataSets) {
        for (const storeName of stores) {
            if (!['pdfFiles', 'screenshots', 'clientAnalyticsFiles'].includes(storeName)) continue;
            for (const record of data[storeName] || []) {
                if (!record || typeof record !== 'object' || record.blob === undefined) continue;
                const bytes = await blobFieldBytes(record.blob);
                if (bytes) map.set(record, await fingerprintBytes(bytes));
            }
        }
    }
    return map;
}

/** Ключи с номером повтора: две разные записи с одинаковым названием не склеиваются. */
function identityKeysFor(storeName, records, ctx) {
    const config = MERGE_IDENTITY_CONFIG[storeName];
    const seen = new Map();
    return (records || []).map((record) => {
        let base;
        try {
            base = config.identityKey(record, ctx);
        } catch {
            throw new Error(
                `Не удалось сопоставить запись раздела «${mergeStoreHumanLabel(storeName)}».`,
            );
        }
        const n = (seen.get(base) || 0) + 1;
        seen.set(base, n);
        return n === 1 ? base : `${base}#${n}`;
    });
}

/**
 * Контекст одной стороны (ваша база или файл): имена папок и категорий и естественные
 * ключи родителей. У каждой стороны свой контекст — id из разных баз не смешиваются.
 */
function buildSideContext(data, fingerprints) {
    const ctx = {
        bookmarkFolderIdToName: new Map(),
        extLinkCategoryIdToName: new Map(),
        parentKeys: new Map(),
        fallbackParentKeys: null,
        fingerprints,
        analyticsFileKeys: new Map(),
        analyticsFolderNames: new Map(),
        analyticsTagNames: new Map(),
        analyticsRecordKeys: new Map(),
    };
    const remember = (map, list, value) =>
        (list || []).forEach((r) => {
            if (r && r.id !== undefined) map.set(String(r.id), value(r));
        });
    remember(ctx.analyticsFileKeys, data.clientAnalyticsFiles, (f) =>
        MERGE_IDENTITY_CONFIG.clientAnalyticsFiles.identityKey(f),
    );
    remember(ctx.analyticsFolderNames, data.clientAnalyticsFolders, (f) => normalizeText(f.name));
    remember(ctx.analyticsTagNames, data.clientAnalyticsTags, (t) => normalizeText(t.name));
    // Карточки без ИНН узнаются по содержимому своей записи.
    if ((data.clientAnalyticsCardMeta || []).some((m) => /^rec:/.test(String(m?.id)))) {
        const keys = identityKeysFor(
            'clientAnalyticsRecords',
            data.clientAnalyticsRecords || [],
            ctx,
        );
        (data.clientAnalyticsRecords || []).forEach(
            (r, i) => r?.id !== undefined && ctx.analyticsRecordKeys.set(String(r.id), keys[i]),
        );
    }
    (data.bookmarkFolders || []).forEach((f) => {
        if (f && f.id !== undefined)
            ctx.bookmarkFolderIdToName.set(String(f.id), normalizeText(f.name));
    });
    (data.extLinkCategories || []).forEach((c) => {
        if (c && c.id !== undefined)
            ctx.extLinkCategoryIdToName.set(String(c.id), normalizeText(c.name));
    });
    for (const store of new Set(Object.values(PARENT_TYPE_TO_STORE))) {
        const records = data[store];
        if (!Array.isArray(records) || !MERGE_IDENTITY_CONFIG[store]) continue;
        const keys = identityKeysFor(store, records, ctx);
        const byId = new Map();
        records.forEach((r, i) => r && r.id !== undefined && byId.set(String(r.id), keys[i]));
        ctx.parentKeys.set(store, byId);
    }
    return ctx;
}

/** Ключ без номера повтора: по нему записи с одинаковым названием попадают в одну группу. */
const baseIdentity = (key) => key.replace(/#\d+$/, '');

/**
 * Пары «ваша запись — запись из файла». Среди записей с одинаковым названием сначала ищется
 * полностью совпавшая: повторное слияние того же файла узнаёт добавленные в прошлый раз копии,
 * а не создаёт новые. Остальные сопоставляются по порядку.
 * @returns {Array<{incoming: object, local: object|null, equal: boolean}>}
 */
function matchRecords(storeName, localList, importList, localCtx, importCtx) {
    const localKeys = identityKeysFor(storeName, localList, localCtx);
    const importKeys = identityKeysFor(storeName, importList, importCtx);
    const groups = new Map();
    localKeys.forEach((key, i) => {
        const base = baseIdentity(key);
        if (!groups.has(base)) groups.set(base, []);
        groups.get(base).push(localList[i]);
    });
    const used = new Set();
    const cache = new Map();
    const comparable = (record, ctx) => {
        if (!cache.has(record))
            cache.set(record, comparableKey(storeName, record, ctx));
        return cache.get(record);
    };
    const out = importList.map((incoming, i) => {
        const group = groups.get(baseIdentity(importKeys[i])) || [];
        const local = group.find(
            (l) => !used.has(l) && comparable(l, localCtx) === comparable(incoming, importCtx),
        );
        if (local) used.add(local);
        return { incoming, local: local || null, equal: Boolean(local) };
    });
    out.forEach((pair, i) => {
        if (pair.local) return;
        const group = groups.get(baseIdentity(importKeys[i])) || [];
        const local = group.find((l) => !used.has(l));
        if (!local) return;
        used.add(local);
        pair.local = local;
    });
    return out;
}

/**
 * Привести ключи родителей файла к ключам вашей базы по найденным парам: «вторая закладка
 * с этим названием» в файле может быть первой у вас.
 */
function alignParentKeys(localData, importData, localCtx, importCtx) {
    for (const [store, importKeys] of importCtx.parentKeys) {
        const localKeys = localCtx.parentKeys.get(store);
        if (!localKeys) continue;
        const pairs = matchRecords(
            store,
            localData[store] || [],
            importData[store] || [],
            localCtx,
            importCtx,
        );
        for (const { incoming, local } of pairs) {
            if (incoming?.id === undefined) continue;
            const id = String(incoming.id);
            if (local?.id !== undefined) importKeys.set(id, localKeys.get(String(local.id)));
            else importKeys.set(id, `new|${id}|${importKeys.get(id) || ''}`);
        }
    }
}

function analyzeStoreDiff(storeName, localRecords, importRecords, localCtx, importCtx) {
    const localList = localRecords || [];
    const pairs = matchRecords(storeName, localList, importRecords || [], localCtx, importCtx);
    const importOnly = [];
    const identical = [];
    const conflicts = [];
    const matchedLocal = new Set();
    for (const { incoming, local, equal } of pairs) {
        if (!local) {
            importOnly.push(incoming);
            continue;
        }
        matchedLocal.add(local);
        (equal ? identical : conflicts).push({
            local,
            incoming,
            kind: equal ? CONFLICT_KIND.IDENTICAL : CONFLICT_KIND.CONFLICT,
        });
    }
    const localOnly = localList.filter((r) => !matchedLocal.has(r));
    return { storeName, localOnly, importOnly, identical, conflicts };
}

/** Разделы с постоянным ключом, где вторая версия может жить рядом под новым ключом. */
const COPYABLE_FIXED_STORES = new Set(['trainingUserCurriculum', 'mentorQuizPackages']);

/** Копия под новым ключом: «тот же» учебный модуль из файла рядом с вашим. */
function fixedKeyCopy(record, taken) {
    const base = `${record.id}__copy`;
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}${n}`;
    return {
        ...clonePlain(record),
        id,
        title: `${String(record.title || 'Без названия').trim()}${COPY_TITLE_SUFFIX}`,
    };
}

/**
 * Как объединить отличающиеся записи без потерь: `combine` — сложить в одну, `both` — оставить
 * обе. Если в файле нет ничего нового по сравнению с вашей записью, это не различие.
 */
async function planLosslessConflicts(diff, localData, localCtx, importCtx) {
    const { storeName } = diff;
    if (!diff.conflicts.length) return;
    if (storeName === 'algorithms') {
        const pair = diff.conflicts[0];
        pair.auto = 'both';
        const local = extractAlgorithmsContainerRecord(pair.local);
        const incoming = extractAlgorithmsContainerRecord(pair.incoming);
        if (!local || !incoming) return;
        // Всё из файла уже у вас (например, после прошлого слияния) — это не различие.
        const { fromFile, mergedData } = mergeAlgorithmsData(local.data, incoming.data, 'keepBoth');
        const sections = Object.keys(mergedData).every((name) => name in local.data);
        if (!fromFile.size && sections) {
            diff.identical.push({ ...pair, kind: CONFLICT_KIND.IDENTICAL });
            diff.conflicts = [];
        }
        return;
    }
    const { combineRecords } = await loadCombine();
    const localList = localData[storeName] || [];
    const taken = new Set(localList.map((r) => r?.id));
    const sameAsLocal = (record, local) =>
        comparableKey(storeName, record, localCtx) === comparableKey(storeName, local, localCtx);
    const rest = [];
    for (const pair of diff.conflicts) {
        const { local, incoming } = pair;
        const blobSame =
            localCtx.fingerprints.get(local) === importCtx.fingerprints.get(incoming);
        const combined = combineRecords(storeName, local, incoming, { blobSame });
        if (combined) {
            const extras = combined.extras.filter(
                ({ storeName: target, record }) =>
                    !(localData[target] || []).some(
                        (r) => normalizeText(r?.notes) === normalizeText(record.notes),
                    ),
            );
            // Отпечаток файла привязан к исходной записи — переносим его на объединённую.
            const print = localCtx.fingerprints.get(local);
            if (print) localCtx.fingerprints.set(combined.record, print);
            // Папка и метки карточки сравниваются по именам, поэтому проверяются отдельно.
            const brings =
                storeName === 'clientAnalyticsCardMeta'
                    ? !cardAlreadyHas(local, incoming, localCtx, importCtx)
                    : !sameAsLocal(combined.record, local);
            if (!brings && !extras.length) {
                diff.identical.push({ ...pair, kind: CONFLICT_KIND.IDENTICAL });
                continue;
            }
            rest.push({ ...pair, auto: 'combine', blobSame, extras });
            continue;
        }
        if (COPYABLE_FIXED_STORES.has(storeName)) {
            const copy = fixedKeyCopy(incoming, taken);
            const plain = (r) =>
                stableJson({
                    ...comparableRecord(storeName, r, localCtx),
                    title: String(r.title || '').replace(COPY_TITLE_SUFFIX, ''),
                });
            const known = localList.find(
                (r) => String(r?.id).startsWith(`${incoming.id}__copy`) && plain(r) === plain(copy),
            );
            if (known) {
                diff.identical.push({ local: known, incoming, kind: CONFLICT_KIND.IDENTICAL });
                continue;
            }
            taken.add(copy.id);
            rest.push({ ...pair, auto: 'both', copy });
            continue;
        }
        if (storeName === 'trainingBuiltinCurriculum') {
            // Встроенный модуль один; версия из файла становится вашим учебным модулем.
            const copy = { ...fixedKeyCopy(incoming, new Set()), mode: 'textbook' };
            const known = (localData.trainingUserCurriculum || []).some((r) => r?.id === copy.id);
            if (known) {
                diff.identical.push({ ...pair, kind: CONFLICT_KIND.IDENTICAL });
                continue;
            }
            rest.push({
                ...pair,
                auto: 'combine',
                keepLocal: true,
                extras: [{ storeName: 'trainingUserCurriculum', record: copy }],
            });
            continue;
        }
        rest.push({ ...pair, auto: mergeStoreAllowsBoth(storeName) ? 'both' : 'import' });
    }
    diff.conflicts = rest;
}

/** Вложения, которые прошлое слияние уже положило к копии алгоритма, — не новые. */
function recognizeCopiedAttachments(storeDiffs, localData, fingerprints) {
    const algorithms = storeDiffs.find((d) => d.storeName === 'algorithms');
    const pair = algorithms?.conflicts[0] || algorithms?.identical[0];
    if (!pair) return;
    const probe = {
        localContainer: pair.local,
        importContainer: pair.incoming,
        mergeMode: 'keepBoth',
    };
    planAlgorithmAttachments(probe, new Map());
    if (!probe.copyIds?.size) return;
    const keyOf = (r, parentId) => `${parentId}|${r.stepIndex ?? ''}|${fingerprints.get(r)}`;
    const isAlgorithm = (r) =>
        normalizeText(r?.parentType) === 'algorithm' && fingerprints.has(r);
    for (const diff of storeDiffs) {
        if (diff.storeName !== 'screenshots' && diff.storeName !== 'pdfFiles') continue;
        const own = new Map(
            (localData[diff.storeName] || [])
                .filter(isAlgorithm)
                .map((r) => [keyOf(r, r.parentId), r]),
        );
        diff.importOnly = diff.importOnly.filter((r) => {
            const copyId = isAlgorithm(r) && probe.copyIds.get(String(r.parentId));
            const local = copyId && own.get(keyOf(r, copyId));
            if (!local) return true;
            diff.identical.push({ local, incoming: r, kind: CONFLICT_KIND.IDENTICAL });
            return false;
        });
    }
}

function cardAlreadyHas(local, incoming, localCtx, importCtx) {
    const l = comparableRecord('clientAnalyticsCardMeta', local, localCtx);
    const i = comparableRecord('clientAnalyticsCardMeta', incoming, importCtx);
    return (
        (i.folderId === undefined || l.folderId !== undefined) &&
        i.tagIds.every((t) => l.tagIds.includes(t))
    );
}

let combineModule = null;
/** Правила объединения нужны только при слиянии — не утяжеляют запуск приложения. */
const loadCombine = async () => (combineModule ||= await import('./db-merge-combine.js'));

/**
 * Ссылки, которые некуда привязать: родитель есть только в файле, а его раздел
 * не выбран, или родителя нет нигде. Такие записи не пишутся «вслепую» к чужому id.
 */
function findOrphans(storeName, records, importCtx, localCtx, stores) {
    const typeField =
        storeName === 'favorites'
            ? 'itemType'
            : storeName === 'reminders'
              ? 'contextType'
              : 'parentType';
    const idField =
        storeName === 'favorites'
            ? 'originalItemId'
            : storeName === 'reminders'
              ? 'contextId'
              : 'parentId';
    const orphans = new Map();
    for (const record of records) {
        const parentStore = parentStoreOf(record?.[typeField]);
        const id = record?.[idField];
        if (!parentStore || id === undefined || id === null || id === '') continue;
        const importKey = importCtx.parentKeys.get(parentStore)?.get(String(id));
        if (importKey) {
            if (stores.includes(parentStore)) continue;
            const localHas = [...(localCtx.parentKeys.get(parentStore)?.values() || [])].includes(
                importKey,
            );
            if (localHas) continue;
            orphans.set(record, { parentStore, reason: 'parent_not_selected' });
            continue;
        }
        if (localCtx.parentKeys.get(parentStore)?.has(String(id))) continue;
        orphans.set(record, { parentStore, reason: 'parent_missing' });
    }
    return orphans;
}

/**
 * Результат анализа merge‑операции:
 *  - per-store диффы,
 *  - версия схемы файла,
 *  - список затронутых store'ов,
 *  - предупреждения (что не будет перенесено и почему).
 */
export async function analyzeMergeData(importJsonString, options = {}) {
    const { stores = CONTENT_STORES, prefKinds = ['data', 'look'] } = options;

    let parsed;
    try {
        parsed = JSON.parse(importJsonString);
    } catch {
        throw new Error('Некорректный JSON файла слияния.');
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('Некорректный формат файла слияния.');
    const compatibility = await import('./import-export.js');
    const envelope = compatibility.extractImportDataEnvelope(parsed);
    if (!Object.keys(envelope.data).length) throw new Error('В файле нет разделов данных.');
    for (const [name, records] of Object.entries(envelope.data)) {
        if (
            !Array.isArray(records) ||
            records.some((record) => !record || typeof record !== 'object' || Array.isArray(record))
        ) {
            throw new Error(`Некорректные записи раздела «${name}».`);
        }
    }
    const integrity = compatibility.verifyBackupIntegrity(parsed, envelope.data);
    const hashes = await compatibility.verifyBackupStoreHashes(parsed, envelope.data);
    if (!integrity.ok || !hashes.ok) throw new Error('Нарушена целостность резервной копии.');
    const fileSchemaVersion = compatibility.resolveImportSchemaVersion(parsed).schemaVersion;
    const version = fileSchemaVersion.split('.').map(Number);
    const appVersion = CURRENT_SCHEMA_VERSION.split('.').map(Number);
    if (
        version.some((n) => !Number.isFinite(n)) ||
        version[0] > appVersion[0] ||
        (version[0] === appVersion[0] && (version[1] || 0) > (appVersion[1] || 0))
    ) {
        throw new Error('Схема файла новее приложения или некорректна.');
    }
    if (stores.some((name) => !CONTENT_STORES.includes(name)))
        throw new Error('Неизвестный раздел слияния.');
    const importDataRaw = compatibility.normalizeCompatibilityData(envelope.data);
    for (const name of stores) {
        const key = currentStoreConfigs.find((config) => config.name === name)?.options.keyPath;
        if (
            fixedKeyStore(name) &&
            name !== 'algorithms' &&
            (importDataRaw[name] || []).some(
                (record) => record[key] === undefined || record[key] === null,
            )
        ) {
            throw new Error(`Отсутствует ключ записи раздела «${mergeStoreHumanLabel(name)}».`);
        }
    }

    // Родительские разделы читаются только для сопоставления ссылок — их записи не меняются.
    const needsParents = stores.some(
        (s) => REFERENCE_STORES.includes(s) || s === 'bookmarks' || s === 'extLinks',
    );
    const contextStores = needsParents
        ? PARENT_CONTEXT_STORES.filter((s) => !stores.includes(s))
        : [];
    const allStores = [...stores, ...contextStores];

    const localData = await loadLocalDataForStores(allStores);
    const importData = normalizeImportDataForMerge(importDataRaw, allStores);

    const fingerprints = await computeFingerprints([localData, importData], stores);
    const localCtx = buildSideContext(localData, fingerprints);
    const importCtx = buildSideContext(importData, fingerprints);
    importCtx.fallbackParentKeys = localCtx.parentKeys;
    alignParentKeys(localData, importData, localCtx, importCtx);

    const { preferenceKind } = await loadCombine();
    // Служебные отметки этой копии приложения не переносятся; остальное — по выбранным разделам.
    const wanted = (storeName, list) =>
        storeName === 'preferences'
            ? (list || []).filter((r) => prefKinds.includes(preferenceKind(r?.id)))
            : list;
    const storeDiffs = [];
    for (const storeName of stores) {
        const diff = analyzeStoreDiff(
            storeName,
            wanted(storeName, localData[storeName]),
            wanted(storeName, importData[storeName]),
            localCtx,
            importCtx,
        );
        await planLosslessConflicts(diff, localData, localCtx, importCtx);
        storeDiffs.push(diff);
    }

    recognizeCopiedAttachments(storeDiffs, localData, fingerprints);

    // Сопоставление родителей вне выбранных разделов: id из файла → id в вашей базе.
    const contextMatches = {};
    for (const store of contextStores) {
        const diff = analyzeStoreDiff(
            store,
            localData[store],
            importData[store],
            localCtx,
            importCtx,
        );
        contextMatches[store] = [...diff.identical, ...diff.conflicts]
            .filter((p) => p.incoming?.id !== undefined && p.local?.id !== undefined)
            .map((p) => [p.incoming.id, p.local.id]);
    }

    const skipped = [];
    for (const diff of storeDiffs) {
        if (!REFERENCE_STORES.includes(diff.storeName)) continue;
        const orphans = findOrphans(
            diff.storeName,
            [...diff.importOnly, ...diff.conflicts.map((c) => c.incoming)],
            importCtx,
            localCtx,
            stores,
        );
        if (!orphans.size) continue;
        if (diff.storeName === 'reminders') {
            // Напоминание важнее своей привязки: без записи-родителя оно остаётся обычным.
            const free = (r) => ({ ...r, contextType: 'free', contextId: null });
            const known = new Set(
                [...(localData.reminders || [])].map(
                    (r) => `${normalizeText(r?.title)}|${r?.dueAt ?? ''}`,
                ),
            );
            diff.importOnly = diff.importOnly
                .filter(
                    (r) =>
                        !orphans.has(r) ||
                        !known.has(`${normalizeText(r?.title)}|${r?.dueAt ?? ''}`),
                )
                .map((r) => (orphans.has(r) ? free(r) : r));
            continue;
        }
        diff.importOnly = diff.importOnly.filter((r) => !orphans.has(r));
        diff.conflicts = diff.conflicts.filter((c) => !orphans.has(c.incoming));
        diff.skipped = [...orphans.entries()].map(([record, info]) => ({ record, ...info }));
        skipped.push(...diff.skipped.map((s) => ({ storeName: diff.storeName, ...s })));
    }

    const baseline = {};
    stores.forEach((s) => (baseline[s] = localData[s]));

    return {
        schemaVersion: fileSchemaVersion,
        expectedSchemaVersion: CURRENT_SCHEMA_VERSION,
        storesAnalyzed: stores,
        baseline,
        fingerprints,
        contextMatches,
        storeDiffs,
        skipped,
        notes: buildMergeNotes(stores, importData, skipped),
    };
}

/** Понятные пользователю предупреждения до запуска слияния. */
function buildMergeNotes(stores, importData, skipped) {
    const notes = [];
    const byReason = new Map();
    for (const s of skipped) {
        const key = `${s.storeName}|${s.reason}|${s.parentStore}`;
        byReason.set(key, (byReason.get(key) || 0) + 1);
    }
    for (const [key, count] of byReason) {
        const [storeName, reason, parentStore] = key.split('|');
        const what = mergeStoreHumanLabel(storeName).toLowerCase();
        const parent = mergeStoreHumanLabel(parentStore);
        notes.push(
            reason === 'parent_not_selected'
                ? {
                      level: 'warn',
                      scope: SCOPE_OF_STORE[parentStore],
                      text: `${what}: ${count} — относятся к записям раздела «${parent}», который не выбран. Включите его, чтобы перенести и их.`,
                  }
                : {
                      level: 'info',
                      text: `${what}: ${count} — ссылаются на записи, которых нет ни в файле, ни у вас. Они не будут перенесены.`,
                  },
        );
    }
    const shotsNotSelected = !stores.includes('screenshots');
    if (shotsNotSelected && stores.includes('bookmarks')) {
        const withShots = (importData.bookmarks || []).filter(
            (b) => Array.isArray(b?.screenshotIds) && b.screenshotIds.length,
        ).length;
        if (withShots) {
            notes.push({
                level: 'warn',
                scope: 'attachments',
                text: `закладки: у ${withShots} есть изображения. Включите «Вложения и скриншоты», чтобы перенести их вместе с закладками.`,
            });
        }
    }
    return notes;
}

/**
 * Третий контур надёжности: тот же контракт полей, что и analyzeMergeData (schemaVersion + data).
 * Используется сухим прогоном экспорта в диагностике.
 * @param {unknown} parsed
 * @returns {{ ok: boolean, message?: string }}
 */
export function validateExportedBackupShapeForMerge(parsed) {
    if (!parsed || typeof parsed !== 'object' || !parsed.data || !parsed.schemaVersion) {
        return {
            ok: false,
            message: 'Некорректный формат: ожидаются поля schemaVersion и data (как у слияния).',
        };
    }
    if (typeof parsed.data !== 'object') {
        return { ok: false, message: 'Поле data должно быть объектом.' };
    }
    return { ok: true, message: `schemaVersion=${String(parsed.schemaVersion)}` };
}

// ============================================================================
// ПРИМЕНЕНИЕ MERGE-ПЛАНА И РЕМАППИНГ ID
// ============================================================================

/**
 * Порядок применения с учётом зависимостей:
 *  - Сначала «родительские» сущности (папки и категории),
 *  - затем основные сущности (bookmarks, reglaments, extLinks),
 *  - затем ссылки 1С и аналитика (на них тоже бывают избранное и вложения),
 *  - затем favorites, reminders, pdfFiles, screenshots (ссылаются на сущности выше).
 */
const MERGE_APPLICATION_ORDER = [
    'algorithms',
    'bookmarkFolders',
    'extLinkCategories',
    'reglaments',
    'extLinks',
    'bookmarks',
    'links',
    'clientAnalyticsFiles',
    'clientAnalyticsFolders',
    'clientAnalyticsTags',
    'clientAnalyticsRecords',
    'clientAnalyticsCardMeta',
    'favorites',
    'reminders',
    'pdfFiles',
    'screenshots',
    'trainingProgress',
    'trainingSrsCards',
    'trainingWeakSpots',
    'trainingUserCurriculum',
    'trainingBuiltinCurriculum',
    'mentorQuizPackages',
    'clientData',
    'appealArchive',
    'preferences',
    'blacklistedClients',
];

const MERGE_STORE_LABELS = {
    algorithms: 'Алгоритмы',
    bookmarkFolders: 'Папки закладок',
    extLinkCategories: 'Категории внешних ссылок',
    reglaments: 'Регламенты',
    extLinks: 'Внешние ссылки',
    bookmarks: 'Закладки',
    favorites: 'Избранное',
    reminders: 'Напоминания',
    pdfFiles: 'PDF-вложения',
    screenshots: 'Снимки экрана',
    trainingProgress: 'Прогресс обучения',
    trainingSrsCards: 'SRS-карточки',
    trainingWeakSpots: 'Слабые места (обучение)',
    trainingUserCurriculum: 'Учебный план пользователя',
    trainingBuiltinCurriculum: 'Встроенный учебный план',
    mentorQuizPackages: 'Пакеты квизов',
    links: 'Ссылки 1С',
    clientData: 'Клиентские данные',
    appealArchive: 'Архив обращений',
    preferences: 'Настройки и оформление',
    blacklistedClients: 'Чёрный список',
    clientAnalyticsFiles: 'Файлы клиентской аналитики',
    clientAnalyticsFolders: 'Папки клиентской аналитики',
    clientAnalyticsTags: 'Метки клиентской аналитики',
    clientAnalyticsRecords: 'Записи клиентской аналитики',
    clientAnalyticsCardMeta: 'Папки и метки карточек клиентов',
};

function mergeStoreHumanLabel(storeName) {
    return MERGE_STORE_LABELS[storeName] || String(storeName || '');
}

/**
 * Число дискретных шагов прогресса при applyMergePlan (снимок + записи + UI-обновление).
 */
function countMergeApplyTicks(mergePlan, snapshotStoreNames) {
    const names = Array.isArray(snapshotStoreNames) ? snapshotStoreNames : [];
    let ticks = names.length;
    for (const storeName of MERGE_APPLICATION_ORDER) {
        const plan = mergePlan.perStore?.[storeName];
        if (!plan) continue;
        if (storeName === 'algorithms') {
            const localContainer = extractAlgorithmsContainerRecord(plan.localContainer);
            const importContainer = extractAlgorithmsContainerRecord(plan.importContainer);
            if (!importContainer && !localContainer) continue;
            if (!localContainer && importContainer) {
                ticks += 1;
                continue;
            }
            if (localContainer && !importContainer) continue;
            ticks += 2;
            continue;
        }
        ticks += (plan.toInsert?.length || 0) + (plan.toUpdate?.length || 0);
    }
    ticks += 1;
    return Math.max(1, ticks);
}

function cloneRecordForRollback(record) {
    return clonePlain(record);
}

async function createRollbackSnapshot(storeNames, onAfterEachStoreRead) {
    const snapshot = {};
    const list = Array.isArray(storeNames) ? storeNames : [];
    const total = list.length;
    let index = 0;
    for (const storeName of list) {
        snapshot[storeName] = await getAllFromIndexedDB(storeName);
        index += 1;
        if (typeof onAfterEachStoreRead === 'function') {
            onAfterEachStoreRead({ storeName, index, total });
        }
    }
    return snapshot;
}

async function restoreRollbackSnapshot(snapshot, storeNames) {
    for (const storeName of storeNames) {
        await clearIndexedDBStore(storeName);
        const records = Array.isArray(snapshot[storeName]) ? snapshot[storeName] : [];
        for (const record of records) {
            await saveToIndexedDB(storeName, cloneRecordForRollback(record));
        }
    }
}

/**
 * Строит начальную структуру MergePlan из результата анализа и пользовательских
 * решений по конфликтам.
 *
 * userResolutions:
 *  - perStorePolicy: { [storeName]: 'lossless' | 'keepLocal' | 'preferImport' | 'keepBoth' }
 *  - conflicts: { [storeName]: Array<{ localId, incomingId, resolution: 'auto' | 'local' | 'import' | 'both' }> }
 *
 * 'auto' ('lossless') — без потерь: версии складываются в одну запись, а если тексты разные,
 * сохраняются обе.
 */
export function buildMergePlan(analysisResult, userResolutions) {
    const { storeDiffs } = analysisResult;
    const pairsOf = (diff) =>
        [...(diff.identical || []), ...(diff.conflicts || [])]
            .filter((pair) => pair.incoming?.id !== undefined && pair.local?.id !== undefined)
            .map((pair) => [pair.incoming.id, pair.local.id]);
    const plan = {
        baseline: analysisResult.baseline,
        matchedIds: {
            ...Object.fromEntries(Object.entries(analysisResult.contextMatches || {})),
            ...Object.fromEntries(storeDiffs.map((diff) => [diff.storeName, pairsOf(diff)])),
        },
        perStore: {},
        unresolved: [],
        skipped: Array.isArray(analysisResult.skipped) ? analysisResult.skipped.length : 0,
    };

    /** Записи других разделов, которые рождаются при объединении (заметки → архив обращений). */
    const extras = [];
    /** Какие записи файла станут отдельными копиями: их вложения копируются вместе с ними. */
    const copies = new Map();
    const perStorePolicy = userResolutions?.perStorePolicy || {};
    const conflictChoices = userResolutions?.conflicts || {};

    storeDiffs.forEach((diff) => {
        const { storeName, localOnly, importOnly, conflicts } = diff;
        const storePolicy = perStorePolicy[storeName] || 'ask'; // 'ask' = только точечные решения
        const conflictResolutionList = conflictChoices[storeName] || [];
        const conflictResolutionByPair = new Map();

        conflictResolutionList.forEach((entry) => {
            conflictResolutionByPair.set(`${entry.localId}::${entry.incomingId}`, entry.resolution);
        });
        const choiceFor = (local, incoming) =>
            conflictResolutionByPair.get(conflictPairKey(local, incoming)) || storePolicy;

        const toInsert = [];
        const toUpdate = [];

        if (storeName === 'algorithms') {
            const firstConflict =
                Array.isArray(conflicts) && conflicts.length > 0 ? conflicts[0] : null;
            const localContainer = firstConflict?.local || localOnly?.[0] || null;
            const importContainer = firstConflict?.incoming || importOnly?.[0] || null;
            let mergeMode = storePolicy;
            if (firstConflict) {
                const choice = choiceFor(firstConflict.local, firstConflict.incoming);
                mergeMode =
                    {
                        local: 'keepLocal',
                        import: 'preferImport',
                        both: 'keepBoth',
                        auto: 'keepBoth',
                        lossless: 'keepBoth',
                    }[choice] || choice;
                if (!['keepLocal', 'preferImport', 'keepBoth'].includes(mergeMode)) {
                    plan.unresolved.push({
                        storeName,
                        local: firstConflict.local,
                        incoming: firstConflict.incoming,
                    });
                }
            }

            plan.perStore[storeName] = {
                storeName,
                localOnly,
                toInsert,
                toUpdate,
                mergeMode,
                localContainer,
                importContainer,
            };
            planAlgorithmAttachments(plan.perStore[storeName], copies);
            if (!localContainer && !importContainer && diff.identical?.[0]) {
                // Менять алгоритмы не нужно, но вложения должны найти копии прошлого слияния.
                const known = {
                    localContainer: diff.identical[0].local,
                    importContainer: diff.identical[0].incoming,
                    mergeMode: 'keepBoth',
                };
                planAlgorithmAttachments(known, copies);
                plan.perStore[storeName].copyIds = known.copyIds;
            }
            return;
        }

        // importOnly — всегда кандидаты на вставку
        importOnly.forEach((rec) => {
            toInsert.push({ record: rec });
        });

        // конфликты — в зависимости от глобальной/локальной политики и точечного выбора
        conflicts.forEach((pair) => {
            const { local, incoming } = pair;
            let effectiveResolution = choiceFor(local, incoming);
            if (effectiveResolution === 'auto' || effectiveResolution === 'lossless') {
                if (pair.auto === 'combine') {
                    if (!pair.keepLocal)
                        toUpdate.push({ local, incoming, combine: true, blobSame: pair.blobSame });
                    extras.push(...(pair.extras || []));
                    return;
                }
                effectiveResolution = pair.auto || 'both';
            }

            if (effectiveResolution === 'local' || effectiveResolution === 'keepLocal') {
                // Ничего не делаем – локальная запись остаётся как есть.
                return;
            }
            if (effectiveResolution === 'import' || effectiveResolution === 'preferImport') {
                toUpdate.push({ local, incoming });
                return;
            }
            if (effectiveResolution === 'both' || effectiveResolution === 'keepBoth') {
                if (!mergeStoreAllowsBoth(storeName))
                    throw new Error(
                        'Эту запись нельзя сохранить в двух экземплярах. Выберите вашу версию или версию из файла.',
                    );
                // Сохраняем локальную и добавляем ещё одну копию как новую запись.
                toInsert.push({
                    record: COPYABLE_FIXED_STORES.has(storeName)
                        ? pair.copy || fixedKeyCopy(incoming, new Set([local.id]))
                        : incoming,
                    copyOf: local,
                });
                if (incoming.id !== undefined) {
                    if (!copies.has(storeName)) copies.set(storeName, new Set());
                    copies.get(storeName).add(String(incoming.id));
                }
                return;
            }

            // Решение не принято: ничего не трогаем, но фиксируем это для интерфейса.
            plan.unresolved.push({ storeName, local, incoming });
        });

        plan.perStore[storeName] = {
            storeName,
            localOnly,
            toInsert,
            toUpdate,
        };
    });

    for (const { storeName, record } of extras) {
        plan.perStore[storeName] ||= { storeName, localOnly: [], toInsert: [], toUpdate: [] };
        plan.perStore[storeName].toInsert.push({ record });
    }
    cloneAttachmentsOfCopies(plan, storeDiffs, copies, analysisResult);

    return plan;
}

/** Какие алгоритмы файла станут копиями, а какие останутся вашими (их снимки не переносятся). */
function planAlgorithmAttachments(storePlan, copies) {
    const local = extractAlgorithmsContainerRecord(storePlan.localContainer);
    const incoming = extractAlgorithmsContainerRecord(storePlan.importContainer);
    if (!local || !incoming) return;
    const { algorithmIdMap } = mergeAlgorithmsData(local.data, incoming.data, storePlan.mergeMode);
    storePlan.copyIds = new Map(
        [...algorithmIdMap].filter(([from, to]) => String(from) !== String(to)),
    );
    copies.set('algorithms', new Set(storePlan.copyIds.keys()));
    if (storePlan.mergeMode !== 'keepLocal') return;
    const itemsOf = (data) =>
        Object.entries(data).flatMap(([name, value]) =>
            name === 'main' ? [['main', value]] : (Array.isArray(value) ? value : []).map((x) => [String(x?.id), x]),
        );
    const own = new Map(itemsOf(local.data));
    storePlan.keptLocalIds = itemsOf(incoming.data)
        .filter(([id, item]) => own.has(id) && !areRecordsSemanticallyEqual(own.get(id), item))
        .map(([id]) => id);
}

/**
 * Копия записи получает собственные копии вложений: общий снимок пропал бы у обеих записей,
 * когда удалят одну из них.
 */
function cloneAttachmentsOfCopies(plan, storeDiffs, copies, analysis) {
    const copyIds = plan.perStore.algorithms?.copyIds || new Map();
    const printOf = (r) => analysis.fingerprints?.get(r);
    const keptLocal = new Set(plan.perStore.algorithms?.keptLocalIds || []);
    const storeOf = (type) =>
        normalizeText(type) === 'algorithm' ? 'algorithms' : parentStoreOf(type);
    for (const storeName of ['pdfFiles', 'screenshots']) {
        const storePlan = plan.perStore[storeName];
        const diff = storeDiffs.find((d) => d.storeName === storeName);
        if (!storePlan || !diff) continue;
        const isCopied = (r) =>
            Boolean(copies.get(storeOf(r?.parentType))?.has(String(r?.parentId)));
        for (const { incoming } of [...diff.identical, ...diff.conflicts]) {
            if (!isCopied(incoming)) continue;
            storePlan.toUpdate = storePlan.toUpdate.filter((op) => op.incoming !== incoming);
            if (!storePlan.toInsert.some((op) => op.record === incoming))
                storePlan.toInsert.push({ record: incoming });
        }
        // Копия алгоритма осталась с прошлого слияния, и её вложения уже на месте.
        if (copyIds.size) {
            const own = new Set(
                (analysis.baseline?.[storeName] || [])
                    .filter((r) => normalizeText(r?.parentType) === 'algorithm' && printOf(r))
                    .map((r) => `${r.parentId}|${r.stepIndex ?? ''}|${printOf(r)}`),
            );
            storePlan.toInsert = storePlan.toInsert.filter(({ record: r }) => {
                if (normalizeText(r?.parentType) !== 'algorithm') return true;
                const copyId = copyIds.get(String(r.parentId));
                return !copyId || !own.has(`${copyId}|${r.stepIndex ?? ''}|${printOf(r)}`);
            });
        }
        if (storeName === 'screenshots' && keptLocal.size)
            storePlan.toInsert = storePlan.toInsert.filter(
                ({ record }) =>
                    normalizeText(record?.parentType) !== 'algorithm' ||
                    !keptLocal.has(String(record.parentId)),
            );
    }
}

/** Ключ пары «ваша запись / запись из файла» для решений по конфликтам. */
export function conflictPairKey(local, incoming) {
    const idOf = (r) => (r?.id !== undefined ? r.id : r?.section);
    return `${idOf(local)}::${idOf(incoming)}`;
}

/** Можно ли сохранить обе версии записи этого раздела. */
export function mergeStoreAllowsBoth(storeName) {
    if (storeName === 'algorithms') return true;
    // Уникальные индексы: имя категории и пара «тип + запись» в избранном.
    if (storeName === 'extLinkCategories' || storeName === 'favorites') return false;
    if (COPYABLE_FIXED_STORES.has(storeName)) return true;
    return !fixedKeyStore(storeName);
}

// ============================================================================
// ИСТОРИЯ СЛИЯНИЙ (локальный журнал в localStorage + UI в модалке)
// ============================================================================

/** @typedef {{ v: 1, id: string, completedAt: string, sourceFileName: string, fileSchemaVersion: string, newInImportFile: number, conflictCountAtAnalysis: number, identicalInAnalysis: number, plannedInserts: number, plannedUpdates: number, algorithmsOp: 'none'|'replace_container'|'merge_containers' }} DbMergeHistoryEntry */

export const DB_MERGE_HISTORY_STORAGE_KEY = 'copilot1co_db_merge_history_v1';
export const DB_MERGE_HISTORY_SESSION_EXPANDED_KEY = 'copilot1co_db_merge_history_ui_expanded';

const DB_MERGE_HISTORY_DOC_VERSION = 1;
const DB_MERGE_HISTORY_MAX_ENTRIES = 60;

function nonNegativeInt(n, fallback = 0) {
    const x = typeof n === 'number' ? n : Number(n);
    if (!Number.isFinite(x) || x < 0) return fallback;
    return Math.floor(x);
}

/**
 * Сводка по результату анализа (до решений по конфликтам).
 * @param {object|null|undefined} analysis
 */
export function summarizeMergeAnalysisStats(analysis) {
    const empty = { newInFile: 0, conflicts: 0, identical: 0, localOnly: 0 };
    if (!analysis || typeof analysis !== 'object' || !Array.isArray(analysis.storeDiffs)) {
        return empty;
    }
    let newInFile = 0;
    let conflicts = 0;
    let identical = 0;
    let localOnly = 0;
    for (const d of analysis.storeDiffs) {
        newInFile += Array.isArray(d.importOnly) ? d.importOnly.length : 0;
        conflicts += Array.isArray(d.conflicts) ? d.conflicts.length : 0;
        identical += Array.isArray(d.identical) ? d.identical.length : 0;
        localOnly += Array.isArray(d.localOnly) ? d.localOnly.length : 0;
    }
    return { newInFile, conflicts, identical, localOnly };
}

/**
 * Сводка плана слияния после решений пользователя (что реально пойдёт в apply).
 * @param {object|null|undefined} mergePlan
 */
export function summarizeMergePlanForHistory(mergePlan) {
    if (!mergePlan || typeof mergePlan !== 'object') {
        return { plannedInserts: 0, plannedUpdates: 0, algorithmsOp: 'none' };
    }
    let plannedInserts = 0;
    let plannedUpdates = 0;
    let algorithmsOp = 'none';
    const alg = mergePlan.perStore?.algorithms;
    if (alg) {
        const lc = extractAlgorithmsContainerRecord(alg.localContainer);
        const ic = extractAlgorithmsContainerRecord(alg.importContainer);
        if (ic && !lc) {
            plannedInserts += 1;
            algorithmsOp = 'replace_container';
        } else if (ic && lc) {
            algorithmsOp = 'merge_containers';
        }
    }
    for (const storeName of MERGE_APPLICATION_ORDER) {
        if (storeName === 'algorithms') continue;
        const p = mergePlan.perStore?.[storeName];
        if (!p) continue;
        plannedInserts += Array.isArray(p.toInsert) ? p.toInsert.length : 0;
        plannedUpdates += Array.isArray(p.toUpdate) ? p.toUpdate.length : 0;
    }
    return { plannedInserts, plannedUpdates, algorithmsOp };
}

/**
 * Построчная сводка плана слияния по разделам (для подтверждения и отчёта).
 * @param {object|null|undefined} mergePlan
 * @returns {Array<{ store: string, label: string, inserts: number, updates: number }>}
 */
export function summarizeMergePlanByStore(mergePlan) {
    const rows = [];
    if (!mergePlan || typeof mergePlan !== 'object') return rows;
    for (const storeName of MERGE_APPLICATION_ORDER) {
        const p = mergePlan.perStore?.[storeName];
        if (!p) continue;
        let inserts = Array.isArray(p.toInsert) ? p.toInsert.length : 0;
        let updates = Array.isArray(p.toUpdate) ? p.toUpdate.length : 0;
        if (storeName === 'algorithms') {
            const lc = extractAlgorithmsContainerRecord(p.localContainer);
            const ic = extractAlgorithmsContainerRecord(p.importContainer);
            if (ic && !lc) inserts += 1;
            else if (ic && lc) updates += 1;
        }
        if (inserts > 0 || updates > 0) {
            rows.push({
                store: storeName,
                label: mergeStoreHumanLabel(storeName),
                inserts,
                updates,
            });
        }
    }
    return rows;
}

/**
 * Текстовый отчёт о слиянии (сохраняется пользователем в файл).
 * @param {{ sourceFileName?: string, analysis?: object, mergePlan?: object, completedAt?: string, backupOutcome?: string }} args
 * @returns {string}
 */
export function buildMergeReportText(args) {
    const a = args || {};
    const stats = summarizeMergeAnalysisStats(a.analysis);
    const rows = summarizeMergePlanByStore(a.mergePlan);
    const when = a.completedAt || new Date().toISOString();
    const lines = [
        'ОТЧЁТ О СЛИЯНИИ БАЗЫ ДАННЫХ — Copilot 1СО',
        `Дата: ${when}`,
        `Файл: ${a.sourceFileName || 'Файл без имени'}`,
        `Версия схемы файла: ${a.analysis?.schemaVersion ?? '—'}`,
        `Резервная копия перед слиянием: ${
            a.backupOutcome === 'skipped_by_user'
                ? 'пропущена пользователем'
                : 'создана или не требовалась по настройкам'
        }`,
        '',
        `Анализ: новых в файле ${stats.newInFile}, конфликтов ${stats.conflicts}, одинаковых ${stats.identical}, только локальных ${stats.localOnly}`,
        '',
        'Применено по разделам (добавлено / обновлено):',
    ];
    if (rows.length === 0) lines.push('  изменений нет');
    rows.forEach((r) => lines.push(`  ${r.label}: +${r.inserts} / ~${r.updates}`));
    const total = rows.reduce((acc, r) => ({ i: acc.i + r.inserts, u: acc.u + r.updates }), {
        i: 0,
        u: 0,
    });
    lines.push(
        '',
        `Итого: добавлено ${total.i}, обновлено ${total.u}. Удалений слияние не выполняет.`,
    );
    const skipped = Array.isArray(a.analysis?.skipped) ? a.analysis.skipped.length : 0;
    if (skipped)
        lines.push(
            `Не перенесено (запись, к которой они относятся, не входит в слияние): ${skipped}.`,
        );
    (a.analysis?.notes || []).forEach((n) => lines.push(`Примечание: ${n.text}`));
    return lines.join('\n');
}

/**
 * @param {{ sourceFileName?: string, analysis: object, mergePlan: object, completedAt?: string }} args
 * @returns {DbMergeHistoryEntry}
 */
export function buildMergeHistoryEntry(args) {
    const analysis = args?.analysis;
    const mergePlan = args?.mergePlan;
    const rawName = typeof args?.sourceFileName === 'string' ? args.sourceFileName.trim() : '';
    const completedAt =
        typeof args?.completedAt === 'string' && args.completedAt.trim()
            ? args.completedAt.trim()
            : new Date().toISOString();
    const ast = summarizeMergeAnalysisStats(analysis);
    const pl = summarizeMergePlanForHistory(mergePlan);
    return {
        v: 1,
        id: newMergeHistoryEntryId(),
        completedAt,
        sourceFileName: rawName || 'Файл без имени',
        fileSchemaVersion:
            analysis && typeof analysis.schemaVersion === 'string'
                ? analysis.schemaVersion
                : String(analysis?.schemaVersion ?? ''),
        newInImportFile: nonNegativeInt(ast.newInFile),
        conflictCountAtAnalysis: nonNegativeInt(ast.conflicts),
        identicalInAnalysis: nonNegativeInt(ast.identical),
        plannedInserts: nonNegativeInt(pl.plannedInserts),
        plannedUpdates: nonNegativeInt(pl.plannedUpdates),
        algorithmsOp:
            pl.algorithmsOp === 'replace_container' || pl.algorithmsOp === 'merge_containers'
                ? pl.algorithmsOp
                : 'none',
    };
}

function newMergeHistoryEntryId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `mh_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeStoredMergeHistoryEntry(raw) {
    if (!raw || typeof raw !== 'object' || raw.v !== 1) return null;
    const id =
        typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : newMergeHistoryEntryId();
    const completedAt = typeof raw.completedAt === 'string' ? raw.completedAt.trim() : '';
    if (!completedAt) return null;
    const sourceFileName =
        typeof raw.sourceFileName === 'string' && raw.sourceFileName.trim()
            ? raw.sourceFileName.trim()
            : 'Файл без имени';
    const fileSchemaVersion =
        typeof raw.fileSchemaVersion === 'string'
            ? raw.fileSchemaVersion
            : String(raw.fileSchemaVersion ?? '');
    return {
        v: 1,
        id,
        completedAt,
        sourceFileName,
        fileSchemaVersion,
        newInImportFile: nonNegativeInt(raw.newInImportFile),
        conflictCountAtAnalysis: nonNegativeInt(raw.conflictCountAtAnalysis),
        identicalInAnalysis: nonNegativeInt(raw.identicalInAnalysis),
        plannedInserts: nonNegativeInt(raw.plannedInserts),
        plannedUpdates: nonNegativeInt(raw.plannedUpdates),
        algorithmsOp:
            raw.algorithmsOp === 'replace_container' || raw.algorithmsOp === 'merge_containers'
                ? raw.algorithmsOp
                : 'none',
    };
}

/**
 * @param {{ getItem: (k: string) => string|null }} storageLike
 * @returns {DbMergeHistoryEntry[]}
 */
export function loadMergeHistoryEntries(storageLike) {
    const storage = storageLike ?? globalThis.localStorage;
    if (!storage || typeof storage.getItem !== 'function') return [];
    try {
        const raw = storage.getItem(DB_MERGE_HISTORY_STORAGE_KEY);
        if (!raw) return [];
        const doc = JSON.parse(raw);
        if (
            !doc ||
            typeof doc !== 'object' ||
            doc.v !== DB_MERGE_HISTORY_DOC_VERSION ||
            !Array.isArray(doc.entries)
        ) {
            return [];
        }
        return doc.entries.map(normalizeStoredMergeHistoryEntry).filter(Boolean);
    } catch {
        return [];
    }
}

/**
 * @param {DbMergeHistoryEntry[]} entries
 * @param {{ setItem: (k: string, v: string) => void }} storageLike
 */
function saveMergeHistoryEntries(entries, storageLike) {
    const storage = storageLike ?? globalThis.localStorage;
    if (!storage || typeof storage.setItem !== 'function') return;
    const trimmed = entries.slice(0, DB_MERGE_HISTORY_MAX_ENTRIES);
    const doc = { v: DB_MERGE_HISTORY_DOC_VERSION, entries: trimmed };
    storage.setItem(DB_MERGE_HISTORY_STORAGE_KEY, JSON.stringify(doc));
}

/**
 * @param {DbMergeHistoryEntry} entry
 * @param {{ getItem: (k: string) => string|null, setItem: (k: string, v: string) => void }} storageLike
 */
export function appendMergeHistoryEntry(entry, storageLike) {
    if (!entry || entry.v !== 1) return;
    const normalized = normalizeStoredMergeHistoryEntry(entry);
    if (!normalized) return;
    const storage = storageLike ?? globalThis.localStorage;
    const prev = loadMergeHistoryEntries(storage);
    const next = [normalized, ...prev.filter((e) => e.id !== normalized.id)].slice(
        0,
        DB_MERGE_HISTORY_MAX_ENTRIES,
    );
    try {
        saveMergeHistoryEntries(next, storage);
    } catch (e) {
        console.warn('[DbMerge] Не удалось сохранить историю слияний:', e);
    }
}

function formatMergeHistoryAlgorithmsLine(algorithmsOp) {
    if (algorithmsOp === 'replace_container') return 'Алгоритмы: подстановка импорта';
    if (algorithmsOp === 'merge_containers') return 'Алгоритмы: объединение';
    return '';
}

function renderMergeHistoryListInto(ulEl, emptyEl, entries) {
    if (!ulEl) return;
    ulEl.innerHTML = '';
    if (!entries.length) {
        emptyEl?.classList.remove('hidden');
        return;
    }
    emptyEl?.classList.add('hidden');
    const frag = document.createDocumentFragment();
    for (const entry of entries) {
        const li = document.createElement('li');
        li.className = 'db-merge-history-item';
        const dt = new Date(entry.completedAt);
        const when = Number.isNaN(dt.getTime())
            ? '—'
            : dt.toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'medium' });
        const algLine = formatMergeHistoryAlgorithmsLine(entry.algorithmsOp);
        const schemaLine = entry.fileSchemaVersion
            ? `Версия схемы файла: ${escapeHtml(entry.fileSchemaVersion)}`
            : '';
        li.innerHTML = `
            <div class="db-merge-history-item-head">
                <span class="db-merge-history-item-time">${escapeHtml(when)}</span>
            </div>
            <div class="db-merge-history-item-file" title="${escapeHtml(entry.sourceFileName)}">
                <i class="fas fa-database" aria-hidden="true"></i>
                <span class="db-merge-history-item-file-name">${escapeHtml(entry.sourceFileName)}</span>
            </div>
            <div class="db-merge-history-item-metrics">
                <span>Новых в файле: <strong>${entry.newInImportFile}</strong></span>
                <span class="db-merge-history-item-sep">·</span>
                <span>Вставок по плану: <strong>${entry.plannedInserts}</strong></span>
                <span class="db-merge-history-item-sep">·</span>
                <span>Обновлений: <strong>${entry.plannedUpdates}</strong></span>
            </div>
            <div class="db-merge-history-item-meta">
                <span>Конфликтов при анализе: ${entry.conflictCountAtAnalysis}</span>
                <span class="db-merge-history-item-sep">·</span>
                <span>Совпадений: ${entry.identicalInAnalysis}</span>
            </div>
            ${schemaLine ? `<div class="db-merge-history-item-schema">${schemaLine}</div>` : ''}
            ${algLine ? `<div class="db-merge-history-item-alg">${escapeHtml(algLine)}</div>` : ''}
        `;
        frag.appendChild(li);
    }
    ulEl.appendChild(frag);
}

/**
 * Применяет MergePlan к IndexedDB с учётом зависимостей и ремаппинга ID.
 * Ожидается, что перед вызовом выполнен анализ и пользователь подтвердил
 * решения по конфликтам.
 *
 * @param {object} mergePlan
 * @param {{ onProgress?: (evt: object) => void }} [options] — onProgress: детальный прогресс (снимок, записи, UI).
 * @returns {Promise<boolean>}
 */
export async function applyMergePlan(mergePlan, options = {}) {
    if (!State.db) {
        throw new Error('База данных не инициализирована, слияние невозможно.');
    }
    if (!mergePlan || typeof mergePlan !== 'object') {
        throw new Error('Некорректный mergePlan.');
    }

    const idMapping = {
        algorithms: new Map(),
        bookmarkFolders: new Map(),
        extLinkCategories: new Map(),
        reglaments: new Map(),
        extLinks: new Map(),
        bookmarks: new Map(),
    };
    for (const [name, pairs] of Object.entries(mergePlan.matchedIds || {}))
        idMapping[name] = new Map(pairs);

    const withOverlay = async (fn, label) => {
        try {
            if (deps.loadingOverlayManager?.show) {
                deps.loadingOverlayManager.show(`Слияние данных: ${label || ''}`);
            }
            return await fn();
        } finally {
            if (deps.loadingOverlayManager?.hide) {
                deps.loadingOverlayManager.hide();
            }
        }
    };

    const storesWithChanges = MERGE_APPLICATION_ORDER.filter((storeName) => {
        const plan = mergePlan.perStore?.[storeName];
        if (!plan) return false;
        if (storeName === 'algorithms') {
            return !!(plan.localContainer || plan.importContainer);
        }
        return (plan.toInsert?.length || 0) > 0 || (plan.toUpdate?.length || 0) > 0;
    });
    // Новые снимки дописываются в свои закладки и шаги алгоритмов, даже если те не менялись.
    if (mergePlan.perStore?.screenshots?.toInsert?.length) {
        const types = new Set(
            mergePlan.perStore.screenshots.toInsert.map((op) =>
                normalizeText(op.record?.parentType),
            ),
        );
        const need = [
            types.has('bookmark') ? 'bookmarks' : null,
            types.has('algorithm') ? 'algorithms' : null,
        ].filter(Boolean);
        for (const name of need) {
            if (storesWithChanges.includes(name)) continue;
            if (typeof State.db?.transaction === 'function') storesWithChanges.push(name);
        }
    }
    const canCreateRollbackSnapshot =
        State.db &&
        State.db.objectStoreNames &&
        typeof State.db.objectStoreNames.contains === 'function';

    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const totalTicks = countMergeApplyTicks(mergePlan, storesWithChanges);
    let doneTicks = 0;

    const bump = (partial) => {
        doneTicks = Math.min(doneTicks + 1, totalTicks);
        const applyPercent = Math.min(100, Math.round((doneTicks / totalTicks) * 100));
        if (onProgress) {
            onProgress({
                applyPercent,
                doneTicks,
                totalTicks,
                ...partial,
            });
        }
    };

    /** Что записано из файла: по этому списку в конце исправляются ссылки между записями. */
    const touched = [];
    /** Алгоритмы, пришедшие из файла (их снимки и ссылки — с номерами той базы). */
    const algorithmsFromFile = new Set();
    const writeAndBump = async (storeName, record, meta = {}) => {
        const res = await writeRecord(storeName, record);
        const human = mergeStoreHumanLabel(storeName);
        const { op = 'write', index, total, detail } = meta;
        let line = detail;
        if (!line) {
            if (op === 'insert' && index && total) {
                line = `${human}: вставка ${index}/${total} · перенос в IndexedDB (новый ключ)`;
            } else if (op === 'update' && index && total) {
                line = `${human}: обновление ${index}/${total} · IndexedDB put (локальный id сохранён)`;
            } else {
                line = `${human}: запись · IndexedDB put`;
            }
        }
        bump({
            phase: 'indexeddb_write',
            storeName,
            op,
            detail: line,
        });
        return res;
    };

    const atomic = typeof State.db.transaction === 'function';
    const rollbackSnapshot = canCreateRollbackSnapshot
        ? await createRollbackSnapshot(storesWithChanges, ({ storeName, index, total }) => {
              bump({
                  phase: 'rollback_snapshot',
                  storeName,
                  detail: `Снимок для отката: чтение «${mergeStoreHumanLabel(
                      storeName,
                  )}» из IndexedDB (${index}/${total})`,
              });
          })
        : {};

    const workspace = atomic
        ? createMergeWorkspace(
              State.db,
              Object.fromEntries(
                  storesWithChanges.map((name) => [
                      name,
                      mergePlan.baseline?.[name] || rollbackSnapshot[name] || [],
                  ]),
              ),
              currentStoreConfigs,
          )
        : null;
    const writeRecord = workspace ? workspace.put : saveToIndexedDB;
    const readRecord = workspace ? workspace.get : getFromIndexedDB;

    const applyForStore = async (storeName, storePlan) => {
        if (!storePlan) return;

        const getMappedValue = (mapping, originalValue) => {
            if (typeof originalValue === 'undefined' || originalValue === null) return undefined;
            if (mapping.has(originalValue)) {
                return mapping.get(originalValue);
            }
            const asString = String(originalValue);
            if (mapping.has(asString)) {
                return mapping.get(asString);
            }
            const asNumber = Number(originalValue);
            if (asString.trim() !== '' && Number.isFinite(asNumber) && mapping.has(asNumber)) {
                return mapping.get(asNumber);
            }
            return undefined;
        };

        const mapParentEntityId = (parentType, parentId) => {
            const normalizedType = normalizeText(parentType);
            if (normalizedType === 'algorithm') {
                return getMappedValue(idMapping.algorithms, parentId) ?? parentId;
            }
            const store = parentStoreOf(normalizedType);
            return store && idMapping[store]
                ? (getMappedValue(idMapping[store], parentId) ?? parentId)
                : parentId;
        };

        if (storeName === 'algorithms') {
            storePlan.copyIds?.forEach((to, from) => idMapping.algorithms.set(String(from), to));
            const localContainer = extractAlgorithmsContainerRecord(storePlan.localContainer);
            const importContainer = extractAlgorithmsContainerRecord(storePlan.importContainer);

            if (!importContainer && !localContainer) {
                return;
            }

            if (!localContainer && importContainer) {
                for (const [name, value] of Object.entries(importContainer.data)) {
                    if (name === 'main') algorithmsFromFile.add('main');
                    else if (Array.isArray(value))
                        value.forEach((x) => algorithmsFromFile.add(String(x?.id)));
                }
                await writeAndBump('algorithms', importContainer, {
                    op: 'insert',
                    detail: `${mergeStoreHumanLabel(
                        'algorithms',
                    )}: полная замена контейнера импортируемой версией · IndexedDB`,
                });
                return;
            }

            if (localContainer && !importContainer) {
                return;
            }

            bump({
                phase: 'algorithms_merge_compute',
                detail: `${mergeStoreHumanLabel(
                    'algorithms',
                )}: вычисление объединения в памяти (сопоставление id и ссылок между блоками)…`,
            });
            const { mergedData, algorithmIdMap, fromFile } = mergeAlgorithmsData(
                localContainer?.data,
                importContainer?.data,
                storePlan.mergeMode,
            );
            algorithmIdMap.forEach((mappedId, originalId) => {
                idMapping.algorithms.set(String(originalId), mappedId);
            });
            fromFile.forEach((id) => algorithmsFromFile.add(id));

            await writeAndBump(
                'algorithms',
                {
                    section: 'all',
                    data: mergedData,
                },
                {
                    op: 'update',
                    detail: `${mergeStoreHumanLabel(
                        'algorithms',
                    )}: запись объединённого графа в IndexedDB`,
                },
            );
            return;
        }

        const inserts = storePlan.toInsert || [];
        const updates = storePlan.toUpdate || [];
        if (!idMapping[storeName]) idMapping[storeName] = new Map();
        const mapped = (name, value) => getMappedValue(idMapping[name] || new Map(), value) ?? value;

        /** Ссылки записи из файла на другие записи → номера в вашей базе. */
        const remapReferences = (source) => {
            const record = { ...source };
            switch (storeName) {
                case 'bookmarks':
                    if (record.folder !== undefined)
                        record.folder = mapped('bookmarkFolders', record.folder);
                    break;
                case 'extLinks':
                    if (record.category !== undefined)
                        record.category = mapped('extLinkCategories', record.category);
                    break;
                case 'favorites':
                    record.originalItemId = String(
                        mapParentEntityId(record.itemType, record.originalItemId),
                    );
                    break;
                case 'reminders':
                    if (!isBlank(record.contextId))
                        record.contextId = String(
                            mapParentEntityId(record.contextType, record.contextId),
                        );
                    break;
                case 'pdfFiles':
                case 'screenshots':
                    record.parentId = mapParentEntityId(record.parentType, record.parentId);
                    if (storeName === 'pdfFiles') {
                        record.parentId = String(record.parentId);
                        record.parentKey = `${record.parentType}:${record.parentId}`;
                    }
                    break;
                case 'clientAnalyticsRecords':
                    record.sourceFileId = mapped('clientAnalyticsFiles', record.sourceFileId);
                    break;
                case 'clientAnalyticsCardMeta': {
                    if (!isBlank(record.folderId))
                        record.folderId = mapped('clientAnalyticsFolders', record.folderId);
                    if (Array.isArray(record.tagIds))
                        record.tagIds = record.tagIds.map((id) => mapped('clientAnalyticsTags', id));
                    // Карточка без ИНН держится за номер своей записи.
                    const rec = /^rec:(.+)$/.exec(String(record.id));
                    if (rec) record.id = `rec:${mapped('clientAnalyticsRecords', rec[1])}`;
                    break;
                }
                case 'preferences':
                    if (record.id === 'bookmarkSavedFilters' && Array.isArray(record.items))
                        record.items = record.items.map((f) =>
                            isBlank(f?.folder)
                                ? f
                                : { ...f, folder: String(mapped('bookmarkFolders', f.folder)) },
                        );
                    break;
                default:
            }
            return HAS_BLOB.has(storeName) ? restoreBlobField(record, storeName) : record;
        };

        for (let i = 0; i < inserts.length; i++) {
            const source = inserts[i].record;
            const record = remapReferences(source);
            if (!fixedKeyStore(storeName)) delete record.id;
            delete record._id;
            const newId = await writeAndBump(storeName, record, {
                op: 'insert',
                index: i + 1,
                total: inserts.length,
            });
            if (source.id !== undefined) idMapping[storeName].set(source.id, newId);
            touched.push({ storeName, key: newId, incoming: source });
        }
        for (let i = 0; i < updates.length; i++) {
            const { local, incoming, combine, blobSame } = updates[i];
            let record = { ...remapReferences(incoming), id: local.id };
            if (combine) {
                const { combineRecords } = await loadCombine();
                // Закладка объединяется в самом конце, когда известны новые номера снимков.
                record =
                    storeName === 'bookmarks'
                        ? { ...local }
                        : combineRecords(storeName, local, record, { blobSame })?.record || local;
            }
            await writeAndBump(storeName, record, {
                op: 'update',
                index: i + 1,
                total: updates.length,
            });
            if (incoming.id !== undefined) idMapping[storeName].set(incoming.id, local.id);
            touched.push({ storeName, key: local.id, incoming, local, combine });
        }
    };

    /**
     * Закладки и шаги алгоритмов из файла ссылаются на снимки по номерам той базы. Здесь они
     * получают номера вашей; ссылки, которым ничего не соответствует, убираются — иначе
     * запись показала бы чужой снимок с тем же номером. Новые снимки уже существующей записи
     * добавляются в её список.
     */
    const relinkScreenshots = async () => {
        const shotMap = idMapping.screenshots || new Map();
        const byParent = new Map();
        for (const t of touched) {
            if (t.storeName !== 'screenshots' || t.local) continue;
            const type = normalizeText(t.incoming.parentType);
            const own = await readRecord('screenshots', t.key);
            const parent = `${type}|${String(own?.parentId ?? t.incoming.parentId)}`;
            if (!byParent.has(parent)) byParent.set(parent, []);
            byParent.get(parent).push({ key: t.key, oldId: t.incoming.id, step: own?.stepIndex });
        }
        const numberOr = (sid) =>
            shotMap.get(sid) ?? shotMap.get(Number(sid)) ?? shotMap.get(String(sid));
        /** Сначала снимки самой записи (у копии — свои), затем общие совпадения. */
        const mapperFor = (parent) => {
            const own = new Map(
                (byParent.get(parent) || []).map((x) => [String(x.oldId), x.key]),
            );
            return (sid) => own.get(String(sid)) ?? numberOr(sid);
        };
        const uniqueIds = (ids) => [...new Set(ids.filter((v) => v !== undefined && v !== null))];

        const bookmarkJobs = new Map();
        for (const t of touched)
            if (t.storeName === 'bookmarks') bookmarkJobs.set(String(t.key), t);
        for (const parent of byParent.keys()) {
            const [type, id] = parent.split('|');
            if (type === 'bookmark' && !bookmarkJobs.has(id))
                bookmarkJobs.set(id, { key: Number.isFinite(Number(id)) ? Number(id) : id });
        }
        for (const [id, job] of bookmarkJobs) {
            const bm = await readRecord('bookmarks', job.key);
            if (!bm) continue;
            const parent = `bookmark|${id}`;
            const mapShot = mapperFor(parent);
            const added = (byParent.get(parent) || []).map((x) => x.key);
            let next = { ...bm };
            if (job.incoming) {
                const theirs = { ...job.incoming };
                if (typeof theirs.descriptionHtml === 'string')
                    theirs.descriptionHtml = relinkInlineShots(theirs.descriptionHtml, mapShot);
                const theirShots = (
                    Array.isArray(theirs.screenshotIds) ? theirs.screenshotIds : []
                ).map(mapShot);
                if (job.combine) {
                    const { combineRecords } = await loadCombine();
                    next = combineRecords('bookmarks', job.local, theirs)?.record || next;
                    next.screenshotIds = uniqueIds([
                        ...(job.local.screenshotIds || []),
                        ...theirShots,
                        ...added,
                    ]);
                } else {
                    if (theirs.descriptionHtml !== undefined)
                        next.descriptionHtml = theirs.descriptionHtml;
                    next.screenshotIds = uniqueIds([...theirShots, ...added]);
                }
            } else {
                next.screenshotIds = uniqueIds([...(bm.screenshotIds || []), ...added]);
            }
            if (!next.screenshotIds.length && !('screenshotIds' in bm)) delete next.screenshotIds;
            if (stableJson(next) === stableJson(bm)) continue;
            await writeAndBump('bookmarks', next, {
                op: 'update',
                detail: 'Закладки: привязка изображений к снимкам вашей базы',
            });
        }

        // Шаги алгоритмов.
        const container = await readRecord('algorithms', 'all');
        if (!container?.data) return;
        const data = clonePlain(container.data);
        let changed = false;
        const relinkItem = (item, itemId) => {
            const parent = `algorithm|${itemId}`;
            const mapShot = mapperFor(parent);
            const foreign = algorithmsFromFile.has(String(itemId));
            const added = byParent.get(parent) || [];
            if (!foreign && !added.length) return;
            (Array.isArray(item?.steps) ? item.steps : []).forEach((step, index) => {
                if (!step || typeof step !== 'object') return;
                const before = Array.isArray(step.screenshotIds) ? step.screenshotIds : [];
                const after = uniqueIds([
                    ...(foreign ? before.map(mapShot) : before),
                    ...added.filter((x) => Number(x.step) === index).map((x) => x.key),
                ]);
                if (JSON.stringify(after) === JSON.stringify(before)) return;
                changed = true;
                if (after.length) step.screenshotIds = after;
                else delete step.screenshotIds;
            });
        };
        for (const [name, value] of Object.entries(data)) {
            if (name === 'main') relinkItem(value, 'main');
            else if (Array.isArray(value)) value.forEach((item) => relinkItem(item, item?.id));
        }
        if (changed)
            await writeAndBump(
                'algorithms',
                { ...container, data },
                { op: 'update', detail: 'Алгоритмы: привязка изображений шагов' },
            );
    };

    /**
     * Внутренние ссылки «#app/…» в текстах из файла: номер записи той базы → номер в вашей.
     * Без этого ссылка открывала бы у вас другую запись.
     */
    const relinkAppLinks = async () => {
        const remapText = (text) =>
            text.replace(APP_LINK_RE, (all, type, section, id, query = '') => {
                const store = APP_LINK_STORES[type];
                const raw = safeDecode(id);
                const to = store ? mapId(idMapping[store], raw) : undefined;
                const nextId = to === undefined ? id : encodeURIComponent(String(to));
                const nextQuery = query.replace(/([?&]c=)([^&]+)/, (m, head, cat) => {
                    const c = mapId(idMapping.extLinkCategories, safeDecode(cat));
                    return type === 'extLink' && c !== undefined
                        ? `${head}${encodeURIComponent(String(c))}`
                        : m;
                });
                return `#app/${type}/${section}/${nextId}${nextQuery}`;
            });
        const walk = (value) => {
            if (typeof value === 'string') return value.includes('#app/') ? remapText(value) : value;
            if (Array.isArray(value)) return value.map(walk);
            if (value && typeof value === 'object' && !(value instanceof Blob)) {
                if (Object.getPrototypeOf(value) !== Object.prototype) return value;
                return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
            }
            return value;
        };
        for (const t of touched) {
            // Объединённая запись могла сохранить ваш текст — его ссылки уже верны.
            const ownText = t.combine && t.local ? JSON.stringify(plainOnly(t.local)) : '';
            if (!JSON.stringify(plainOnly(t.incoming)).includes('#app/')) continue;
            const row = await readRecord(t.storeName, t.key);
            if (!row) continue;
            const next = Object.fromEntries(
                Object.entries(row).map(([k, v]) => [
                    k,
                    ownText && typeof v === 'string' && v === t.local[k] ? v : walk(v),
                ]),
            );
            if (stableJson(next) !== stableJson(row))
                await writeAndBump(t.storeName, next, {
                    op: 'update',
                    detail: 'Внутренние ссылки: переход к записям вашей базы',
                });
        }
        if (!algorithmsFromFile.size) return;
        const container = await readRecord('algorithms', 'all');
        if (!container?.data) return;
        const data = Object.fromEntries(
            Object.entries(container.data).map(([name, value]) => {
                if (name === 'main') return [name, algorithmsFromFile.has('main') ? walk(value) : value];
                if (!Array.isArray(value)) return [name, value];
                return [
                    name,
                    value.map((x) => (algorithmsFromFile.has(String(x?.id)) ? walk(x) : x)),
                ];
            }),
        );
        if (JSON.stringify(data) !== JSON.stringify(container.data))
            await writeAndBump(
                'algorithms',
                { ...container, data },
                { op: 'update', detail: 'Алгоритмы: внутренние ссылки' },
            );
    };

    try {
        await withOverlay(async () => {
            for (const storeName of MERGE_APPLICATION_ORDER) {
                await applyForStore(storeName, mergePlan.perStore[storeName]);
            }
            if (workspace) {
                await relinkScreenshots();
                await relinkAppLinks();
            }
            await workspace?.commit();
        }, 'применение плана');
    } catch (applyError) {
        console.error('[DbMerge] Ошибка применения плана. Запуск аварийного отката...', applyError);
        if (canCreateRollbackSnapshot && !atomic) {
            try {
                await withOverlay(async () => {
                    await restoreRollbackSnapshot(rollbackSnapshot, storesWithChanges);
                }, 'аварийное восстановление');
                deps.showNotification?.(
                    'Слияние прервано, данные восстановлены из предслияльного снимка.',
                    'warning',
                );
            } catch (rollbackError) {
                console.error(
                    '[DbMerge] Ошибка аварийного отката после сбоя merge:',
                    rollbackError,
                );
                deps.showNotification?.(
                    'Слияние завершилось ошибкой, и откат не удался. Восстановите базу из резервной копии.',
                    'error',
                );
            }
        }
        throw applyError;
    }

    try {
        bump({
            phase: 'ui_refresh',
            detail: 'Обновление интерфейса: закладки, внешние ссылки, регламенты, напоминания; перестроение поискового индекса…',
        });
        // Алгоритмы пишутся в БД напрямую — перечитываем в память, иначе следующее сохранение затрёт merge
        await deps.loadFromIndexedDB?.();
        await Promise.all([
            deps.loadBookmarks?.(),
            deps.loadExtLinks?.(),
            deps.loadCibLinks?.(),
            deps.renderReglamentCategories?.(),
            deps.renderRemindersPage?.(),
        ]);
        if (deps.buildInitialSearchIndex) {
            await deps.buildInitialSearchIndex();
        } else if (deps.initSearchSystem) {
            await deps.initSearchSystem();
        }
        deps.showNotification?.('Слияние баз данных успешно завершено.', 'success');
    } catch (e) {
        console.error('[DbMerge] Ошибка при обновленении UI/поиска после merge:', e);
        deps.showNotification?.(
            'Слияние выполнено, но обновление интерфейса завершилось с ошибкой. Проверьте консоль.',
            'warning',
        );
    }

    return true;
}

/** Перепривязка `<figure data-shot>`: известный снимок — новый id, неизвестный — фигура убирается. */
export function relinkInlineShots(html, mapShot) {
    if (typeof html !== 'string' || !html) return html;
    return html.replace(
        /<figure\b[^>]*?\sdata-shot="(\d+)"[^>]*>[\s\S]*?<\/figure>/gi,
        (all, id) => {
            const mapped = mapShot(id);
            if (mapped === undefined || mapped === null || !/^[1-9]\d{0,12}$/.test(String(mapped)))
                return '';
            return all.replace(/(\sdata-shot=")\d+(")/, `$1${String(mapped)}$2`);
        },
    );
}

const HAS_BLOB = new Set(['pdfFiles', 'screenshots', 'clientAnalyticsFiles']);
const isBlank = (v) => v === undefined || v === null || v === '';
const APP_LINK_RE =
    /#app\/([A-Za-z_]+)\/([^/?#\s"'<>()]+)\/([^/?#\s"'<>()]+)(\?[^#\s"'<>()]*)?/g;
/** Тип внутренней ссылки → хранилище записи, на которую она ведёт. */
const APP_LINK_STORES = {
    algorithm: 'algorithms',
    bookmark: 'bookmarks',
    bookmark_note: 'bookmarks',
    bookmarkFolder: 'bookmarkFolders',
    reglament: 'reglaments',
    extLink: 'extLinks',
    extLinkCategory: 'extLinkCategories',
    link: 'links',
    blacklistedClient: 'blacklistedClients',
    clientAnalyticsRecord: 'clientAnalyticsRecords',
    reminder: 'reminders',
};
const safeDecode = (v) => {
    try {
        return decodeURIComponent(v);
    } catch {
        return v;
    }
};
const mapId = (map, id) => map?.get(id) ?? map?.get(Number(id)) ?? map?.get(String(id));
/** Запись без вложенных файлов — для поиска по тексту. */
const plainOnly = (r) => ({ ...r, blob: undefined });

const CONFLICT_DIFF_IGNORED_FIELDS = new Set(['id', '_id', 'dateAdded', 'createdAt', 'updatedAt']);

function stableNormalizeValue(value) {
    if (Array.isArray(value)) {
        return value.map((item) => stableNormalizeValue(item));
    }
    if (value && typeof value === 'object') {
        const normalized = {};
        Object.keys(value)
            .sort()
            .forEach((key) => {
                normalized[key] = stableNormalizeValue(value[key]);
            });
        return normalized;
    }
    return value;
}

function areFieldValuesEqual(leftValue, rightValue) {
    return (
        JSON.stringify(stableNormalizeValue(leftValue)) ===
        JSON.stringify(stableNormalizeValue(rightValue))
    );
}

function truncateForConflictUi(text, maxLength = 220) {
    const value = String(text ?? '');
    if (value.length <= maxLength) return value;
    return `${value.slice(0, maxLength - 1)}…`;
}

function formatConflictValueForUi(value, depth = 0) {
    if (value === null || typeof value === 'undefined') return '—';
    if (typeof value === 'string') {
        const compact = value.trim().replace(/\s+/g, ' ');
        return compact || '—';
    }
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (Array.isArray(value)) {
        if (value.length === 0) return 'Пустой список';
        if (depth >= 1) return `${value.length} элемент(ов)`;
        const formatted = value
            .slice(0, 4)
            .map((item) => formatConflictValueForUi(item, depth + 1))
            .join(' | ');
        const suffix = value.length > 4 ? ` | … (+${value.length - 4})` : '';
        return `${formatted}${suffix}`;
    }
    if (typeof value === 'object') {
        const entries = Object.entries(value);
        if (entries.length === 0) return 'Пустой объект';
        if (depth >= 1) return `${entries.length} полей`;
        const formatted = entries
            .slice(0, 5)
            .map(
                ([key, nestedValue]) =>
                    `${key}: ${formatConflictValueForUi(nestedValue, depth + 1)}`,
            )
            .join('; ');
        const suffix = entries.length > 5 ? `; … (+${entries.length - 5})` : '';
        return `${formatted}${suffix}`;
    }
    return String(value);
}

function buildConflictDiffView(localRecord, incomingRecord) {
    const allKeys = new Set([
        ...Object.keys(localRecord || {}),
        ...Object.keys(incomingRecord || {}),
    ]);
    const sameFields = [];
    const differentFields = [];

    [...allKeys].sort().forEach((key) => {
        if (CONFLICT_DIFF_IGNORED_FIELDS.has(key)) return;
        const localValue = localRecord ? localRecord[key] : undefined;
        const incomingValue = incomingRecord ? incomingRecord[key] : undefined;
        const localUi = truncateForConflictUi(formatConflictValueForUi(localValue));
        const incomingUi = truncateForConflictUi(formatConflictValueForUi(incomingValue));
        const item = {
            key,
            localUi,
            incomingUi,
        };
        if (areFieldValuesEqual(localValue, incomingValue)) {
            sameFields.push(item);
        } else {
            differentFields.push(item);
        }
    });

    return {
        sameFields,
        differentFields,
    };
}

function getConflictRecordLabel(storeName, localRecord, incomingRecord) {
    const candidates = [
        localRecord?.title,
        incomingRecord?.title,
        localRecord?.name,
        incomingRecord?.name,
        localRecord?.filename,
        incomingRecord?.filename,
        localRecord?.url,
        incomingRecord?.url,
    ];
    const firstFilled = candidates.find((value) => typeof value === 'string' && value.trim());
    if (firstFilled) return truncateForConflictUi(firstFilled, 120);

    const localId =
        typeof localRecord?.id !== 'undefined' && localRecord?.id !== null
            ? `L#${localRecord.id}`
            : 'L#?';
    const incomingId =
        typeof incomingRecord?.id !== 'undefined' && incomingRecord?.id !== null
            ? `I#${incomingRecord.id}`
            : 'I#?';
    return `${storeName}: ${localId} / ${incomingId}`;
}

/** Максимум миниатюр в превью слияния: большие базы не должны подвешивать окно. */
const MERGE_PREVIEW_MAX_THUMBS = 24;
const MERGE_PREVIEW_MAX_PDFS = 30;

function mergePreviewBlobOf(record) {
    const b = record && record.blob;
    if (b instanceof Blob) return b;
    if (b && typeof b === 'object' && typeof b.base64 === 'string') {
        try {
            const converted = base64ToBlob(b.base64, typeof b.type === 'string' ? b.type : '');
            return converted instanceof Blob ? converted : null;
        } catch {
            return null;
        }
    }
    return null;
}

function formatMergeBytes(n) {
    if (!Number.isFinite(n) || n <= 0) return '—';
    if (n < 1024) return `${n} Б`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} КБ`;
    return `${(n / 1024 / 1024).toFixed(1)} МБ`;
}

/**
 * Превью вложений, которые будут ДОБАВЛЕНЫ слиянием (только новые из файла):
 * миниатюры скриншотов и список PDF. Возвращает функцию освобождения object URL.
 * @returns {() => void}
 */
export function renderMergeAttachmentPreview(container, storeDiffs) {
    const urls = [];
    if (!container) return () => {};
    container.innerHTML = '';
    const diffs = Array.isArray(storeDiffs) ? storeDiffs : [];
    const shots = (diffs.find((d) => d.storeName === 'screenshots') || {}).importOnly || [];
    const pdfs = (diffs.find((d) => d.storeName === 'pdfFiles') || {}).importOnly || [];
    if (shots.length === 0 && pdfs.length === 0) return () => {};

    const box = document.createElement('div');
    box.className = 'db-merge-attach-preview';
    box.style.cssText =
        'margin-top:12px;padding:10px 12px;border:1px solid rgba(128,128,128,.28);border-radius:12px;';
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:600;font-size:13px;margin-bottom:8px;';
    title.textContent = `Будут добавлены: ${[
        shots.length
            ? `${shots.length} ${shots.length === 1 ? 'снимок' : shots.length < 5 ? 'снимка' : 'снимков'}`
            : '',
        pdfs.length ? `${pdfs.length} PDF` : '',
    ]
        .filter(Boolean)
        .join(' и ')}`;
    box.appendChild(title);

    if (shots.length > 0) {
        const grid = document.createElement('div');
        grid.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
        shots.slice(0, MERGE_PREVIEW_MAX_THUMBS).forEach((rec) => {
            const blob = mergePreviewBlobOf(rec);
            const cell = document.createElement('div');
            cell.style.cssText =
                'width:72px;height:72px;border-radius:8px;overflow:hidden;background:rgba(128,128,128,.15);display:flex;align-items:center;justify-content:center;font-size:10px;';
            if (blob && /^image\//.test(blob.type || '')) {
                const url = URL.createObjectURL(blob);
                urls.push(url);
                const img = document.createElement('img');
                img.src = url;
                img.alt = 'Скриншот из файла слияния';
                img.loading = 'lazy';
                img.style.cssText = 'width:100%;height:100%;object-fit:cover;';
                img.title = `${formatMergeBytes(blob.size)} — нажмите, чтобы открыть крупнее`;
                cell.style.cursor = 'zoom-in';
                cell.addEventListener('click', () => window.open(url, '_blank', 'noopener'));
                cell.appendChild(img);
            } else {
                cell.textContent = 'нет данных';
            }
            grid.appendChild(cell);
        });
        box.appendChild(grid);
        if (shots.length > MERGE_PREVIEW_MAX_THUMBS) {
            const more = document.createElement('div');
            more.style.cssText = 'font-size:11px;opacity:.7;margin-top:4px;';
            more.textContent = `…и ещё ${shots.length - MERGE_PREVIEW_MAX_THUMBS}`;
            box.appendChild(more);
        }
    }

    if (pdfs.length > 0) {
        const ul = document.createElement('ul');
        ul.style.cssText = 'margin:8px 0 0;padding:0;list-style:none;font-size:12px;';
        pdfs.slice(0, MERGE_PREVIEW_MAX_PDFS).forEach((rec) => {
            const blob = mergePreviewBlobOf(rec);
            const li = document.createElement('li');
            li.style.cssText = 'display:flex;justify-content:space-between;gap:8px;padding:2px 0;';
            const nm = document.createElement('span');
            nm.textContent = `📄 ${rec?.name || rec?.fileName || 'документ.pdf'}`;
            nm.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
            const sz = document.createElement('span');
            sz.textContent = formatMergeBytes(blob ? blob.size : 0);
            sz.style.opacity = '.7';
            const openBtn = document.createElement('button');
            openBtn.type = 'button';
            openBtn.textContent = 'Открыть';
            openBtn.disabled = !blob;
            openBtn.style.cssText =
                'padding:0 8px;font-size:11px;border-radius:6px;border:1px solid rgba(128,128,128,.45);background:transparent;color:inherit;cursor:pointer;';
            openBtn.addEventListener('click', () => {
                if (!blob) return;
                const url = URL.createObjectURL(blob);
                window.open(url, '_blank', 'noopener');
                setTimeout(() => URL.revokeObjectURL(url), 120000);
            });
            const viewBtn = document.createElement('button');
            viewBtn.type = 'button';
            viewBtn.textContent = 'Просмотр';
            viewBtn.disabled = !blob;
            viewBtn.setAttribute('aria-expanded', 'false');
            viewBtn.style.cssText = openBtn.style.cssText;
            let frame = null;
            viewBtn.addEventListener('click', () => {
                if (!blob) return;
                if (frame) {
                    frame.remove();
                    frame = null;
                    viewBtn.textContent = 'Просмотр';
                    viewBtn.setAttribute('aria-expanded', 'false');
                    return;
                }
                // Принудительно application/pdf: любой другой тип в iframe того же origin был бы исполнен как страница
                const url = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
                urls.push(url);
                frame = document.createElement('iframe');
                frame.src = url;
                frame.title = `Просмотр: ${rec?.name || rec?.fileName || 'PDF'}`;
                frame.className = 'db-merge-pdf-frame';
                frame.style.cssText =
                    'flex-basis:100%;width:100%;height:320px;border:1px solid rgba(128,128,128,.35);border-radius:8px;background:#fff;margin-top:4px;';
                li.appendChild(frame);
                viewBtn.textContent = 'Скрыть';
                viewBtn.setAttribute('aria-expanded', 'true');
            });
            li.style.flexWrap = 'wrap';
            li.append(nm, sz, viewBtn, openBtn);
            ul.appendChild(li);
        });
        box.appendChild(ul);
        if (pdfs.length > MERGE_PREVIEW_MAX_PDFS) {
            const more = document.createElement('div');
            more.style.cssText = 'font-size:11px;opacity:.7;margin-top:4px;';
            more.textContent = `…и ещё ${pdfs.length - MERGE_PREVIEW_MAX_PDFS} PDF`;
            box.appendChild(more);
        }
    }
    container.appendChild(box);
    return () => {
        urls.forEach((u) => URL.revokeObjectURL(u));
        urls.length = 0;
    };
}

const MERGE_FIELD_LABELS = {
    title: 'Название',
    name: 'Название',
    url: 'Ссылка',
    description: 'Описание',
    content: 'Содержимое',
    text: 'Текст',
    notes: 'Заметки',
    tags: 'Теги',
    folder: 'Папка',
    folderId: 'Папка',
    categoryId: 'Категория',
    category: 'Категория',
    dateAdded: 'Добавлено',
    dateUpdated: 'Изменено',
    createdAt: 'Создано',
    updatedAt: 'Изменено',
    screenshotIds: 'Скриншоты',
    inn: 'ИНН',
    phone: 'Телефон',
    organizationName: 'Организация',
    level: 'Уровень',
    color: 'Цвет',
    dueAt: 'Срок',
    note: 'Заметка',
};

/** Понятное название поля записи для окна конфликтов; неизвестные поля остаются как есть. */
export function mergeFieldLabel(key) {
    return MERGE_FIELD_LABELS[key] || String(key);
}

export const __dbMergeConflictUiInternals = {
    formatConflictValueForUi,
    buildConflictDiffView,
    getConflictRecordLabel,
};

export const __dbMergeScopeInternals = {
    resolveStoresFromSelectedScopes,
    buildScopeSelectionSummary,
};

function shouldShowFooterActions({ hasSelectedFileForAnalysis }) {
    return Boolean(hasSelectedFileForAnalysis);
}

/**
 * Правило доступности/UX для основной кнопки футера слияния (двойная проверка с флагом потока).
 * @param {{ footerCompleted: boolean, mergeFlowInProgress: boolean, hasAnalysis: boolean }} args
 * @returns {boolean}
 */
function computeDbMergePrimaryDisabled({ footerCompleted, mergeFlowInProgress, hasAnalysis }) {
    if (footerCompleted) return false;
    return Boolean(mergeFlowInProgress || !hasAnalysis);
}

export const __dbMergeUiInternals = {
    shouldShowFooterActions,
    computeDbMergePrimaryDisabled,
};

// ============================================================================
// ПУБЛИЧНЫЙ API ДЛЯ UI-МОДАЛКИ
// ============================================================================

/** Состояние окна слияния: одно на страницу, обработчики вешаются один раз. */
let dbMergeUi = null;

const CHOICE_HINTS = {
    local: 'Останется ваша версия. Версия из файла не будет перенесена.',
    import: 'Ваша запись будет заменена версией из файла.',
    both: 'Сохранятся обе: версия из файла добавится отдельной записью.',
};
const ALGORITHM_CHOICE_HINTS = {
    local: 'Останутся ваши алгоритмы. Новые алгоритмы из файла всё равно добавятся.',
    import: 'Совпадающие алгоритмы заменятся версиями из файла, новые добавятся.',
    both: 'Ничего не теряется: отличающиеся алгоритмы из файла добавятся копиями, главный — копией в «Программа 1С».',
};

function pluralRu(n, one, few, many) {
    const m10 = n % 10;
    const m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
}

function countRecords(n) {
    return `${n} ${pluralRu(n, 'запись', 'записи', 'записей')}`;
}

/** Сводка по анализу для интерфейса (чистая функция — проверяется тестами). */
export function summarizeMergeAnalysisForUi(analysis) {
    const rows = [];
    const unchanged = [];
    let add = 0;
    let diff = 0;
    let same = 0;
    for (const d of analysis?.storeDiffs || []) {
        const n = {
            add: d.importOnly?.length || 0,
            diff: d.conflicts?.length || 0,
            same: d.identical?.length || 0,
            skip: d.skipped?.length || 0,
        };
        add += n.add;
        diff += n.diff;
        same += n.same;
        const label = mergeStoreHumanLabel(d.storeName);
        if (n.add || n.diff || n.skip) rows.push({ storeName: d.storeName, label, ...n });
        else unchanged.push(label);
    }
    return {
        add,
        diff,
        same,
        skip: analysis?.skipped?.length || 0,
        rows,
        unchanged,
        notes: analysis?.notes || [],
    };
}

/** Текст кнопки и её доступность по текущему плану (чистая функция). */
export function describeMergePrimaryAction({
    hasAnalysis,
    unresolved = 0,
    inserts = 0,
    updates = 0,
    busy = false,
}) {
    if (busy) return { label: 'Идёт слияние…', disabled: true };
    if (!hasAnalysis) return { label: 'Объединить', disabled: true };
    if (unresolved > 0) return { label: `Осталось решить: ${unresolved}`, disabled: true };
    const total = inserts + updates;
    if (!total) return { label: 'Изменений нет', disabled: true };
    return { label: `Объединить · ${total}`, disabled: false };
}

function initDbMergeUi(existing) {
    const $ = (id) => document.getElementById(id);
    const fileInput = $('dbMergeFileInput');
    const selectFileBtn = $('dbMergeSelectFileBtn');
    const dropzone = $('dbMergeDropzone');
    const fileInfoEl = $('dbMergeFileInfo');
    const analysisPlaceholder = $('dbMergeAnalysisPlaceholder');
    const storesSummaryEl = $('dbMergeStoresSummary');
    const overallStatsEl = $('dbMergeOverallStats');
    const conflictsContainer = $('dbMergeConflictsContainer');
    const progressBar = $('dbMergeProgressBar');
    const progressTrack = $('dbMergeProgressTrack');
    const progressPercent = $('dbMergeProgressPercent');
    const progressDetail = $('dbMergeProgressDetail');
    const cancelBtn = $('dbMergeCancelBtn');
    const startBtn = $('dbMergeStartBtn');
    const footerEl = existing.querySelector('.db-merge-footer');
    const stepBadges = existing.querySelectorAll('#dbMergeStepBadges [data-step]');
    const scopeCheckboxes = existing.querySelectorAll('.db-merge-scope-checkbox');
    const scopeSummaryEl = $('dbMergeScopeSummary');
    const stepSelect = $('dbMergeStepSelect');
    const stepAnalyze = $('dbMergeStepAnalyze');
    const stepResolve = $('dbMergeStepResolve');
    const stepApply = $('dbMergeStepApply');
    const historyToggleBtn = existing.querySelector('#dbMergeHistoryToggle');
    const historyPanelEl = existing.querySelector('#dbMergeHistoryPanel');
    const historyListEl = existing.querySelector('#dbMergeHistoryList');
    const historyEmptyEl = existing.querySelector('#dbMergeHistoryEmpty');
    const applyBox = stepApply?.querySelector('.db-merge-progress-wrap');

    const state = {
        analysis: null,
        file: null,
        completed: false,
        busy: false,
        analyzing: 0,
        releasePreview: null,
        lastPlan: null,
    };

    const initSplitters = () => deps.initDraggableVerticalSplitters?.(existing);

    const setStep = (step) => {
        const badge = step === 'resolve' ? 'analyze' : step;
        stepBadges.forEach((b) =>
            b.classList.toggle('is-active', b.getAttribute('data-step') === badge),
        );
        stepSelect?.classList.toggle('hidden', step !== 'select');
        stepAnalyze?.classList.toggle('hidden', step === 'select');
        stepResolve?.classList.toggle('hidden', step !== 'resolve');
        stepApply?.classList.toggle('hidden', step !== 'apply');
    };

    const animateProgress = (targetPercent, detail) => {
        if (!progressBar || !progressDetail) return;
        const clamped = Math.max(0, Math.min(100, targetPercent));
        progressBar.style.width = `${clamped}%`;
        progressBar.style.transition = 'width var(--motion-base) var(--ease-out)';
        progressTrack?.setAttribute('aria-valuenow', String(Math.round(clamped)));
        if (progressPercent) progressPercent.textContent = `${clamped.toFixed(0)}%`;
        if (typeof detail === 'string') progressDetail.textContent = detail;
    };

    const collectUserResolutions = () => {
        const conflicts = {};
        conflictsContainer?.querySelectorAll('[data-store-name]').forEach((row) => {
            const resolution = row.dataset.resolution;
            if (!resolution) return;
            (conflicts[row.dataset.storeName] ||= []).push({
                localId: row.dataset.localId,
                incomingId: row.dataset.incomingId,
                resolution,
            });
        });
        return { perStorePolicy: {}, conflicts };
    };

    const currentPlan = () => {
        if (!state.analysis) return null;
        try {
            return buildMergePlan(state.analysis, collectUserResolutions());
        } catch (e) {
            console.warn('[DbMerge] план не построен', e);
            return null;
        }
    };

    const syncFooter = () => {
        if (!startBtn || !cancelBtn) return;
        footerEl?.classList.toggle('hidden', !state.file && !state.completed);
        if (state.completed) {
            cancelBtn.textContent = 'Новое слияние';
            startBtn.textContent = 'Готово';
            startBtn.disabled = false;
            return;
        }
        cancelBtn.textContent = 'Отмена';
        const plan = currentPlan();
        state.lastPlan = plan;
        const rows = summarizeMergePlanByStore(plan);
        const action = describeMergePrimaryAction({
            hasAnalysis: Boolean(state.analysis) && !state.analyzing,
            unresolved: plan?.unresolved?.length || 0,
            inserts: rows.reduce((a, r) => a + r.inserts, 0),
            updates: rows.reduce((a, r) => a + r.updates, 0),
            busy: state.busy,
        });
        startBtn.textContent = action.label;
        startBtn.disabled = action.disabled;
    };

    const getSelectedScopeValues = () =>
        Array.from(scopeCheckboxes)
            .filter((c) => c.checked)
            .map((c) => String(c.value || '').trim())
            .filter(Boolean);

    const renderScopeSummary = () => {
        if (!scopeSummaryEl) return;
        const summary = buildScopeSelectionSummary(getSelectedScopeValues());
        const empty = summary.scopeCount === 0;
        scopeSummaryEl.textContent = empty
            ? 'Выберите хотя бы один раздел.'
            : `Выбрано разделов: ${summary.scopeCount} из ${scopeCheckboxes.length}`;
        scopeSummaryEl.classList.toggle('is-warning', empty);
    };

    const renderScopeCounts = () => {
        scopeCheckboxes.forEach((checkbox) => {
            const item = checkbox.closest('.db-merge-scope-item');
            if (!item) return;
            let badge = item.querySelector('.db-merge-scope-count');
            const stores = MERGE_SCOPE_TO_STORES[checkbox.value] || [];
            const diffs = (state.analysis?.storeDiffs || []).filter((d) =>
                stores.includes(d.storeName),
            );
            if (!checkbox.checked || !diffs.length) {
                badge?.remove();
                return;
            }
            const add = diffs.reduce((a, d) => a + d.importOnly.length, 0);
            const diff = diffs.reduce((a, d) => a + d.conflicts.length, 0);
            if (!badge) {
                badge = document.createElement('span');
                badge.className = 'db-merge-scope-count';
                item.appendChild(badge);
            }
            badge.classList.toggle('is-conflict', diff > 0);
            badge.classList.toggle('is-empty', !add && !diff);
            badge.textContent = diff ? `${add ? `+${add} · ` : ''}${diff}≠` : add ? `+${add}` : '✓';
            badge.title = diff
                ? `Новых: ${add}, различий: ${diff}`
                : add
                  ? `Будет добавлено: ${add}`
                  : 'Всё уже совпадает';
        });
    };

    const stat = (value, title, sub, tone) =>
        `<div class="dbm-stat dbm-stat--${tone}${value ? '' : ' is-zero'}"><span class="dbm-stat-value">${value}</span><span class="dbm-stat-title">${escapeHtml(title)}</span><span class="dbm-stat-sub">${escapeHtml(sub)}</span></div>`;

    const renderSummary = () => {
        if (!storesSummaryEl) return;
        const s = summarizeMergeAnalysisForUi(state.analysis);
        if (overallStatsEl) overallStatsEl.textContent = state.file ? state.file.name : '';
        const parts = [
            `<div class="dbm-stats">${stat(s.add, pluralRu(s.add, 'новая запись', 'новые записи', 'новых записей'), 'будут добавлены', 'add')}${stat(s.diff, pluralRu(s.diff, 'различие', 'различия', 'различий'), s.diff ? 'выберите ниже' : 'нечего решать', 'diff')}${stat(s.same, 'уже есть у вас', 'останутся как есть', 'same')}${s.skip ? stat(s.skip, 'не перенесутся', 'причина ниже', 'skip') : ''}</div>`,
        ];
        if (s.notes.length) {
            parts.push(
                `<ul class="dbm-notes">${s.notes
                    .map(
                        (n) =>
                            `<li class="dbm-note dbm-note--${n.level}"><i class="fas ${n.level === 'warn' ? 'fa-exclamation-triangle' : 'fa-info-circle'}" aria-hidden="true"></i><span>${escapeHtml(n.text.charAt(0).toUpperCase() + n.text.slice(1))}</span>${
                                n.scope &&
                                existing.querySelector(
                                    `.db-merge-scope-checkbox[value="${n.scope}"]:not(:checked)`,
                                )
                                    ? `<button type="button" class="dbm-note-action" data-enable-scope="${escapeHtml(n.scope)}">Включить</button>`
                                    : ''
                            }</li>`,
                    )
                    .join('')}</ul>`,
            );
        }
        if (s.rows.length) {
            parts.push(
                `<ul class="dbm-sections">${s.rows
                    .map((r) => {
                        const bits = [];
                        if (r.add)
                            bits.push(
                                `<span class="dbm-chip dbm-chip--add">+${r.add} ${pluralRu(r.add, 'новая', 'новые', 'новых')}</span>`,
                            );
                        if (r.diff)
                            bits.push(
                                `<span class="dbm-chip dbm-chip--diff">${r.diff} ${pluralRu(r.diff, 'различие', 'различия', 'различий')}</span>`,
                            );
                        if (r.skip)
                            bits.push(
                                `<span class="dbm-chip dbm-chip--skip">${r.skip} не перенесётся</span>`,
                            );
                        if (r.same)
                            bits.push(`<span class="dbm-chip">${r.same} без изменений</span>`);
                        return `<li class="dbm-section"><span class="dbm-section-name">${escapeHtml(r.label)}</span><span class="dbm-section-chips">${bits.join('')}</span></li>`;
                    })
                    .join('')}</ul>`,
            );
        } else {
            parts.push(
                '<p class="dbm-all-same"><i class="fas fa-check-circle" aria-hidden="true"></i>Всё из файла уже есть в вашей базе — добавлять нечего.</p>',
            );
        }
        if (s.unchanged.length && s.rows.length) {
            parts.push(
                `<p class="dbm-unchanged">Без изменений: ${escapeHtml(s.unchanged.join(', '))}.</p>`,
            );
        }
        storesSummaryEl.innerHTML = parts.join('');
        if (state.releasePreview) state.releasePreview();
        let previewHost = storesSummaryEl.parentElement.querySelector('.db-merge-attach-host');
        if (!previewHost) {
            previewHost = document.createElement('div');
            previewHost.className = 'db-merge-attach-host';
            storesSummaryEl.insertAdjacentElement('afterend', previewHost);
        }
        try {
            state.releasePreview = renderMergeAttachmentPreview(
                previewHost,
                state.analysis.storeDiffs,
            );
        } catch (e) {
            console.warn('[DbMerge] превью вложений не построено', e);
            state.releasePreview = null;
        }
    };

    const updateConflictProgress = () => {
        const prog = conflictsContainer?.querySelector('.db-merge-conflict-progress');
        if (!prog) return;
        const rows = conflictsContainer.querySelectorAll('.db-merge-conflict-row');
        const done = conflictsContainer.querySelectorAll(
            '.db-merge-conflict-row[data-resolution]',
        ).length;
        prog.querySelector('.dbm-progress-text').textContent =
            done === rows.length
                ? `Все различия решены (${rows.length})`
                : `Решено ${done} из ${rows.length}`;
        prog.classList.toggle('is-done', done === rows.length);
    };

    const choose = (row, choice) => {
        const btn = row.querySelector(`.db-merge-choice-btn[data-choice="${choice}"]`);
        if (!btn || btn.disabled) return;
        row.querySelectorAll('.db-merge-choice-btn').forEach((b) => {
            const on = b === btn;
            b.classList.toggle('is-selected', on);
            b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        row.dataset.resolution = choice;
        row.classList.remove('is-pending');
        const hints =
            row.dataset.storeName === 'algorithms' ? ALGORITHM_CHOICE_HINTS : CHOICE_HINTS;
        const hint = row.querySelector('.dbm-choice-hint');
        if (hint) hint.textContent = hints[choice] || '';
    };

    const renderConflicts = () => {
        if (!conflictsContainer) return;
        conflictsContainer.innerHTML = '';
        const diffs = (state.analysis?.storeDiffs || []).filter((d) => d.conflicts?.length);
        const total = diffs.reduce((a, d) => a + d.conflicts.length, 0);
        if (!total) return;

        const bar = document.createElement('div');
        bar.className = 'db-merge-conflict-progress';
        bar.innerHTML = `<span class="dbm-progress-text" aria-live="polite"></span>
            <span class="dbm-bulk"><span class="dbm-bulk-label">Для всех:</span>
            <button type="button" class="db-merge-bulk-btn" data-bulk="local">Оставить мои</button>
            <button type="button" class="db-merge-bulk-btn" data-bulk="import">Взять из файла</button>
            <button type="button" class="db-merge-bulk-btn" data-bulk="both">Сохранить обе</button></span>`;
        conflictsContainer.appendChild(bar);

        for (const diff of diffs) {
            const allowsBoth = mergeStoreAllowsBoth(diff.storeName);
            for (const { local, incoming } of diff.conflicts) {
                // Сравниваем то же, что и анализ: без служебных id, которые в разных базах свои.
                const view = buildConflictDiffView(
                    comparableRecord(diff.storeName, local),
                    comparableRecord(diff.storeName, incoming),
                );
                const fields = view.differentFields;
                const shown = fields.slice(0, 6);
                const [localKey, incomingKey] = conflictPairKey(local, incoming).split('::');
                const row = document.createElement('article');
                row.className = 'db-merge-conflict-row dbm-conflict is-pending';
                row.dataset.storeName = diff.storeName;
                row.dataset.localId = localKey;
                row.dataset.incomingId = incomingKey;
                const label =
                    diff.storeName === 'algorithms'
                        ? 'Алгоритмы отличаются'
                        : getConflictRecordLabel(diff.storeName, local, incoming);
                row.innerHTML = `
                    <div class="dbm-conflict-head">
                        <div class="dbm-conflict-title">
                            <span class="dbm-conflict-section">${escapeHtml(mergeStoreHumanLabel(diff.storeName))}</span>
                            <strong>${escapeHtml(label)}</strong>
                        </div>
                        <div class="dbm-seg db-merge-choice-btns" role="radiogroup" aria-label="Какую версию оставить">
                            <button type="button" role="radio" aria-checked="false" class="db-merge-choice-btn" data-choice="local">Моя</button>
                            <button type="button" role="radio" aria-checked="false" class="db-merge-choice-btn" data-choice="import">Из файла</button>
                            <button type="button" role="radio" aria-checked="false" class="db-merge-choice-btn" data-choice="both" ${allowsBoth ? '' : 'disabled title="Эта запись может быть только одна"'}>Обе</button>
                        </div>
                    </div>
                    <p class="dbm-choice-hint">${allowsBoth ? '' : 'Эта запись может быть только одна — выберите версию.'}</p>
                    ${
                        shown.length
                            ? `<div class="dbm-diff" role="table" aria-label="Отличающиеся поля">
                        <div class="dbm-diff-row dbm-diff-row--head" role="row"><span role="columnheader">Поле</span><span role="columnheader">Моя</span><span role="columnheader">Из файла</span></div>
                        ${shown
                            .map(
                                (f) =>
                                    `<div class="dbm-diff-row" role="row"><span class="dbm-diff-key" role="cell">${escapeHtml(mergeFieldLabel(f.key))}</span><span class="dbm-diff-val dbm-diff-val--local" role="cell">${escapeHtml(f.localUi)}</span><span class="dbm-diff-val dbm-diff-val--import" role="cell">${escapeHtml(f.incomingUi)}</span></div>`,
                            )
                            .join('')}
                    </div>${fields.length > shown.length ? `<p class="dbm-diff-more">и ещё ${fields.length - shown.length} ${pluralRu(fields.length - shown.length, 'поле', 'поля', 'полей')}</p>` : ''}`
                            : '<p class="dbm-diff-more">Отличаются служебные данные (например, вложенный файл).</p>'
                    }`;
                conflictsContainer.appendChild(row);
                // «Обе» — без потерь; там, где нельзя, решение остаётся за вами.
                if (allowsBoth) choose(row, 'both');
            }
        }
        updateConflictProgress();
    };

    const renderAnalysis = () => {
        renderSummary();
        renderConflicts();
        renderScopeCounts();
        const anyConflicts = (state.analysis?.storeDiffs || []).some((d) => d.conflicts?.length);
        setStep(anyConflicts ? 'resolve' : 'analyze');
        syncFooter();
    };

    const runAnalysis = async () => {
        const file = state.file;
        if (!file) return;
        const ticket = ++state.analyzing;
        fileInfoEl?.classList.remove('hidden');
        if (fileInfoEl) fileInfoEl.textContent = `${file.name} · ${formatMergeBytes(file.size)}`;
        if (analysisPlaceholder) analysisPlaceholder.textContent = 'Сравниваем файл с вашей базой…';
        existing.classList.add('is-analyzing');
        syncFooter();
        try {
            const selectedStores = resolveStoresFromSelectedScopes(getSelectedScopeValues());
            if (!selectedStores.length) throw new Error('DbMergeScopeEmpty');
            const { unwrapBackupText } = await import('./backup-envelope.js');
            const text = await unwrapBackupText(await file.text());
            if (text === null) throw new Error('DbMergePasswordCancelled');
            const analysis = await analyzeMergeData(text, { stores: selectedStores });
            if (ticket !== state.analyzing) return;
            state.analysis = analysis;
            renderAnalysis();
        } catch (err) {
            if (ticket !== state.analyzing) return;
            state.analysis = null;
            setStep('select');
            const msg =
                err?.message === 'DbMergeScopeEmpty'
                    ? 'Выберите хотя бы один раздел слева.'
                    : err?.message === 'DbMergePasswordCancelled'
                      ? 'Файл защищён паролем — без пароля его не прочитать.'
                      : `Не удалось прочитать файл: ${err?.message || 'неизвестная ошибка'}`;
            if (analysisPlaceholder) analysisPlaceholder.textContent = msg;
            deps.showNotification?.(
                msg,
                err?.message === 'DbMergeScopeEmpty' ? 'warning' : 'error',
            );
        } finally {
            if (ticket === state.analyzing) {
                state.analyzing = 0;
                existing.classList.remove('is-analyzing');
                syncFooter();
            }
        }
    };

    const takeFile = (file) => {
        if (!file || state.busy) return;
        state.file = file;
        state.completed = false;
        state.analysis = null;
        runAnalysis();
    };

    const reset = () => {
        if (state.busy) return;
        state.analysis = null;
        state.file = null;
        state.completed = false;
        state.analyzing = 0;
        if (fileInput) fileInput.value = '';
        fileInfoEl?.classList.add('hidden');
        if (fileInfoEl) fileInfoEl.textContent = '';
        if (analysisPlaceholder) {
            analysisPlaceholder.textContent =
                'Сначала мы покажем, что изменится. Ничего не запишется, пока вы не подтвердите.';
        }
        if (storesSummaryEl) storesSummaryEl.innerHTML = '';
        if (overallStatsEl) overallStatsEl.textContent = '';
        if (conflictsContainer) conflictsContainer.innerHTML = '';
        state.releasePreview?.();
        state.releasePreview = null;
        existing.querySelectorAll('.db-merge-attach-host').forEach((h) => (h.innerHTML = ''));
        stepApply?.querySelector('.dbm-done')?.remove();
        applyBox?.classList.remove('hidden');
        renderScopeSummary();
        renderScopeCounts();
        setStep('select');
        animateProgress(0, 'Готово к запуску.');
        syncFooter();
    };

    const close = () => {
        if (state.busy) return;
        state.releasePreview?.();
        state.releasePreview = null;
        existing.querySelectorAll('.db-merge-attach-host').forEach((h) => (h.innerHTML = ''));
        existing.classList.add('hidden');
        document.body.classList.remove('overflow-hidden');
    };

    const showDone = (plan, reportText) => {
        const rows = summarizeMergePlanByStore(plan);
        const inserts = rows.reduce((a, r) => a + r.inserts, 0);
        const updates = rows.reduce((a, r) => a + r.updates, 0);
        applyBox?.classList.add('hidden');
        stepApply?.querySelector('.dbm-done')?.remove();
        const done = document.createElement('div');
        done.className = 'dbm-done';
        done.innerHTML = `
            <div class="dbm-done-icon" aria-hidden="true"><i class="fas fa-check"></i></div>
            <h3 class="dbm-done-title">Базы объединены</h3>
            <p class="dbm-done-sub">Добавлено ${countRecords(inserts)}${updates ? `, обновлено ${countRecords(updates)}` : ''}. Ничего не удалено.</p>
            ${rows.length ? `<ul class="dbm-done-list">${rows.map((r) => `<li><span>${escapeHtml(r.label)}</span><span>${r.inserts ? `+${r.inserts}` : ''}${r.inserts && r.updates ? ' · ' : ''}${r.updates ? `обновлено ${r.updates}` : ''}</span></li>`).join('')}</ul>` : ''}
            <button type="button" class="db-merge-report-btn dbm-link-btn"><i class="fas fa-download" aria-hidden="true"></i> Скачать отчёт</button>`;
        done.querySelector('.db-merge-report-btn').addEventListener('click', () => {
            const url = URL.createObjectURL(
                new Blob([reportText], { type: 'text/plain;charset=utf-8' }),
            );
            const a = document.createElement('a');
            a.href = url;
            a.download = `merge-report-${localFileTimestamp(new Date())}.txt`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 2000);
        });
        stepApply?.appendChild(done);
        stepAnalyze?.classList.add('hidden');
        existing.querySelectorAll('.db-merge-scope-count').forEach((b) => b.remove());
    };

    const confirmMessage = (plan) => {
        const rows = summarizeMergePlanByStore(plan);
        const inserts = rows.filter((r) => r.inserts);
        const updates = rows.filter((r) => r.updates);
        const list = (items, pick) =>
            `<ul class="dbm-confirm-list">${items.map((r) => `<li><span>${escapeHtml(r.label)}</span><b>${pick(r)}</b></li>`).join('')}</ul>`;
        const decisions = Object.values(collectUserResolutions().conflicts).flat();
        const keptLocal = decisions.filter((c) => c.resolution === 'local').length;
        const keptBoth = decisions.filter((c) => c.resolution === 'both').length;
        return [
            inserts.length
                ? `<p class="dbm-confirm-h">Добавится</p>${list(inserts, (r) => `+${r.inserts}`)}`
                : '',
            updates.length
                ? `<p class="dbm-confirm-h">Заменится версией из файла</p>${list(updates, (r) => r.updates)}`
                : '',
            keptBoth
                ? `<p class="dbm-confirm-note">В том числе ${keptBoth} — версии из файла, которые сохранятся рядом с вашими.</p>`
                : '',
            keptLocal
                ? `<p class="dbm-confirm-note">Ещё ${countRecords(keptLocal)} останутся в вашей версии.</p>`
                : '',
            '<p class="dbm-confirm-note">Ничего не удаляется. Перед слиянием предложим сохранить резервную копию, а при сбое база вернётся к исходному состоянию.</p>',
        ].join('');
    };

    const startMerge = async () => {
        if (state.completed) {
            close();
            return;
        }
        if (!state.analysis || state.busy || state.analyzing) return;
        if (typeof deps.exportAllData !== 'function') {
            deps.showNotification?.(
                'Экспорт данных недоступен, поэтому слияние отключено.',
                'error',
            );
            return;
        }
        const plan = currentPlan();
        if (!plan || plan.unresolved.length) {
            syncFooter();
            return;
        }
        state.busy = true;
        existing.setAttribute('aria-busy', 'true');
        syncFooter();
        try {
            try {
                const { showAppConfirm } = await import('../ui/app-confirm-modal.js');
                const go = await showAppConfirm({
                    title: 'Объединить базы?',
                    message: confirmMessage(plan),
                    messageIsHtml: true,
                    confirmText: 'Объединить',
                });
                if (!go) return;
            } catch (confirmErr) {
                console.warn('[DbMerge] Подтверждение недоступно, продолжаем', confirmErr);
            }
            setStep('apply');
            animateProgress(5, 'Резервная копия…');

            const pre = await runDbMergeBackupPreflight({
                disableForcedBackupOnDbMerge:
                    State.userPreferences?.disableForcedBackupOnDbMerge === true,
                performForcedBackup: deps.performForcedBackup,
                exportAllData: deps.exportAllData,
                notificationService: deps.NotificationService,
            });
            if (!pre.ok) {
                const why =
                    pre.outcome === 'aborted_by_user'
                        ? 'Слияние отменено. Ничего не изменилось.'
                        : 'Резервная копия не создана, поэтому слияние отменено. Ничего не изменилось.';
                animateProgress(0, why);
                setStep(
                    plan && state.analysis.storeDiffs.some((d) => d.conflicts?.length)
                        ? 'resolve'
                        : 'analyze',
                );
                deps.showNotification?.(why, 'warning');
                return;
            }
            if (pre.outcome === 'skipped_by_user') {
                deps.NotificationService?.add(
                    'Вы отказались от резервной копии. Слияние выполняется без неё.',
                    'warning',
                    { important: true, duration: 0, id: MERGE_WITHOUT_BACKUP_WARNING_ID },
                );
            }
            const finalPlan = buildMergePlan(state.analysis, collectUserResolutions());
            animateProgress(10, 'Записываем изменения…');
            try {
                await applyMergePlan(finalPlan, {
                    onProgress: (evt) =>
                        animateProgress(
                            Math.min(99, Math.round(10 + (evt.applyPercent ?? 0) * 0.89)),
                            evt.phase === 'ui_refresh'
                                ? 'Обновляем разделы и поиск…'
                                : 'Записываем изменения…',
                        ),
                });
            } catch (e) {
                console.error('[DbMerge] Ошибка при применении плана слияния:', e);
                const why = /изменились после анализа/.test(e?.message || '')
                    ? 'База изменилась, пока открыт этот экран. Ничего не записано — проверьте файл ещё раз.'
                    : `Слияние не выполнено: ${e?.message || 'неизвестная ошибка'}. Ваши данные не изменены.`;
                animateProgress(0, why);
                deps.showNotification?.(why, 'error');
                if (/изменились после анализа/.test(e?.message || '')) runAnalysis();
                return;
            }
            animateProgress(100, 'Готово.');
            try {
                appendMergeHistoryEntry(
                    buildMergeHistoryEntry({
                        sourceFileName: state.file?.name || '',
                        analysis: state.analysis,
                        mergePlan: finalPlan,
                    }),
                );
                renderMergeHistoryListInto(
                    historyListEl,
                    historyEmptyEl,
                    loadMergeHistoryEntries(),
                );
            } catch (histErr) {
                console.warn('[DbMerge] Не удалось записать историю слияния:', histErr);
            }
            state.completed = true;
            showDone(
                finalPlan,
                buildMergeReportText({
                    sourceFileName: state.file?.name || '',
                    analysis: state.analysis,
                    mergePlan: finalPlan,
                    backupOutcome: pre.outcome,
                }),
            );
        } finally {
            state.busy = false;
            existing.removeAttribute('aria-busy');
            syncFooter();
        }
    };

    // ---- обработчики (один раз) ----
    existing
        .querySelectorAll('.db-merge-close-btn')
        .forEach((btn) => btn.addEventListener('click', close));
    selectFileBtn?.addEventListener('click', () => {
        if (!fileInput) return;
        fileInput.value = '';
        fileInput.click();
    });
    fileInput?.addEventListener('change', (e) => takeFile(e.target.files?.[0]));
    if (dropzone) {
        const over = (on) => (e) => {
            e.preventDefault();
            dropzone.classList.toggle('is-dragover', on);
        };
        dropzone.addEventListener('dragenter', over(true));
        dropzone.addEventListener('dragover', over(true));
        dropzone.addEventListener('dragleave', over(false));
        dropzone.addEventListener('drop', (e) => {
            over(false)(e);
            takeFile(e.dataTransfer?.files?.[0]);
        });
    }
    let scopeTimer = 0;
    scopeCheckboxes.forEach((checkbox) =>
        checkbox.addEventListener('change', () => {
            renderScopeSummary();
            if (!state.file || state.completed) return;
            clearTimeout(scopeTimer);
            scopeTimer = setTimeout(runAnalysis, 250);
        }),
    );
    storesSummaryEl?.addEventListener('click', (e) => {
        const btn = e.target instanceof Element ? e.target.closest('[data-enable-scope]') : null;
        if (!btn) return;
        const box = existing.querySelector(
            `.db-merge-scope-checkbox[value="${btn.dataset.enableScope}"]`,
        );
        if (box && !box.checked) {
            box.checked = true;
            box.dispatchEvent(new Event('change', { bubbles: true }));
        }
    });
    conflictsContainer?.addEventListener('click', (e) => {
        const target = e.target instanceof Element ? e.target : null;
        const bulk = target?.closest('[data-bulk]');
        if (bulk) {
            conflictsContainer
                .querySelectorAll('.db-merge-conflict-row')
                .forEach((row) => choose(row, bulk.dataset.bulk));
        } else {
            const btn = target?.closest('.db-merge-choice-btn');
            if (!btn) return;
            choose(btn.closest('.db-merge-conflict-row'), btn.dataset.choice);
        }
        updateConflictProgress();
        syncFooter();
    });
    conflictsContainer?.addEventListener('keydown', (e) => {
        const btn = e.target instanceof Element ? e.target.closest('.db-merge-choice-btn') : null;
        if (!btn || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
        const all = [...btn.parentElement.querySelectorAll('.db-merge-choice-btn:not([disabled])')];
        const next =
            all[(all.indexOf(btn) + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
        e.preventDefault();
        next.focus();
        next.click();
    });
    cancelBtn?.addEventListener('click', () => (state.completed ? reset() : close()));
    startBtn?.addEventListener('click', startMerge);

    const applyHistoryExpanded = (expanded) => {
        if (!historyToggleBtn || !historyPanelEl) return;
        try {
            if (expanded)
                globalThis.sessionStorage?.setItem(DB_MERGE_HISTORY_SESSION_EXPANDED_KEY, '1');
            else globalThis.sessionStorage?.removeItem(DB_MERGE_HISTORY_SESSION_EXPANDED_KEY);
        } catch {
            /* sessionStorage может быть недоступен */
        }
        historyToggleBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        const label = historyToggleBtn.querySelector('.db-merge-history-toggle-label');
        if (label) label.textContent = expanded ? 'Скрыть историю слияний' : 'История слияний';
        historyPanelEl.classList.toggle('hidden', !expanded);
        historyToggleBtn.classList.toggle('is-expanded', expanded);
    };
    historyToggleBtn?.addEventListener('click', () =>
        applyHistoryExpanded(historyToggleBtn.getAttribute('aria-expanded') !== 'true'),
    );

    return {
        open() {
            reset();
            renderMergeHistoryListInto(historyListEl, historyEmptyEl, loadMergeHistoryEntries());
            let expanded = false;
            try {
                expanded =
                    globalThis.sessionStorage?.getItem(DB_MERGE_HISTORY_SESSION_EXPANDED_KEY) ===
                    '1';
            } catch {
                expanded = false;
            }
            applyHistoryExpanded(expanded);
            initSplitters();
        },
        close,
    };
}

/**
 * Открывает окно слияния баз данных.
 */
export function openDbMergeModal() {
    const existing = document.getElementById('dbMergeModal');
    if (!existing) {
        console.error('[DbMerge] Модальное окно слияния (#dbMergeModal) не найдено.');
        deps.showNotification?.('Не найдено окно слияния базы данных. Обновите страницу.', 'error');
        return;
    }
    if (!existing.classList.contains('hidden')) return;

    const riskHintTextEl = existing.querySelector('#dbMergeRiskHint > span');
    if (riskHintTextEl) {
        riskHintTextEl.textContent =
            State.userPreferences?.disableForcedBackupOnDbMerge === true
                ? 'Резервная копия перед слиянием отключена в настройках. Сделайте экспорт вручную, если не уверены.'
                : 'Перед слиянием предложим сохранить резервную копию всей базы.';
    }
    if (!dbMergeUi || dbMergeUi.root !== existing) {
        dbMergeUi = { root: existing, ...initDbMergeUi(existing) };
    }
    dbMergeUi.open();
    existing.classList.remove('hidden');
    document.body.classList.add('overflow-hidden');
}
