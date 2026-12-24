'use strict';

/**
 * Модуль поисковой системы
 * Содержит всю логику полнотекстового поиска, индексации и обработки результатов
 */

import { expandStemsSemantically, fixKeyboardLayout } from './smart-search.js';
import { attachSearchFilter } from './search-filter.js';
import { stripAppLinkTokens } from './app-links.js';
import { editDistance } from './search-text-utils.js';
import {
    transliterateLatinQuery,
    normalizePhoneQuery,
    joinAdjacentWordVariants,
    fuseRankedLists,
    extractRichMediaText,
    phoneDigitVariants,
} from './search-query-rewrite.js';

export { extractRichMediaText, phoneDigitVariants };
import { semanticGlobalSearch, invalidateGlobalSemanticCorpus } from './global-semantic.js';
import {
    DB_VERSION,
    SEDO_CONFIG_KEY,
    ARCHIVE_FOLDER_ID,
    MAX_REFS_PER_WORD,
    MIN_TOKEN_LEN_FOR_INDEX,
    CACHE_TTL,
    FIELD_WEIGHTS,
    SHABLONY_DOC_ID,
    CATEGORY_INFO_KEY,
    SEARCH_MAX_IDF,
    SEARCH_BM25_K1,
    SEARCH_DIVERSITY_LIMITS,
} from '../constants.js';

import { tabsConfig, categoryDisplayInfo as categoryDisplayInfoImported } from '../config.js';

import {
    escapeHtml,
    truncateText,
    highlightTextInString,
    highlightElement,
} from '../utils/html.js';

import { formatExampleForTextarea, getSectionName } from '../utils/helpers.js';
import { findBestMatchingStep, formatStepLabel } from './search-step-match.js';
import { attachSearchResultsKeyboard } from './search-results-keyboard.js';
import { attachSearchExpand } from '../ui/search-expand.js';
import { attachSearchHistory, recordSearchQuery } from './search-history.js';
import {
    applySearchScope,
    loadSearchScopeSettings,
    SEARCH_SCOPE_KEY,
    resolveSearchScope,
    saveSearchScopeSettings,
    isSearchScopeCustomized,
    defaultSearchScopeSettings,
    SEARCH_SOURCE_KEYS,
} from './search-scope.js';

import { State } from '../app/state.js';

import { storeConfigs } from '../db/stores.js';

import {
    getAllFromIndexedDB,
    getFromIndexedDB,
    saveToIndexedDB,
    clearIndexedDBStore,
    performDBOperation,
    forEachBatchInStore,
    yieldToMain,
    bulkPutToIndexedDB,
    getStoreVersion,
} from '../db/indexeddb.js';

import {
    fetchGoogleDocs,
    parseShablonyContent,
    getOriginalShablonyData,
    normalizeShablonyData,
} from './google-docs.js';
import {
    tokenizeNormalized,
    suggestTokenVariants,
    indexQueryTokensFromUserQuery,
    stemWord,
    normalizeTextForIndex,
} from './search-normalize.js';
import {
    parseSearchQueryTagsAndText,
    itemMatchesAllTags,
    formatTagsForSearchSnippet,
    coerceTagsArray,
} from './global-tags.js';
import {
    navigateMainTabToAppealNotesMatch,
    findFirstWholeInnOccurrence,
    buildAppealNotesDigitQuerySuggestions,
    getNotesSourceForInnSearch,
} from './client-notes-search-nav.js';
import {
    showClientAnalyticsDetailModal,
    showClientAnalyticsInnHistoryModal,
} from './client-analytics.js';
import { normalizeInnForBlacklistLookup } from './client-analytics-blacklist-crosscheck.js';
import { NavigationSource } from './contextual-back-navigation.js';
import { additionalInfoPlainParts } from '../components/step-additional-info.js';
import { reminderSearchFields } from './context-reminders-core.js';
import { applyRankingRules } from './search-ranking-rules.js';
import { Spinner } from '../ui/kit/feedback.js';
import {
    isDebugEnabled,
    onSettingRestored,
    readJsonSetting,
    readSession,
    writeJsonSetting,
    writeSession,
} from '../services/settings-store.js';

/** Навигация из поиска — сохраняем предыдущий экран для iOS-подобного «назад» */
const NAV_FROM_SEARCH = { navigationSource: NavigationSource.PROGRAMMATIC };

/** Доменные синонимы для расширения запроса (ФНС/СФР/Росстат и т.д.) — единый источник с палитрой команд */
const QUERY_SYNONYMS = {
    fns: ['фнс', 'ифнс', 'налоговая', 'федеральная налоговая', 'fns', 'налог'],
    sfr: ['сфр', 'пфр', 'фсс', 'социальный фонд', 'пенсионный', 'sfr', 'pfr', 'fss'],
    rosstat: ['росстат', 'фсгс', 'статистика', 'rosstat'],
    rarp: ['рарп', 'фсрар', 'алкоголь', 'rarp'],
    rpn: ['рпн', 'росприроднадзор', 'природнадзор', 'rpn'],
};

/**
 * Стеммы слов фразы (без префиксов из tokenizeNormalized) — для синонимов ФНС/СФР и т.д.
 * @param {string} phrase
 * @returns {string[]}
 */
function stemsFromSynonymPhrase(phrase) {
    if (!phrase || typeof phrase !== 'string') return [];
    const norm = normalizeTextForIndex(phrase);
    return norm
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => stemWord(w))
        .filter((s) => s.length >= 2);
}

/**
 * Расширяет набор токенов запроса синонимами: если стем запроса совпадает со стемом фразы из группы,
 * добавляются только осмысленные стеммы (без коротких префиксов), иначе префиксный OR даёт «всё подряд».
 * @param {string[]} queryTokens — токены запроса (нормализованные/стеммы)
 * @returns {string[]} уникальные токены для поиска по индексу
 */
function expandQueryTokensWithSynonyms(queryTokens) {
    if (!queryTokens || queryTokens.length === 0) return queryTokens;
    const expanded = new Set(queryTokens);
    const tokenSet = new Set(queryTokens);
    for (const variants of Object.values(QUERY_SYNONYMS)) {
        let hasMatch = false;
        for (const phrase of variants) {
            const phraseStems = stemsFromSynonymPhrase(phrase);
            if (phraseStems.some((t) => tokenSet.has(t))) {
                hasMatch = true;
                break;
            }
        }
        if (hasMatch) {
            variants.forEach((phrase) => {
                stemsFromSynonymPhrase(phrase).forEach((t) => {
                    if (t.length >= 4 || isExceptionShortToken(t)) expanded.add(t);
                });
            });
        }
    }
    // Тезаурус предметной области (ЭЦП ↔ подпись/сертификат/ключ, ошибка ↔ сбой …): только для одиночных слов
    if (queryTokens.length === 1) {
        try {
            expandStemsSemantically(queryTokens)
                .slice(0, 8)
                .forEach((t) => expanded.add(t));
        } catch {
            /* тезаурус — улучшение; поиск работает и без него */
        }
    }
    return Array.from(expanded);
}

// ============================================================================
// СОСТОЯНИЕ МОДУЛЯ
// ============================================================================

// Кэш результатов поиска
const searchCache = new Map();

// Таймаут для debounced поиска
let searchTimeout;

// Мутабельная копия categoryDisplayInfo
let categoryDisplayInfo = { ...categoryDisplayInfoImported };

// Глобальные зависимости (устанавливаются через setSearchDependencies)
let algorithms = null;
let showNotification = null;
let setActiveTab = null;
let showAlgorithmDetail = null;
let showBookmarkDetailModal = null;
let showReglamentDetail = null;
let showReglamentsForCategory = null;
let loadingOverlayManager = null;
let debounce = null;
let isClientNotesWindowOpen = null;
let getClientNotesPanelTextarea = null;

const isSearchBuildDebug = () => typeof window !== 'undefined' && window.__DEBUG_SEARCH__ === true;

// ============================================================================
// УСТАНОВКА ЗАВИСИМОСТЕЙ
// ============================================================================

/**
 * Устанавливает зависимости для модуля поиска
 */
export function setSearchDependencies(deps) {
    if (deps.algorithms !== undefined) algorithms = deps.algorithms;
    if (deps.showNotification !== undefined) showNotification = deps.showNotification;
    if (deps.setActiveTab !== undefined) setActiveTab = deps.setActiveTab;
    if (deps.showAlgorithmDetail !== undefined) showAlgorithmDetail = deps.showAlgorithmDetail;
    if (deps.showBookmarkDetailModal !== undefined)
        showBookmarkDetailModal = deps.showBookmarkDetailModal;
    if (deps.showReglamentDetail !== undefined) showReglamentDetail = deps.showReglamentDetail;
    if (deps.showReglamentsForCategory !== undefined)
        showReglamentsForCategory = deps.showReglamentsForCategory;
    if (deps.loadingOverlayManager !== undefined)
        loadingOverlayManager = deps.loadingOverlayManager;
    if (deps.debounce !== undefined) debounce = deps.debounce;
    if (deps.categoryDisplayInfo !== undefined) categoryDisplayInfo = deps.categoryDisplayInfo;
    if (deps.isClientNotesWindowOpen !== undefined)
        isClientNotesWindowOpen = deps.isClientNotesWindowOpen;
    if (deps.getClientNotesPanelTextarea !== undefined)
        getClientNotesPanelTextarea = deps.getClientNotesPanelTextarea;
    if (deps.highlightAndScrollSedoItem !== undefined) {
        // Сохраняем ссылку на функцию из SEDO модуля
        window._highlightAndScrollSedoItem = deps.highlightAndScrollSedoItem;
    }
}

// ============================================================================
// ТОКЕНИЗАЦИЯ
// ============================================================================

/**
 * Токенизирует текст для поиска
 */
export function tokenize(text) {
    if (!text || typeof text !== 'string') {
        return [];
    }

    // Адреса внутренних ссылок ([Текст](#app/…)) не индексируем: ищется только текст ссылки.
    const normalizedText = stripAppLinkTokens(text)
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/[^a-zа-я0-9\s]/g, (c) => (c === '-' || c === '_' ? c : ' '))
        .replace(/\s+/g, ' ')
        .trim();

    const words = normalizedText.split(/\s+/).filter((word) => word.length > 0);
    const tokens = new Set();
    const MIN_TOKEN_LEN = 2;
    const MIN_PREFIX_LEN = 2;
    const MAX_PREFIX_LEN_FOR_TOKEN = 8;

    function addPrefixes(str, tokenSet) {
        if (!str || str.length < MIN_PREFIX_LEN) return;
        const maxPrefixLen = Math.min(str.length, MAX_PREFIX_LEN_FOR_TOKEN);
        for (let i = MIN_PREFIX_LEN; i <= maxPrefixLen; i++) {
            tokenSet.add(str.substring(0, i));
        }
    }

    words.forEach((word) => {
        if (word.length >= MIN_TOKEN_LEN) {
            tokens.add(word);
            addPrefixes(word, tokens);
        }

        const partsByHyphenOrUnderscore = word.split(/[-_]/);
        if (partsByHyphenOrUnderscore.length > 1) {
            partsByHyphenOrUnderscore.forEach((part) => {
                if (part.length >= MIN_TOKEN_LEN) {
                    tokens.add(part);
                    addPrefixes(part, tokens);
                }
            });
        }
    });

    return Array.from(tokens);
}

/**
 * Проверяет, является ли токен исключением для коротких токенов
 */
export function isExceptionShortToken(token) {
    const exceptions = new Set(['1с', '1c', 'сф', 'фн', 'фс', 'инн', 'иф', 'пф', 'ск', 'эц']);
    return exceptions.has(token);
}

// ============================================================================
// УТИЛИТЫ ЗАПРОСА
// ============================================================================

/**
 * Санитизирует поисковый запрос
 */
export function sanitizeQuery(query) {
    if (typeof query !== 'string') {
        console.warn(
            `[sanitizeQuery] Ожидалась строка, получен ${typeof query}. Возвращена пустая строка.`,
        );
        return '';
    }

    let sanitized = query.replace(/[<>"'&]/g, '').trim();
    sanitized = sanitized.toLowerCase().replace(/ё/g, 'е');

    const MAX_QUERY_LENGTH = 200;
    if (sanitized.length > MAX_QUERY_LENGTH) {
        console.warn(
            `[sanitizeQuery] Запрос "${sanitized.substring(0, 50)}..." (${
                sanitized.length
            } символов) был усечен до ${MAX_QUERY_LENGTH} символов.`,
        );
        sanitized = sanitized.substring(0, MAX_QUERY_LENGTH);
    }
    return sanitized;
}

/**
 * Определяет контекст поиска. Учитывает ключевые слова и синонимы (ФНС/СФР и т.д.).
 */
export function determineSearchContext(normalizedQuery) {
    const FNS_KEYWORDS = new Set([
        'фнс',
        'налог',
        'ифнс',
        'егрюл',
        'егрип',
        'егрн',
        'кнд',
        'декларац',
        'налоговая',
        'федеральная',
        'fns',
    ]);
    const SEDO_KEYWORDS = new Set(['сэдо', 'пвсо', 'сфр', 'фсс', 'извещение', 'элн', 'сообщение']);
    const PFR_KEYWORDS = new Set([
        'пфр',
        'пенсион',
        'снилс',
        'сзв',
        'опс',
        'социальный',
        'фонд',
        'pfr',
        'fss',
    ]);
    const SKZI_KEYWORDS = new Set([
        'скзи',
        'крипто',
        'шифр',
        'эцп',
        'электронная подпись',
        'сертификат',
    ]);

    const q = normalizedQuery.toLowerCase().replace(/ё/g, 'е').trim();
    if (FNS_KEYWORDS.has(q)) return 'fns';
    if (SEDO_KEYWORDS.has(q)) return 'sedo';
    if (PFR_KEYWORDS.has(q)) return 'pfr';
    if (SKZI_KEYWORDS.has(q)) return 'skzi';

    const queryWords = q.split(/\s+/);
    for (const word of queryWords) {
        if (FNS_KEYWORDS.has(word)) return 'fns';
        if (SEDO_KEYWORDS.has(word)) return 'sedo';
        if (PFR_KEYWORDS.has(word)) return 'pfr';
        if (SKZI_KEYWORDS.has(word)) return 'skzi';
    }
    return 'general';
}

/**
 * Проверяет, является ли запрос регулярным выражением
 */
export function isRegexQuery(query) {
    return query.startsWith('/') && query.endsWith('/');
}

// ============================================================================
// КЭШИРОВАНИЕ
// ============================================================================

/**
 * Получает кэшированные результаты
 */
export function getCachedResults(query) {
    const cached = searchCache.get(query);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
        return cached.results;
    }
    return null;
}

const MAX_SEARCH_CACHE_SIZE = 100;

/**
 * Кэширует результаты поиска (LRU: при переполнении удаляем самый старый по обращению).
 */
export function cacheResults(query, results) {
    // LRU: повторная вставка перемещает ключ в конец Map
    searchCache.delete(query);
    searchCache.set(query, {
        results: results,
        timestamp: Date.now(),
    });

    while (searchCache.size > MAX_SEARCH_CACHE_SIZE) {
        const oldestKey = searchCache.keys().next().value;
        if (oldestKey === undefined) break;
        searchCache.delete(oldestKey);
    }
}

// ============================================================================
// ИЗВЛЕЧЕНИЕ ТЕКСТА ДЛЯ ИНДЕКСАЦИИ
// ============================================================================

/**
 * Получает текстовое представление алгоритма для поиска
 */
export function getAlgorithmText(algoData) {
    const texts = {};
    if (!algoData || typeof algoData !== 'object') {
        return texts;
    }

    const cleanHtml = (text) =>
        typeof text === 'string'
            ? text
                  .replace(/<[^>]*>/g, ' ')
                  .replace(/\s+/g, ' ')
                  .trim()
            : '';

    if (algoData.title && typeof algoData.title === 'string') {
        const cleanedTitle = cleanHtml(algoData.title);
        if (cleanedTitle) texts.title = cleanedTitle;
    }

    let descriptionText = '';
    if (algoData.description && typeof algoData.description === 'string') {
        descriptionText = cleanHtml(algoData.description);
    }

    if (algoData.section && typeof getSectionName === 'function') {
        const sectionNameText = getSectionName(algoData.section);
        if (
            sectionNameText &&
            sectionNameText !== 'Основной' &&
            (!descriptionText ||
                !descriptionText.toLowerCase().includes(sectionNameText.toLowerCase()))
        ) {
            if (descriptionText) {
                descriptionText += ` ${sectionNameText}`;
            } else {
                descriptionText = sectionNameText;
            }
            texts.sectionNameForAlgo = sectionNameText;
        }
        if (algoData.section !== 'main') {
            texts.sectionIdForAlgo = algoData.section;
        }
    }

    if (descriptionText) {
        texts.description = descriptionText;
    }

    const stepsTextParts = [];
    if (algoData.steps && Array.isArray(algoData.steps)) {
        algoData.steps.forEach((step) => {
            if (!step || typeof step !== 'object') return;

            if (step.title && typeof step.title === 'string') {
                const cleanedStepTitle = cleanHtml(step.title);
                if (cleanedStepTitle) stepsTextParts.push(cleanedStepTitle);
            }

            if (step.description) {
                if (typeof step.description === 'string') {
                    const cleanedStepDesc = cleanHtml(step.description);
                    if (cleanedStepDesc) stepsTextParts.push(cleanedStepDesc);
                } else if (
                    typeof step.description === 'object' &&
                    step.description.type === 'list'
                ) {
                    if (step.description.intro && typeof step.description.intro === 'string') {
                        const cleanedIntro = cleanHtml(step.description.intro);
                        if (cleanedIntro) stepsTextParts.push(cleanedIntro);
                    }
                    if (Array.isArray(step.description.items)) {
                        step.description.items.forEach((item) => {
                            let itemText = '';
                            if (typeof item === 'string') {
                                itemText = cleanHtml(item);
                            } else if (item && typeof item.text === 'string') {
                                itemText = cleanHtml(item.text);
                            } else if (item && typeof item === 'object') {
                                try {
                                    itemText = cleanHtml(JSON.stringify(item));
                                } catch {
                                    // ignore malformed object serialization inside index preparation
                                }
                            }
                            if (itemText) stepsTextParts.push(itemText);
                        });
                    }
                }
            }

            if (step.example) {
                const exampleAsText = formatExampleForTextarea(step.example);
                if (exampleAsText && typeof exampleAsText === 'string') {
                    const cleanedExample = cleanHtml(exampleAsText);
                    if (cleanedExample) stepsTextParts.push(cleanedExample);
                }
            }

            if (Array.isArray(step.phoneNumbers)) {
                const phones = step.phoneNumbers
                    .filter((x) => typeof x === 'string' && x.trim())
                    .map((x) => cleanHtml(x));
                if (phones.length) stepsTextParts.push(phones.join(' '));
            }
            if (Array.isArray(step.headers)) {
                const hs = step.headers.filter((x) => typeof x === 'string').map(cleanHtml);
                if (hs.length) stepsTextParts.push(hs.join(' '));
            }

            for (const part of additionalInfoPlainParts(step)) {
                const cleanedAddInfo = cleanHtml(part);
                if (cleanedAddInfo) stepsTextParts.push(cleanedAddInfo);
            }
        });
    }
    const aggregatedStepsText = stepsTextParts.filter((part) => part && part.length > 0).join(' ');
    if (aggregatedStepsText) {
        texts.steps = aggregatedStepsText;
    }

    if (Array.isArray(algoData.tags) && algoData.tags.length) {
        const t = coerceTagsArray(algoData.tags);
        if (t.length) texts.tags = t.join(' ');
    }

    if (Array.isArray(algoData.groups) && algoData.groups.length) {
        const names = algoData.groups
            .map((g) => (g && typeof g === 'object' ? g.title || g.name || '' : ''))
            .filter((x) => typeof x === 'string' && x.trim())
            .map(cleanHtml);
        if (names.length) texts.groupNames = names.join(' ');
    }

    for (const key in algoData) {
        if (
            Object.prototype.hasOwnProperty.call(algoData, key) &&
            typeof algoData[key] === 'string'
        ) {
            const excludedKeys = [
                'id',
                'title',
                'description',
                'section',
                'dateAdded',
                'dateUpdated',
                'type',
                'aggregated_steps_content',
                'tags',
            ];
            if (!excludedKeys.includes(key) && texts[key] === undefined && !key.startsWith('_')) {
                const cleanedValue = cleanHtml(algoData[key]);
                if (cleanedValue) {
                    texts[key] = cleanedValue;
                }
            }
        }
    }
    return texts;
}

/**
 * Извлекает текст из элемента для индексации
 */
export function getTextForItem(storeName, itemData) {
    if (!itemData || typeof itemData !== 'object') {
        return {};
    }
    let textsByField = {};
    const MAIN_SEDO_GLOBAL_CONTENT_FIELD = 'mainSedoGlobalContent';

    const cleanHtml = (text) => {
        if (typeof text !== 'string') return '';
        return text
            .replace(/<[^>]*>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    };

    switch (storeName) {
        case 'shablony':
            if (itemData.title) {
                textsByField[`h${itemData.level || 3}`] = itemData.title;
            }
            if (itemData.content) {
                textsByField.content = itemData.content;
            }
            break;

        case 'algorithms':
            textsByField = getAlgorithmText(itemData);
            break;

        case 'links':
            if (itemData.title) textsByField.title = cleanHtml(itemData.title);
            if (itemData.link) textsByField.link_path = itemData.link;
            if (itemData.description) textsByField.description = cleanHtml(itemData.description);
            break;

        case 'bookmarks':
            if (itemData.title) textsByField.title = cleanHtml(itemData.title);
            if (itemData.description) textsByField.description = cleanHtml(itemData.description);

            if (itemData.url) {
                textsByField.url_original = itemData.url;
                try {
                    let fullUrl = itemData.url;
                    if (!fullUrl.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:)/i) && fullUrl.includes('.')) {
                        if (!fullUrl.startsWith('//')) {
                            fullUrl = 'https://' + fullUrl;
                        } else {
                            fullUrl = 'https:' + fullUrl;
                        }
                    } else if (
                        !fullUrl.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:)/i) &&
                        !fullUrl.includes('.')
                    ) {
                        textsByField.url_fallback_text = fullUrl.replace(/[.:/?=&#%@_]/g, ' ');
                    }

                    const urlObj = new URL(fullUrl);
                    if (urlObj.hostname) {
                        textsByField.url_hostname = urlObj.hostname.replace(/^www\./, '');
                    }
                    if (urlObj.pathname && urlObj.pathname !== '/') {
                        const pathParts = urlObj.pathname
                            .split(/[/_.-]+/)
                            .filter((p) => p && p.length > 2);
                        pathParts.forEach((part, i) => {
                            textsByField[`url_path_${i}`] = part;
                        });
                    }
                    if (urlObj.search) {
                        const searchParamsText = Array.from(urlObj.searchParams.entries())
                            .map(([key, value]) => `${key} ${value}`)
                            .join(' ');
                        if (searchParamsText.trim()) {
                            textsByField.url_query_params = searchParamsText.replace(
                                /[=&#%_]/g,
                                ' ',
                            );
                        }
                    }
                } catch {
                    textsByField.url_fallback_text = itemData.url.replace(/[.:/?=&#%@_]/g, ' ');
                }
            }
            if (itemData._folderNameForIndex) {
                textsByField.folderName = cleanHtml(itemData._folderNameForIndex);
            }
            if (Array.isArray(itemData.tags) && itemData.tags.length) {
                const t = coerceTagsArray(itemData.tags);
                if (t.length) textsByField.tags = t.join(' ');
            }
            break;

        case 'reglaments':
            if (itemData.title) textsByField.title = cleanHtml(itemData.title);
            if (itemData.content) textsByField.content = cleanHtml(itemData.content);
            if (
                itemData.category &&
                typeof categoryDisplayInfo === 'object' &&
                categoryDisplayInfo[itemData.category]
            ) {
                textsByField.categoryName = cleanHtml(categoryDisplayInfo[itemData.category].title);
            } else if (itemData.category) {
                textsByField.categoryName = cleanHtml(itemData.category);
            }
            if (Array.isArray(itemData.tags) && itemData.tags.length) {
                const t = coerceTagsArray(itemData.tags);
                if (t.length) textsByField.tags = t.join(' ');
            }
            break;

        case 'extLinks':
            if (itemData.title) textsByField.title = cleanHtml(itemData.title);
            if (itemData.url) textsByField.url_full = itemData.url;
            try {
                let fullUrlExt = itemData.url;
                if (!fullUrlExt.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:)/i) && fullUrlExt.includes('.')) {
                    if (!fullUrlExt.startsWith('//')) {
                        fullUrlExt = 'https://' + fullUrlExt;
                    } else {
                        fullUrlExt = 'https:' + fullUrlExt;
                    }
                }
                const urlObjExt = new URL(fullUrlExt);
                if (urlObjExt.hostname) {
                    textsByField.url_hostname = urlObjExt.hostname.replace(/^www\./, '');
                }
            } catch {
                textsByField.url_fallback_text = itemData.url.replace(/[.:/?=&#%@_]/g, ' ');
            }
            if (itemData.description) textsByField.description = cleanHtml(itemData.description);
            if (
                itemData.category &&
                typeof State.extLinkCategoryInfo === 'object' &&
                State.extLinkCategoryInfo[itemData.category]
            ) {
                textsByField.categoryName = cleanHtml(
                    State.extLinkCategoryInfo[itemData.category].name,
                );
            }
            break;

        case 'clientData':
            if (itemData.notes) {
                textsByField.notes = cleanHtml(itemData.notes);
            }
            break;

        case 'bookmarkFolders':
            if (itemData.name) textsByField.name = cleanHtml(itemData.name);
            break;

        case 'extLinkCategories':
            if (itemData.name) textsByField.name = cleanHtml(itemData.name);
            if (itemData.color) textsByField.color = cleanHtml(String(itemData.color));
            break;

        case 'reminders':
            textsByField = reminderSearchFields(itemData);
            break;

        case 'pdfFiles': {
            // Имя PDF ищется буквально (по токенам, префиксам и опечаткам), а не только по смыслу.
            const fname = typeof itemData.filename === 'string' ? itemData.filename : '';
            if (!fname) break;
            const base = fname.replace(/\.pdf$/i, '');
            const words = base
                .replace(/([a-zа-яё])([A-ZА-ЯЁ])/g, '$1 $2')
                .replace(/([A-Za-zА-Яа-яЁё])(\d)/g, '$1 $2')
                .replace(/(\d)([A-Za-zА-Яа-яЁё])/g, '$1 $2')
                .replace(/[_.\-()[\]{}+]+/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();
            textsByField = {
                title: fname,
                filenameWords: words,
                pdfMeta: 'pdf вложение файл документ',
            };
            // «Prikaz_SFR» находится и по «приказ сфр»: латиница имени транслитерируется в кириллицу.
            const ru = transliterateLatinQuery(words.toLowerCase());
            if (ru) textsByField.filenameRu = ru;
            if (itemData._ownerTitle) textsByField.ownerTitle = String(itemData._ownerTitle);
            break;
        }

        case 'blacklistedClients':
            if (itemData.organizationName)
                textsByField.organizationName = cleanHtml(itemData.organizationName);
            if (itemData.inn) textsByField.inn = cleanHtml(String(itemData.inn));
            if (itemData.phone) textsByField.phone = cleanHtml(String(itemData.phone));
            if (itemData.notes) textsByField.notes = cleanHtml(itemData.notes);
            break;

        case 'clientAnalyticsRecords':
            if (itemData.inn) textsByField.inn = cleanHtml(String(itemData.inn));
            if (itemData.kpp) textsByField.kpp = cleanHtml(String(itemData.kpp));
            if (itemData.phonesJoined)
                textsByField.phones = cleanHtml(String(itemData.phonesJoined));
            if (itemData.emailsJoined)
                textsByField.emails = cleanHtml(String(itemData.emailsJoined));
            if (itemData.question) textsByField.question = cleanHtml(String(itemData.question));
            if (itemData.contextSnippet)
                textsByField.contextSnippet = cleanHtml(String(itemData.contextSnippet));
            if (itemData.sourceFileName)
                textsByField.sourceFileName = cleanHtml(String(itemData.sourceFileName));
            if (itemData.listItemIndex != null) {
                textsByField.listItemIndex = cleanHtml(String(itemData.listItemIndex));
            }
            {
                let line = '';
                if (itemData.inn) line = `ИНН ${itemData.inn}`;
                else if (itemData.phonesJoined) line = `Тел. ${itemData.phonesJoined}`;
                else if (itemData.kpp) line = `КПП ${itemData.kpp}`;
                else line = `${itemData.sourceFileName || 'запись'}`;
                if (itemData.sourceFileName && itemData.inn) {
                    line = `${line} · ${itemData.sourceFileName}`;
                } else if (itemData.sourceFileName && !itemData.inn && itemData.phonesJoined) {
                    line = `${line} · ${itemData.sourceFileName}`;
                } else if (
                    itemData.sourceFileName &&
                    !itemData.inn &&
                    !itemData.phonesJoined &&
                    itemData.kpp
                ) {
                    line = `${line} · ${itemData.sourceFileName}`;
                }
                textsByField.titleLine = cleanHtml(line.trim());
            }
            break;

        case 'preferences': {
            const sedoKey = SEDO_CONFIG_KEY;
            if (itemData.id === sedoKey) {
                textsByField.name = 'Типы сообщений СЭДО СФР ФСС';
                let allSedoTextParts = [
                    'типы сообщений сэдо',
                    'сфр',
                    'фсс',
                    'пвсо',
                    'извещение',
                    'элн',
                    'уведомление',
                    'запрос',
                    'ответ',
                    'результат',
                    'регистрация',
                    'проактивное назначение пособий',
                    'прямые выплаты',
                    'электронный документооборот',
                    'социальный фонд',
                    'входящие',
                    'исходящие',
                ];

                if (itemData.articleLinks && Array.isArray(itemData.articleLinks)) {
                    itemData.articleLinks.forEach((linkItem) => {
                        if (linkItem && typeof linkItem === 'object') {
                            if (
                                linkItem.url &&
                                typeof linkItem.url === 'string' &&
                                linkItem.url.trim()
                            ) {
                                allSedoTextParts.push(
                                    linkItem.url
                                        .trim()
                                        .toLowerCase()
                                        .replace(/[.:/?=&#%@_]/g, ' '),
                                );
                            }
                            if (
                                linkItem.text &&
                                typeof linkItem.text === 'string' &&
                                linkItem.text.trim()
                            ) {
                                allSedoTextParts.push(linkItem.text.trim().toLowerCase());
                            }
                        } else if (typeof linkItem === 'string' && linkItem.trim()) {
                            allSedoTextParts.push(
                                linkItem
                                    .trim()
                                    .toLowerCase()
                                    .replace(/[.:/?=&#%@_]/g, ' '),
                            );
                        }
                    });
                }

                if (itemData.tables && Array.isArray(itemData.tables)) {
                    itemData.tables.forEach((table, tableIndex) => {
                        if (table.title) {
                            textsByField[`tableTitle_t${tableIndex}`] = table.title.toLowerCase();
                        }
                        if (Array.isArray(table.columns)) {
                            allSedoTextParts.push(
                                ...table.columns.map((c) => String(c).toLowerCase()),
                            );
                        }
                        if (Array.isArray(table.items)) {
                            table.items.forEach((rowItem, rowIndex) => {
                                if (table.isStaticList && typeof rowItem === 'string') {
                                    textsByField[`staticListItem_t${tableIndex}_r${rowIndex}`] =
                                        rowItem.toLowerCase();
                                } else if (typeof rowItem === 'object' && rowItem !== null) {
                                    Object.entries(rowItem).forEach(([key, cellValue]) => {
                                        if (
                                            cellValue !== null &&
                                            cellValue !== undefined &&
                                            String(cellValue).trim() !== ''
                                        ) {
                                            textsByField[
                                                `tableCell_t${tableIndex}_r${rowIndex}_f${key}`
                                            ] = String(cellValue).toLowerCase();
                                        }
                                    });
                                }
                            });
                        }
                    });
                }
                const uniqueLowercaseParts = Array.from(
                    new Set(
                        allSedoTextParts
                            .map((part) => String(part).trim())
                            .filter((part) => part.length > 0),
                    ),
                );
                textsByField[MAIN_SEDO_GLOBAL_CONTENT_FIELD] = uniqueLowercaseParts.join(' ');
            } else if (itemData.id === 'uiSettings') {
                textsByField.name =
                    'Настройки интерфейса кастомизация тема цвет размер шрифт панели';
            } else if (itemData.id === CATEGORY_INFO_KEY) {
                textsByField.name = 'Настройки категорий регламентов';
                if (itemData.data && typeof itemData.data === 'object') {
                    Object.values(itemData.data).forEach((catInfo) => {
                        if (catInfo && catInfo.title) {
                            textsByField[
                                `category_title_${catInfo.title.toLowerCase().replace(/\s/g, '_')}`
                            ] = catInfo.title;
                        }
                    });
                }
            }
            break;
        }

        default:
            Object.keys(itemData).forEach((key) => {
                const excludedKeys = [
                    'id',
                    'category',
                    'section',
                    'color',
                    'icon',
                    'link',
                    'url',
                    '_originalStore',
                    '_sectionKey',
                    'blob',
                    'parentId',
                    'parentType',
                    'stepIndex',
                    'screenshotIds',
                    'folder',
                ];
                if (
                    typeof itemData[key] === 'string' &&
                    !excludedKeys.includes(key) &&
                    !key.toLowerCase().includes('date') &&
                    !key.toLowerCase().includes('timestamp')
                ) {
                    const cleanedValue = cleanHtml(itemData[key]);
                    if (cleanedValue && textsByField[key] === undefined) {
                        textsByField[key] = cleanedValue;
                    }
                }
            });
            if (itemData.title && textsByField.title === undefined)
                textsByField.title = cleanHtml(itemData.title);
            if (itemData.name && textsByField.name === undefined)
                textsByField.name = cleanHtml(itemData.name);
            if (itemData.description && textsByField.description === undefined)
                textsByField.description = cleanHtml(itemData.description);
            if (itemData.content && textsByField.content === undefined)
                textsByField.content = cleanHtml(itemData.content);
            break;
    }
    enrichIndexTextFields(textsByField, itemData);
    return textsByField;
}

const RICH_HTML_KEYS = ['descriptionHtml', 'contentHtml', 'content', 'description', 'html'];

/**
 * Дополняет поля индекса тем, что иначе не находится: подписи к картинкам и цифры телефонов.
 * Мутирует textsByField.
 */
function enrichIndexTextFields(textsByField, itemData) {
    try {
        if (!textsByField || typeof textsByField !== 'object') return;
        const media = [];
        if (itemData && typeof itemData === 'object') {
            for (const k of RICH_HTML_KEYS) {
                const t = extractRichMediaText(itemData[k]);
                if (t) media.push(t);
            }
        }
        if (media.length && !textsByField.mediaText) {
            textsByField.mediaText = [...new Set(media)].join(' ');
        }
        const digits = new Set();
        for (const [k, v] of Object.entries(textsByField)) {
            if (k === 'phoneDigits' || typeof v !== 'string') continue;
            for (const d of phoneDigitVariants(v)) digits.add(d);
        }
        if (digits.size) textsByField.phoneDigits = [...digits].join(' ');
    } catch {
        /* обогащение необязательно */
    }
}

// ============================================================================
// ОПЕРАЦИИ С ИНДЕКСОМ
// ============================================================================

/**
 * Добавляет слово в поисковый индекс
 */
/**
 * Хранилища, которые не попадают в глобальный поиск (шапка, палитра команд, выбор ссылки).
 * База клиентов (clientAnalyticsRecords) ищется только внутри своего раздела.
 */
export const STORES_EXCLUDED_FROM_GLOBAL_SEARCH = Object.freeze(new Set(['clientAnalyticsRecords']));

/** @param {string|undefined|null} storeName */
export function isExcludedFromGlobalSearch(storeName) {
    return storeName != null && STORES_EXCLUDED_FROM_GLOBAL_SEARCH.has(String(storeName));
}

export async function addToSearchIndex(
    word,
    type,
    id,
    field,
    weight = 1,
    originalRefDetails = null,
) {
    if (isExcludedFromGlobalSearch(type)) return Promise.resolve();
    invalidateSearchTextCaches(); // данные меняются — семантический корпус глобального поиска собрать заново
    if (!State.db) {
        console.warn(`[addToSearchIndex V2] DB not ready. Word: ${word}, Type: ${type}, ID: ${id}`);
        return Promise.resolve();
    }

    if (!word || typeof word !== 'string' || word.trim() === '') {
        return Promise.resolve();
    }

    if (!type || typeof type !== 'string') {
        console.error(
            `[addToSearchIndex V2] Invalid type provided: ${type} (for word "${word}", id "${id}"). Skipping.`,
        );
        return Promise.resolve();
    }

    if (id === undefined || id === null) {
        console.error(
            `[addToSearchIndex V2] Invalid ID provided: ${id} (for word "${word}", type "${type}"). Skipping.`,
        );
        return Promise.resolve();
    }

    const normalizedWord = word.toLowerCase().replace(/ё/g, 'е');

    if (normalizedWord.length > 50) {
        console.warn(
            `[addToSearchIndex V2] Token too long, skipping: "${normalizedWord.substring(0, 20)}..." (length: ${normalizedWord.length})`,
        );
        return Promise.resolve();
    }

    if (normalizedWord.length < MIN_TOKEN_LEN_FOR_INDEX && !isExceptionShortToken(normalizedWord)) {
        return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
        let transaction;
        try {
            if (!State.db || typeof State.db.transaction !== 'function') {
                console.error(
                    `[addToSearchIndex V2] DB object is invalid or transaction method is missing. Word: "${normalizedWord}"`,
                );
                return reject(new Error('DB object invalid for transaction'));
            }
            transaction = State.db.transaction(['searchIndex'], 'readwrite');
        } catch (txError) {
            console.error(
                `[addToSearchIndex V2] Error creating transaction for word "${normalizedWord}":`,
                txError,
            );
            return reject(txError);
        }

        const store = transaction.objectStore('searchIndex');

        transaction.onerror = (event) => {
            console.error(
                `[addToSearchIndex V2] Transaction error for word "${normalizedWord}". Error: ${event.target.error?.name} - ${event.target.error?.message}.`,
            );
            reject(event.target.error || new Error('Transaction error in addToSearchIndex'));
        };
        transaction.onabort = (event) => {
            console.warn(
                `[addToSearchIndex V2] Transaction aborted for word "${normalizedWord}". Error: ${event.target.error?.name} - ${event.target.error?.message}.`,
            );
            reject(event.target.error || new Error('Transaction aborted in addToSearchIndex'));
        };

        const getRequest = store.get(normalizedWord);

        getRequest.onerror = (e_get) => {
            console.error(
                `[addToSearchIndex V2] Error getting entry for word "${normalizedWord}":`,
                e_get.target.error,
            );
            reject(e_get.target.error || new Error('Failed to get entry from searchIndex'));
        };

        getRequest.onsuccess = (e_get) => {
            try {
                const existingEntry = e_get.target.result;
                const newRefData = {
                    type: type,
                    id: String(id),
                    field: field || 'unknown',
                    weight: Math.max(0.1, Math.min(10, parseFloat(weight) || 1)),
                    store: type,
                };

                if (originalRefDetails && typeof originalRefDetails === 'object') {
                    if (typeof originalRefDetails.tableIndex === 'number')
                        newRefData.tableIndex = originalRefDetails.tableIndex;
                    if (typeof originalRefDetails.rowIndex === 'number')
                        newRefData.rowIndex = originalRefDetails.rowIndex;
                    if (typeof originalRefDetails.stepIndex === 'number')
                        newRefData.stepIndex = originalRefDetails.stepIndex;
                    if (originalRefDetails.blockIndex !== undefined)
                        newRefData.blockIndex = originalRefDetails.blockIndex;
                    if (originalRefDetails.title) newRefData.title = originalRefDetails.title;
                    if (originalRefDetails.description)
                        newRefData.description = originalRefDetails.description;
                    if (originalRefDetails.field) newRefData.field = originalRefDetails.field;
                }

                let putRequest;
                if (existingEntry) {
                    const refExists = existingEntry.refs.some(
                        (existingRef) =>
                            existingRef.id === newRefData.id &&
                            existingRef.type === newRefData.type &&
                            existingRef.field === newRefData.field &&
                            existingRef.tableIndex === newRefData.tableIndex &&
                            existingRef.rowIndex === newRefData.rowIndex &&
                            existingRef.stepIndex === newRefData.stepIndex &&
                            existingRef.blockIndex === newRefData.blockIndex,
                    );

                    if (!refExists) {
                        if (existingEntry.refs.length < MAX_REFS_PER_WORD) {
                            existingEntry.refs.push(newRefData);
                            putRequest = store.put(existingEntry);
                        } else {
                            resolve();
                            return;
                        }
                    } else {
                        resolve();
                        return;
                    }
                } else {
                    putRequest = store.put({ word: normalizedWord, refs: [newRefData] });
                }

                if (putRequest) {
                    putRequest.onerror = (e_put) => {
                        console.error(
                            `[addToSearchIndex V2] Error putting entry for word "${normalizedWord}":`,
                            e_put.target.error,
                        );
                        reject(
                            e_put.target.error || new Error('Failed to put entry into searchIndex'),
                        );
                    };
                    putRequest.onsuccess = () => {
                        resolve();
                    };
                }
            } catch (processingError) {
                console.error(
                    `[addToSearchIndex V2] Error processing entry for word "${normalizedWord}":`,
                    processingError,
                );
                reject(processingError);
            }
        };
    });
}

/**
 * Нормализует слово для индекса; null — слово не индексируется (пустое, слишком длинное/короткое).
 * @param {unknown} word
 * @returns {string|null}
 */
function normalizeWordForIndex(word) {
    if (!word || typeof word !== 'string' || word.trim() === '') return null;
    const normalizedWord = word.toLowerCase().replace(/ё/g, 'е');
    if (normalizedWord.length > 50) return null;
    if (normalizedWord.length < MIN_TOKEN_LEN_FOR_INDEX && !isExceptionShortToken(normalizedWord)) {
        return null;
    }
    return normalizedWord;
}

/** Собирает ссылку (ref) индекса в едином формате для точечной и пакетной записи. */
function buildSearchIndexRef(type, id, field, weight, originalRefDetails) {
    const ref = {
        type: type,
        id: String(id),
        field: field || 'unknown',
        weight: Math.max(0.1, Math.min(10, parseFloat(weight) || 1)),
        store: type,
    };
    if (originalRefDetails && typeof originalRefDetails === 'object') {
        if (typeof originalRefDetails.tableIndex === 'number')
            ref.tableIndex = originalRefDetails.tableIndex;
        if (typeof originalRefDetails.rowIndex === 'number')
            ref.rowIndex = originalRefDetails.rowIndex;
        if (typeof originalRefDetails.stepIndex === 'number')
            ref.stepIndex = originalRefDetails.stepIndex;
        if (originalRefDetails.blockIndex !== undefined)
            ref.blockIndex = originalRefDetails.blockIndex;
        if (originalRefDetails.title) ref.title = originalRefDetails.title;
        if (originalRefDetails.description) ref.description = originalRefDetails.description;
        if (originalRefDetails.field) ref.field = originalRefDetails.field;
    }
    return ref;
}

function isSameSearchIndexRef(a, b) {
    return (
        a.id === b.id &&
        a.type === b.type &&
        a.field === b.field &&
        a.tableIndex === b.tableIndex &&
        a.rowIndex === b.rowIndex &&
        a.stepIndex === b.stepIndex &&
        a.blockIndex === b.blockIndex
    );
}

/**
 * Пакетная запись токенов одного элемента в индекс ОДНОЙ транзакцией.
 * Раньше на каждый токен открывалась отдельная readwrite-транзакция: сохранение одной
 * ссылки занимало секунды, а первый запуск приложения — около минуты.
 * @param {Array<{word:string,type:string,id:string|number,field?:string,weight?:number,details?:object}>} entries
 * @returns {Promise<void>}
 */
export async function addManyToSearchIndex(entries) {
    if (!Array.isArray(entries) || entries.length === 0) return;
    indexVocabularyCache = null;
    invalidateSearchTextCaches();
    if (!State.db || typeof State.db.transaction !== 'function') {
        console.warn('[addManyToSearchIndex] DB not ready.');
        return;
    }
    /** @type {Map<string, object[]>} */
    const byWord = new Map();
    for (const entry of entries) {
        if (!entry || !entry.type || typeof entry.type !== 'string') continue;
        if (entry.id === undefined || entry.id === null) continue;
        const word = normalizeWordForIndex(entry.word);
        if (!word) continue;
        const ref = buildSearchIndexRef(
            entry.type,
            entry.id,
            entry.field,
            entry.weight,
            entry.details,
        );
        let refs = byWord.get(word);
        if (!refs) {
            refs = [];
            byWord.set(word, refs);
        }
        if (!refs.some((r) => isSameSearchIndexRef(r, ref))) refs.push(ref);
    }
    if (byWord.size === 0) return;

    await new Promise((resolve, reject) => {
        let tx;
        try {
            tx = State.db.transaction(['searchIndex'], 'readwrite', {
                durability: 'relaxed',
            });
        } catch {
            try {
                tx = State.db.transaction(['searchIndex'], 'readwrite');
            } catch (txError) {
                reject(txError);
                return;
            }
        }
        const store = tx.objectStore('searchIndex');
        tx.oncomplete = () => resolve();
        tx.onerror = (e) => reject(e.target?.error || new Error('Transaction error'));
        tx.onabort = (e) => reject(e.target?.error || new Error('Transaction aborted'));
        for (const [word, newRefs] of byWord) {
            const getRequest = store.get(word);
            getRequest.onsuccess = () => {
                const existing = getRequest.result;
                if (!existing || !Array.isArray(existing.refs)) {
                    store.put({ word, refs: newRefs.slice(0, MAX_REFS_PER_WORD) });
                    return;
                }
                let changed = false;
                for (const ref of newRefs) {
                    if (existing.refs.length >= MAX_REFS_PER_WORD) break;
                    if (existing.refs.some((r) => isSameSearchIndexRef(r, ref))) continue;
                    existing.refs.push(ref);
                    changed = true;
                }
                if (changed) store.put(existing);
            };
        }
    });
}

/**
 * Набор токенов элемента по полям (как их пишет индексатор).
 * @returns {Map<string, Set<string>>} поле → токены
 */
function collectItemTokensByField(storeName, item) {
    const out = new Map();
    if (!item || typeof item !== 'object') return out;
    for (const [field, text] of Object.entries(getTextForItem(storeName, item))) {
        if (typeof text !== 'string' || !text.trim()) continue;
        const set = new Set();
        for (const t of tokenizeNormalized(text)) {
            const w = normalizeWordForIndex(t);
            if (w) set.add(w);
        }
        if (set.size) out.set(field, set);
    }
    return out;
}

/**
 * Обновление индекса по разнице токенов «было → стало» для одного элемента без вложенных
 * ссылок (заметки клиента). Полный проход курсором по всему индексу на каждое автосохранение
 * заметок заметно тормозил ввод на больших базах.
 * @returns {Promise<boolean>} false — применить нельзя (вызывающий делает полный путь)
 */
export async function updateIndexByTokenDiff(storeName, id, oldItem, newItem) {
    if (!State.db || !oldItem || !newItem) return false;
    const weights = FIELD_WEIGHTS[storeName] || FIELD_WEIGHTS.default;
    const before = collectItemTokensByField(storeName, oldItem);
    const after = collectItemTokensByField(storeName, newItem);
    const refId = String(id);
    /** @type {Map<string, Set<string>>} слово → поля, из которых ссылку убрать */
    const toRemove = new Map();
    const toAdd = [];
    const fields = new Set([...before.keys(), ...after.keys()]);
    for (const field of fields) {
        const was = before.get(field) || new Set();
        const now = after.get(field) || new Set();
        for (const w of was) {
            if (!now.has(w)) {
                if (!toRemove.has(w)) toRemove.set(w, new Set());
                toRemove.get(w).add(field);
            }
        }
        for (const w of now) {
            if (!was.has(w)) {
                toAdd.push({
                    word: w,
                    type: storeName,
                    id: refId,
                    field,
                    weight: weights[field] || 1.0,
                    details: { field },
                });
            }
        }
    }
    try {
        if (toRemove.size > 0) {
            await new Promise((resolve, reject) => {
                const tx = State.db.transaction('searchIndex', 'readwrite');
                const store = tx.objectStore('searchIndex');
                tx.oncomplete = resolve;
                tx.onerror = (e) => reject(e.target.error);
                tx.onabort = (e) => reject(e.target.error || new Error('Transaction aborted'));
                for (const [word, fieldsToDrop] of toRemove) {
                    const req = store.get(word);
                    req.onsuccess = () => {
                        const entry = req.result;
                        if (!entry || !Array.isArray(entry.refs)) return;
                        const kept = entry.refs.filter(
                            (r) =>
                                !(
                                    r.type === storeName &&
                                    String(r.id) === refId &&
                                    fieldsToDrop.has(r.field)
                                ),
                        );
                        if (kept.length === entry.refs.length) return;
                        if (kept.length === 0) store.delete(word);
                        else store.put({ ...entry, refs: kept });
                    };
                }
            });
        }
        await addManyToSearchIndex(toAdd);
        invalidateSearchTextCaches();
        return true;
    } catch (e) {
        console.warn('[search] точечное обновление индекса не удалось, полный путь:', e);
        return false;
    }
}

/** Разделы, где правка обновляет индекс по разнице записей, а не полным проходом по индексу. */
export const ENTRY_DIFF_STORES = new Set([
    'algorithms',
    'bookmarks',
    'links',
    'extLinks',
    'reglaments',
    'blacklistedClients',
    'bookmarkFolders',
    'extLinkCategories',
    'reminders',
    'pdfFiles',
]);

/** Ключ ссылки индекса: слово + те же поля, по которым isSameSearchIndexRef считает ссылки равными. */
function indexEntryKey(entry) {
    const word = normalizeWordForIndex(entry.word);
    if (!word) return null;
    const ref = buildSearchIndexRef(entry.type, entry.id, entry.field, entry.weight, entry.details);
    return `${word}\u0001${ref.field}\u0001${ref.tableIndex ?? ''}\u0001${ref.rowIndex ?? ''}\u0001${ref.stepIndex ?? ''}\u0001${ref.blockIndex ?? ''}`;
}

/**
 * Разница записей индекса «было → стало» (чистая функция, для тестов и точечного обновления).
 * @returns {{ add: object[], remove: Map<string, object[]> }|null} remove: слово → ссылки к удалению
 */
export function diffIndexEntries(storeName, oldItem, newItem) {
    const before = buildIndexEntriesForItem(storeName, oldItem);
    const after = buildIndexEntriesForItem(storeName, newItem);
    if (!before || !after) return null;
    const idOf = (list) => (list.length ? String(list[0].id) : null);
    const oldId = idOf(before);
    const newId = idOf(after);
    // Сменился идентификатор — разница по словам неприменима.
    if (oldId !== null && newId !== null && oldId !== newId) return null;
    const beforeKeys = new Map();
    for (const e of before) {
        const k = indexEntryKey(e);
        if (k && !beforeKeys.has(k)) beforeKeys.set(k, e);
    }
    const afterKeys = new Map();
    for (const e of after) {
        const k = indexEntryKey(e);
        if (k && !afterKeys.has(k)) afterKeys.set(k, e);
    }
    const add = [];
    for (const [k, e] of afterKeys) if (!beforeKeys.has(k)) add.push(e);
    const remove = new Map();
    for (const [k, e] of beforeKeys) {
        if (afterKeys.has(k)) continue;
        const word = normalizeWordForIndex(e.word);
        const ref = buildSearchIndexRef(e.type, e.id, e.field, e.weight, e.details);
        if (!remove.has(word)) remove.set(word, []);
        remove.get(word).push(ref);
    }
    return { add, remove };
}

/**
 * Точечное обновление индекса для правки записи любого раздела из ENTRY_DIFF_STORES:
 * затрагиваются только изменившиеся слова (раньше — проход курсором по всему индексу).
 * @returns {Promise<boolean>} false — применить нельзя (вызывающий делает полный путь)
 */
export async function updateIndexByEntryDiff(storeName, oldItem, newItem) {
    if (!State.db || !oldItem || !newItem || !ENTRY_DIFF_STORES.has(storeName)) return false;
    const diff = diffIndexEntries(storeName, oldItem, newItem);
    if (!diff) return false;
    try {
        if (diff.remove.size > 0) {
            await new Promise((resolve, reject) => {
                const tx = State.db.transaction('searchIndex', 'readwrite');
                const store = tx.objectStore('searchIndex');
                tx.oncomplete = resolve;
                tx.onerror = (e) => reject(e.target.error);
                tx.onabort = (e) => reject(e.target.error || new Error('Transaction aborted'));
                for (const [word, refs] of diff.remove) {
                    const req = store.get(word);
                    req.onsuccess = () => {
                        const entry = req.result;
                        if (!entry || !Array.isArray(entry.refs)) return;
                        const kept = entry.refs.filter(
                            (r) =>
                                !refs.some(
                                    (x) =>
                                        r.type === x.type &&
                                        String(r.id) === x.id &&
                                        isSameSearchIndexRef({ ...r, id: String(r.id) }, x),
                                ),
                        );
                        if (kept.length === entry.refs.length) return;
                        if (kept.length === 0) store.delete(word);
                        else store.put({ ...entry, refs: kept });
                    };
                }
            });
        }
        await addManyToSearchIndex(diff.add);
        invalidateSearchTextCaches();
        return true;
    } catch (e) {
        console.warn('[search] точечное обновление индекса не удалось, полный путь:', e);
        return false;
    }
}

/** Имя папки закладки для индекса (как его подставляет updateSearchIndex). */
async function bookmarkFolderNameForIndex(folder) {
    if (!folder || folder === ARCHIVE_FOLDER_ID) return undefined;
    const id = parseInt(folder, 10);
    if (isNaN(id)) return undefined;
    try {
        return (await getFromIndexedDB('bookmarkFolders', id))?.name || undefined;
    } catch {
        return undefined;
    }
}

/**
 * Удаляет элемент из поискового индекса
 */
export async function removeFromSearchIndex(itemId, itemType) {
    invalidateSearchTextCaches(); // данные меняются — семантический корпус глобального поиска собрать заново
    return removeManyFromSearchIndex(itemType, [itemId]);
}

/**
 * Удаляет из индекса сразу набор элементов одного типа ОДНИМ проходом курсора
 * в одной readwrite-транзакции (чтение и запись атомарны). Для пакетных операций
 * (очистка раздела, удаление файла/пачки) вместо O(N × размер индекса).
 * @param {string} itemType
 * @param {Iterable<string|number>} itemIds
 */
export async function removeManyFromSearchIndex(itemType, itemIds, opts = {}) {
    if (isExcludedFromGlobalSearch(itemType)) return; // см. updateSearchIndex
    invalidateSearchTextCaches(); // данные меняются — семантический корпус глобального поиска собрать заново
    if (!State.db) {
        return;
    }
    const idSet = new Set(Array.from(itemIds, (x) => String(x)));
    if (idSet.size === 0) return;
    // Точечный путь: если переданы прежние данные записей (неизменяемые clientAnalyticsRecords),
    // затрагиваем только их токены, а не весь индекс (полный проход — десятки секунд на больших базах).
    if (
        itemType === 'clientAnalyticsRecords' &&
        Array.isArray(opts.items) &&
        opts.items.length > 0 &&
        opts.items.length <= 20000 &&
        opts.items.length === idSet.size
    ) {
        const ok = await removeAnalyticsRecordsFromIndexByTokens(opts.items, idSet);
        if (ok) return;
    }
    try {
        const transaction = State.db.transaction('searchIndex', 'readwrite');
        const store = transaction.objectStore('searchIndex');
        const done = new Promise((resolve, reject) => {
            transaction.oncomplete = resolve;
            transaction.onerror = (e) => reject(e.target.error);
            transaction.onabort = (e) => reject(e.target.error || new Error('Transaction aborted'));
        });
        const request = store.openCursor();
        request.onsuccess = (event) => {
            const cursor = event.target.result;
            if (!cursor) return;
            const entry = cursor.value;
            const before = entry.refs.length;
            const kept = entry.refs.filter(
                (ref) => !(ref.type === itemType && idSet.has(String(ref.id))),
            );
            if (kept.length === 0) {
                cursor.delete();
            } else if (kept.length < before) {
                entry.refs = kept;
                cursor.update(entry);
            }
            cursor.continue();
        };
        await done;
    } catch (error) {
        console.error(`[removeManyFromSearchIndex] Error for ${itemType} (${idSet.size}):`, error);
    }
}

/** Точечное удаление набора записей clientAnalyticsRecords по их токенам (см. removeManyFromSearchIndex). */
async function removeAnalyticsRecordsFromIndexByTokens(items, idSet) {
    try {
        const words = new Set();
        let sliceStart = performance.now();
        for (const item of items) {
            if (!item || item.id == null) return false;
            for (const text of Object.values(getTextForItem('clientAnalyticsRecords', item))) {
                if (typeof text !== 'string' || !text.trim()) continue;
                for (const t of tokenizeNormalized(text)) words.add(t);
            }
            if (performance.now() - sliceStart > 12) {
                await yieldToMain();
                sliceStart = performance.now();
            }
        }
        if (words.size === 0) return false;
        const list = Array.from(words);
        const CHUNK = 5000;
        for (let off = 0; off < list.length; off += CHUNK) {
            const slice = list.slice(off, off + CHUNK);
            await new Promise((resolve, reject) => {
                const tx = State.db.transaction('searchIndex', 'readwrite');
                const store = tx.objectStore('searchIndex');
                tx.oncomplete = resolve;
                tx.onerror = (e) => reject(e.target.error);
                tx.onabort = (e) => reject(e.target.error || new Error('Transaction aborted'));
                for (const word of slice) {
                    const req = store.get(word);
                    req.onsuccess = () => {
                        const entry = req.result;
                        if (!entry) return;
                        const kept = entry.refs.filter(
                            (r) => !(r.type === 'clientAnalyticsRecords' && idSet.has(String(r.id))),
                        );
                        if (kept.length === entry.refs.length) return;
                        if (kept.length === 0) store.delete(word);
                        else store.put({ ...entry, refs: kept });
                    };
                }
            });
            await yieldToMain();
        }
        return true;
    } catch (e) {
        console.warn('[search] пакетное точечное удаление не удалось, полный проход:', e);
        return false;
    }
}

/**
 * Точечное удаление записи clientAnalyticsRecords из индекса по её токенам
 * (записи раздела неизменяемы, токены воспроизводимы) — без полного прохода по индексу.
 * Возвращает false, если применить нельзя (тогда вызывающий делает полный проход).
 * @param {object} oldItemData
 */
async function removeAnalyticsRecordFromIndexByTokens(oldItemData) {
    if (!State.db || !oldItemData || oldItemData.id == null) return false;
    try {
        const words = new Set();
        for (const text of Object.values(getTextForItem('clientAnalyticsRecords', oldItemData))) {
            if (typeof text !== 'string' || !text.trim()) continue;
            for (const t of tokenizeNormalized(text)) words.add(t);
        }
        if (words.size === 0) return false; // недостаточно данных для точечного удаления
        const id = String(oldItemData.id);
        const transaction = State.db.transaction('searchIndex', 'readwrite');
        const store = transaction.objectStore('searchIndex');
        const done = new Promise((resolve, reject) => {
            transaction.oncomplete = resolve;
            transaction.onerror = (e) => reject(e.target.error);
            transaction.onabort = (e) => reject(e.target.error || new Error('Transaction aborted'));
        });
        for (const word of words) {
            const req = store.get(word);
            req.onsuccess = () => {
                const entry = req.result;
                if (!entry) return;
                const kept = entry.refs.filter(
                    (r) => !(r.type === 'clientAnalyticsRecords' && String(r.id) === id),
                );
                if (kept.length === entry.refs.length) return;
                if (kept.length === 0) store.delete(word);
                else store.put({ ...entry, refs: kept });
            };
        }
        await done;
        return true;
    } catch (e) {
        console.warn('[search] точечное удаление из индекса не удалось, полный проход:', e);
        return false;
    }
}

/**
 * Пакетное добавление простых записей (одно хранилище, поля из getTextForItem) в индекс:
 * токены собираются в памяти по порции, затем сливаются с индексом ОДНОЙ транзакцией.
 * Семантика ссылок совпадает с построением индекса (store/type/id/field/weight, лимит MAX_REFS_PER_WORD,
 * без дублей id+field). Для клиентской аналитики и массовых вставок закладок.
 * @param {string} storeName
 * @param {object[]} items  записи с id
 * @param {(item: object) => object} [prepare] подготовка записи (например добавить _folderNameForIndex)
 */
export async function bulkAddToSearchIndex(storeName, items, prepare = null) {
    if (isExcludedFromGlobalSearch(storeName)) return;
    invalidateSearchTextCaches(); // данные меняются — семантический корпус глобального поиска собрать заново
    if (!State.db || !Array.isArray(items) || items.length === 0) return;
    const batch = new Map();
    const weights = FIELD_WEIGHTS[storeName] || FIELD_WEIGHTS.default;
    let sliceStart = performance.now();
    for (const raw of items) {
        if (!raw || raw.id == null) continue;
        const item = prepare ? prepare(raw) : raw;
        const id = String(item.id);
        const seen = new Set();
        for (const [fieldKey, text] of Object.entries(getTextForItem(storeName, item))) {
            if (!text || typeof text !== 'string' || text.trim() === '') continue;
            const ref = {
                store: storeName,
                type: storeName,
                id,
                field: fieldKey,
                weight: weights[fieldKey] || 1.0,
            };
            for (const token of tokenizeNormalized(text)) {
                if (token.length < MIN_TOKEN_LEN_FOR_INDEX && !isExceptionShortToken(token))
                    continue;
                const dk = `${token}\u0001${fieldKey}`;
                if (seen.has(dk)) continue;
                seen.add(dk);
                let refs = batch.get(token);
                if (!refs) {
                    refs = [];
                    batch.set(token, refs);
                }
                refs.push(ref);
            }
        }
        if (performance.now() - sliceStart > 12) {
            await yieldToMain();
            sliceStart = performance.now();
        }
    }
    if (batch.size === 0) return;
    const words = Array.from(batch.keys());
    const CHUNK = 6000;
    for (let off = 0; off < words.length; off += CHUNK) {
        const slice = words.slice(off, off + CHUNK);
        await new Promise((resolve, reject) => {
            const tx = State.db.transaction('searchIndex', 'readwrite');
            const store = tx.objectStore('searchIndex');
            tx.oncomplete = resolve;
            tx.onerror = (e) => reject(e.target.error);
            tx.onabort = (e) => reject(e.target.error || new Error('Transaction aborted'));
            for (const word of slice) {
                const add = batch.get(word);
                const req = store.get(word);
                req.onsuccess = () => {
                    const entry = req.result;
                    if (!entry) {
                        store.put({ word, refs: add.slice(0, MAX_REFS_PER_WORD) });
                        return;
                    }
                    const have = new Set(entry.refs.map((r) => `${r.type}\u0001${r.id}\u0001${r.field}`));
                    let changed = false;
                    for (const r of add) {
                        if (entry.refs.length >= MAX_REFS_PER_WORD) break;
                        const k = `${r.type}\u0001${r.id}\u0001${r.field}`;
                        if (have.has(k)) continue;
                        have.add(k);
                        entry.refs.push(r);
                        changed = true;
                    }
                    if (changed) store.put(entry);
                };
            }
        });
        await yieldToMain();
    }
}

/**
 * Обновляет поисковый индекс для элемента
 */
export async function updateSearchIndex(
    storeName,
    itemId,
    newItemData,
    operation,
    oldItemData = null,
) {
    // Хранилища вне глобального поиска в индекс не пишутся; старые записи вычищает пересборка
    // (SEARCH_INDEX_SCHEMA), а до неё их отсекает выдача — проход по индексу при удалении не нужен.
    if (isExcludedFromGlobalSearch(storeName)) return;
    invalidateSearchTextCaches(); // данные меняются — семантический корпус глобального поиска собрать заново
    const LOG_PREFIX_USI = `[updateSearchIndex V4 - Google Docs Logic]`;

    if (storeName === 'shablony') {
        const docId = itemId;
        console.log(
            `${LOG_PREFIX_USI} Начало индексации для Google Doc: ${storeName} (ID: ${docId})`,
        );

        await removeFromSearchIndex(docId, storeName);
        console.log(`${LOG_PREFIX_USI} Старые записи для ${docId} удалены из индекса.`);

        if (operation !== 'delete' && Array.isArray(newItemData)) {
            if (storeName === 'shablony') {
                const blocks = newItemData;
                for (let i = 0; i < blocks.length; i++) {
                    const block = blocks[i];
                    await updateSearchIndexForItem(
                        { ...block, _internal_block_index: block.originalIndex },
                        'shablony',
                        docId,
                    );
                }
            }
        }
        console.log(`${LOG_PREFIX_USI} Индексация для ${storeName} (ID: ${docId}) завершена.`);
        return;
    }

    if (!State.db) {
        console.warn(
            `${LOG_PREFIX_USI} DB not ready. Index for ${storeName}:${itemId} (op: ${operation}) not updated.`,
        );
        return;
    }
    if (storeName === 'searchIndex') {
        console.log(`${LOG_PREFIX_USI} Attempt to index 'searchIndex' store. Skipping.`);
        return;
    }

    console.log(
        `${LOG_PREFIX_USI} Operation: ${operation}, Store: ${storeName}, ItemID: ${itemId}`,
    );

    if ((operation === 'add' || operation === 'update') && !newItemData) {
        console.error(
            `${LOG_PREFIX_USI} newItemData is required for '${operation}' operation on ${storeName}:${itemId}. Index not updated.`,
        );
        return;
    }

    let refItemId;
    if (storeName === 'clientData') {
        refItemId = 'current';
    } else if (storeName === 'preferences' && itemId === SEDO_CONFIG_KEY) {
        refItemId = SEDO_CONFIG_KEY;
    } else if (itemId === undefined || itemId === null) {
        if (newItemData && newItemData.id !== undefined) {
            refItemId = String(newItemData.id);
        } else {
            console.error(
                `${LOG_PREFIX_USI} itemId is undefined/null and newItemData.id is also undefined for store '${storeName}'. Operation: ${operation}. Index not updated.`,
            );
            return;
        }
    } else {
        const storeConfig = storeConfigs.find((sc) => sc.name === storeName);
        if (storeConfig && storeConfig.options && storeConfig.options.autoIncrement) {
            refItemId = Number(itemId);
            if (isNaN(refItemId)) {
                console.error(
                    `${LOG_PREFIX_USI} Cannot convert itemId '${itemId}' to number for autoIncrement store '${storeName}'.`,
                );
                return;
            }
        } else {
            refItemId = String(itemId);
        }
    }

    try {
        if (
            operation === 'update' &&
            storeName === 'clientData' &&
            oldItemData &&
            newItemData &&
            (await updateIndexByTokenDiff(storeName, refItemId, oldItemData, newItemData))
        ) {
            return;
        }
        if (operation === 'delete') {
            if (
                storeName === 'clientAnalyticsRecords' &&
                oldItemData &&
                (await removeAnalyticsRecordFromIndexByTokens(oldItemData))
            ) {
                return;
            }
            await removeFromSearchIndex(refItemId, storeName);
            console.log(`${LOG_PREFIX_USI} Index entries removed for ${storeName}:${refItemId}`);
        } else if (operation === 'add' || operation === 'update') {
            let dataForIndexing = { ...newItemData };
            let oldForIndexing = oldItemData ? { ...oldItemData } : null;
            if (dataForIndexing.id === undefined && refItemId !== undefined) {
                dataForIndexing.id = refItemId;
            }

            if (
                storeName === 'bookmarks' &&
                dataForIndexing.folder &&
                dataForIndexing.folder !== ARCHIVE_FOLDER_ID
            ) {
                try {
                    const folderIdToFetch = parseInt(dataForIndexing.folder, 10);
                    if (!isNaN(folderIdToFetch)) {
                        const folderData = await getFromIndexedDB(
                            'bookmarkFolders',
                            folderIdToFetch,
                        );
                        if (folderData && folderData.name) {
                            dataForIndexing._folderNameForIndex = folderData.name;
                        }
                    }
                } catch (e) {
                    console.warn(
                        `${LOG_PREFIX_USI} Could not fetch folder name for bookmark ${refItemId}: ${e.message}`,
                    );
                }
            }

            // Точечный путь для правки: только изменившиеся слова. Закладки — если ни старая,
            // ни новая версия не в архиве (архив в индекс не попадает).
            if (
                operation === 'update' &&
                oldForIndexing &&
                ENTRY_DIFF_STORES.has(storeName) &&
                !(
                    storeName === 'bookmarks' &&
                    (dataForIndexing.folder === ARCHIVE_FOLDER_ID ||
                        oldForIndexing.folder === ARCHIVE_FOLDER_ID)
                )
            ) {
                if (oldForIndexing.id === undefined) oldForIndexing.id = dataForIndexing.id;
                if (storeName === 'bookmarks') {
                    oldForIndexing._folderNameForIndex = await bookmarkFolderNameForIndex(
                        oldForIndexing.folder,
                    );
                }
                if (await updateIndexByEntryDiff(storeName, oldForIndexing, dataForIndexing)) {
                    return;
                }
            }

            if (storeName === 'bookmarks') {
                const isNewItemArchived =
                    dataForIndexing && dataForIndexing.folder === ARCHIVE_FOLDER_ID;
                const isOldItemArchived = oldItemData && oldItemData.folder === ARCHIVE_FOLDER_ID;

                if (operation === 'add') {
                    if (!isNewItemArchived) {
                        await updateSearchIndexForItem(dataForIndexing, storeName);
                    }
                } else if (operation === 'update') {
                    if (!isNewItemArchived) {
                        await removeFromSearchIndex(refItemId, storeName);
                    }

                    if (isNewItemArchived && !isOldItemArchived) {
                        await removeFromSearchIndex(refItemId, storeName);
                    } else if (!isNewItemArchived && isOldItemArchived) {
                        await updateSearchIndexForItem(dataForIndexing, storeName);
                    } else if (!isNewItemArchived && !isOldItemArchived) {
                        await updateSearchIndexForItem(dataForIndexing, storeName);
                    } else {
                        await removeFromSearchIndex(refItemId, storeName);
                    }
                }
            } else {
                if (operation === 'update') {
                    await removeFromSearchIndex(refItemId, storeName);
                }
                await updateSearchIndexForItem(dataForIndexing, storeName);
            }
            console.log(
                `${LOG_PREFIX_USI} Index processing finished for ${storeName}:${refItemId}`,
            );
        } else {
            console.warn(
                `${LOG_PREFIX_USI} Unknown operation type: ${operation}. Index not updated for ${storeName}:${itemId}.`,
            );
        }
    } catch (error) {
        console.error(
            `${LOG_PREFIX_USI} Error during index operation '${operation}' for ${storeName}:${refItemId}:`,
            error,
        );
        if (showNotification) {
            showNotification(`Ошибка обновления поискового индекса для ${storeName}.`, 'error');
        }
    }
}

/**
 * Обновляет поисковый индекс для конкретного элемента
 */
export async function updateSearchIndexForItem(itemData, storeName, docId = null) {
    const LOG_PREFIX_USI_ITEM = `[updateSearchIndexForItem V6 - Google Docs Logic]`;

    if (!itemData || typeof itemData !== 'object') {
        console.warn(
            `${LOG_PREFIX_USI_ITEM} Получены невалидные itemData для ${storeName}. Пропуск индексации.`,
            itemData,
        );
        return;
    }

    if (storeName === 'shablony') {
        const textsByField = getTextForItem(storeName, itemData);
        if (Object.keys(textsByField).length === 0) return;

        const blockOrRowIndex =
            itemData.originalIndex ??
            itemData._internal_row_index ??
            itemData._internal_block_index;

        if (blockOrRowIndex === undefined) {
            console.error(
                `${LOG_PREFIX_USI_ITEM} Отсутствует индекс блока/строки для ${storeName}`,
                itemData,
            );
            return;
        }

        if (!docId) {
            console.error(
                `${LOG_PREFIX_USI_ITEM} Отсутствует docId для ${storeName}. Индексация невозможна.`,
            );
            return;
        }

        const pendingEntries = [];
        for (const [fieldKey, textContent] of Object.entries(textsByField)) {
            if (!textContent || typeof textContent !== 'string' || textContent.trim() === '')
                continue;

            const tokens = tokenizeNormalized(textContent);
            const weights = FIELD_WEIGHTS[storeName] || FIELD_WEIGHTS.default;
            const fieldWeight = weights[fieldKey] || 1.0;

            const refDetails = {
                field: fieldKey,
                ...(storeName === 'shablony' && {
                    blockIndex: blockOrRowIndex,
                    title: itemData.title,
                    description: truncateText(itemData.content, 150),
                }),
            };

            for (const token of tokens) {
                pendingEntries.push({
                    word: token,
                    type: storeName,
                    id: docId,
                    field: fieldKey,
                    weight: fieldWeight,
                    details: refDetails,
                });
            }
        }
        await addManyToSearchIndex(pendingEntries);
        return;
    }

    const pendingEntries = buildIndexEntriesForItem(storeName, itemData);
    if (!pendingEntries) {
        console.warn(
            `${LOG_PREFIX_USI_ITEM} Не удалось определить indexableId для ${storeName}, itemData:`,
            itemData,
        );
        return;
    }
    try {
        await addManyToSearchIndex(pendingEntries);
    } catch (error) {
        console.error(
            `${LOG_PREFIX_USI_ITEM} Ошибка при массовом добавлении токенов для ${storeName} ID: ${itemData.id}:`,
            error,
        );
    }
}

/**
 * Записи индекса для элемента (без записи в БД): то же, что пишет updateSearchIndexForItem.
 * @returns {Array<object>|null} null — у элемента нет идентификатора
 */
export function buildIndexEntriesForItem(storeName, itemData) {
    const textsByField = getTextForItem(storeName, itemData);

    if (Object.keys(textsByField).length === 0) {
        return [];
    }

    let indexableId;
    if (storeName === 'clientData' && itemData.id === 'current') {
        indexableId = 'current';
    } else if (storeName === 'algorithms' && itemData.id === 'main') {
        indexableId = 'main';
    } else if (itemData.id !== undefined && itemData.id !== null) {
        indexableId = String(itemData.id);
    } else {
        return null;
    }

    const pendingEntries = [];

    for (const [fieldKeyFromGetText, textContent] of Object.entries(textsByField)) {
        if (!textContent || typeof textContent !== 'string' || textContent.trim() === '') {
            continue;
        }

        const tokens = tokenizeNormalized(textContent);
        const storeFieldWeightsConfig = FIELD_WEIGHTS[storeName] || FIELD_WEIGHTS.default;

        let baseFieldForWeightLookup = fieldKeyFromGetText;
        let originalFieldKeyForWeight = null;

        if (fieldKeyFromGetText.startsWith('tableCell_')) {
            baseFieldForWeightLookup = 'tableCell';
            const fieldNamePart = fieldKeyFromGetText.split('_f')[1];
            if (fieldNamePart) originalFieldKeyForWeight = fieldNamePart;
        } else if (fieldKeyFromGetText.startsWith('tableTitle_')) {
            baseFieldForWeightLookup = 'tableTitle';
        } else if (fieldKeyFromGetText.startsWith('staticListItem_')) {
            baseFieldForWeightLookup = 'staticListItem';
        } else if (storeName === 'algorithms' && fieldKeyFromGetText.startsWith('step_')) {
            const stepPart = fieldKeyFromGetText.substring(
                fieldKeyFromGetText.lastIndexOf('_') + 1,
            );
            if (storeFieldWeightsConfig && storeFieldWeightsConfig[stepPart] !== undefined) {
                baseFieldForWeightLookup = stepPart;
            }
        } else if (fieldKeyFromGetText === 'mainSedoGlobalContent' && storeName === 'preferences') {
            baseFieldForWeightLookup = 'mainSedoGlobalContent';
        }

        let fieldWeight = 1.0;
        if (
            originalFieldKeyForWeight &&
            storeFieldWeightsConfig &&
            storeFieldWeightsConfig[originalFieldKeyForWeight] !== undefined
        ) {
            fieldWeight = storeFieldWeightsConfig[originalFieldKeyForWeight];
        } else if (
            storeFieldWeightsConfig &&
            storeFieldWeightsConfig[baseFieldForWeightLookup] !== undefined
        ) {
            fieldWeight = storeFieldWeightsConfig[baseFieldForWeightLookup];
        } else if (
            FIELD_WEIGHTS.default &&
            FIELD_WEIGHTS.default[baseFieldForWeightLookup] !== undefined
        ) {
            fieldWeight = FIELD_WEIGHTS.default[baseFieldForWeightLookup];
        } else {
            if (
                storeFieldWeightsConfig &&
                storeFieldWeightsConfig[fieldKeyFromGetText] !== undefined
            ) {
                fieldWeight = storeFieldWeightsConfig[fieldKeyFromGetText];
            } else if (
                FIELD_WEIGHTS.default &&
                FIELD_WEIGHTS.default[fieldKeyFromGetText] !== undefined
            ) {
                fieldWeight = FIELD_WEIGHTS.default[fieldKeyFromGetText];
            }
        }

        let refDetails = { field: fieldKeyFromGetText };

        if (storeName === 'preferences' && itemData.id === SEDO_CONFIG_KEY) {
            const parts = fieldKeyFromGetText.split('_');
            if (parts[0] === 'tableTitle' && parts[1]?.startsWith('t')) {
                refDetails.tableIndex = parseInt(parts[1].substring(1), 10);
                refDetails.field = 'tableTitle';
            } else if (
                parts[0] === 'tableCell' &&
                parts[1]?.startsWith('t') &&
                parts[2]?.startsWith('r')
            ) {
                refDetails.tableIndex = parseInt(parts[1].substring(1), 10);
                refDetails.rowIndex = parseInt(parts[2].substring(1), 10);
                refDetails.field = parts[3]?.startsWith('f')
                    ? parts[3].substring(1)
                    : parts[3] || fieldKeyFromGetText;
            } else if (
                parts[0] === 'staticListItem' &&
                parts[1]?.startsWith('t') &&
                parts[2]?.startsWith('r')
            ) {
                refDetails.tableIndex = parseInt(parts[1].substring(1), 10);
                refDetails.rowIndex = parseInt(parts[2].substring(1), 10);
                refDetails.field = 'staticListItem';
            } else if (fieldKeyFromGetText === 'mainSedoGlobalContent') {
                refDetails.field = 'mainSedoGlobalContent';
            } else {
                refDetails.field = fieldKeyFromGetText;
            }
        } else if (storeName === 'algorithms' && fieldKeyFromGetText.startsWith('step_')) {
            const parts = fieldKeyFromGetText.split('_');
            if (parts.length === 3 && !isNaN(parseInt(parts[1]))) {
                refDetails.stepIndex = parseInt(parts[1]);
                refDetails.field = parts[2];
            } else if (fieldKeyFromGetText === 'steps') {
                refDetails.field = 'steps';
            } else {
                const stepIndexMatch = fieldKeyFromGetText.match(/step_(\d+)/);
                if (stepIndexMatch && stepIndexMatch[1]) {
                    refDetails.stepIndex = parseInt(stepIndexMatch[1], 10);
                }
                refDetails.field = fieldKeyFromGetText;
            }
        } else {
            refDetails.field = fieldKeyFromGetText;
        }

        if (typeof refDetails.tableIndex === 'number') {
            try {
                refDetails.tableTitle =
                    Array.isArray(itemData.tables) && itemData.tables[refDetails.tableIndex]
                        ? itemData.tables[refDetails.tableIndex].title || null
                        : null;
            } catch {
                refDetails.tableTitle = null;
            }
        }

        for (const token of tokens) {
            pendingEntries.push({
                word: token,
                type: storeName,
                id: indexableId,
                field: refDetails.field,
                weight: fieldWeight,
                details: refDetails,
            });
        }
    }

    return pendingEntries;
}

// ============================================================================
// ПОСТРОЕНИЕ ИНДЕКСА
// ============================================================================

/**
 * Очищает и перестраивает поисковый индекс
 */
export async function cleanAndRebuildSearchIndex() {
    invalidateSearchTextCaches(); // данные меняются — семантический корпус глобального поиска собрать заново
    console.log('[cleanAndRebuildSearchIndex] Начало очистки и перестроения индекса...');
    try {
        await clearIndexedDBStore('searchIndex');
        console.log('[cleanAndRebuildSearchIndex] Индекс очищен.');
        await saveToIndexedDB('preferences', {
            id: 'searchIndexStatus',
            built: false,
            version: DB_VERSION,
            timestamp: Date.now(),
        });

        await checkAndBuildIndex(true);
        console.log('[cleanAndRebuildSearchIndex] Индекс успешно перестроен.');
    } catch (error) {
        console.error('[cleanAndRebuildSearchIndex] Ошибка при перестроении индекса:', error);
        if (showNotification) {
            showNotification('Ошибка при перестроении поискового индекса.', 'error');
        }
    }
}

/**
 * Проверяет и при необходимости строит поисковый индекс (обёртка для app-init и др.).
 */
export async function ensureSearchIndexIsBuilt() {
    console.log('Вызов ensureSearchIndexIsBuilt для проверки и построения поискового индекса.');
    if (!State.db) {
        console.warn(
            'ensureSearchIndexIsBuilt: База данных не инициализирована. Проверка индекса невозможна.',
        );
        return;
    }
    try {
        await checkAndBuildIndex();
        console.log(
            'ensureSearchIndexIsBuilt: Проверка и построение индекса завершены (или не требовались).',
        );
    } catch (error) {
        console.error(
            'ensureSearchIndexIsBuilt: Ошибка во время проверки/построения поискового индекса:',
            error,
        );
    }
}

/**
 * Проверяет и при необходимости строит поисковый индекс
 */
/**
 * Версия состава полей индекса. Увеличивается, когда getTextForItem начинает индексировать
 * новое (подписи к картинкам, телефоны цифрами, группы шагов) — индекс перестраивается один раз.
 */
// 4: записи базы клиентов (clientAnalyticsRecords) больше не индексируются — пересборка вычищает старые.
const SEARCH_INDEX_SCHEMA = 4;

export async function checkAndBuildIndex(
    forceRebuild = false,
    externalProgressCallback = null,
    context = 'normal',
) {
    if (!State.db) {
        console.warn('checkAndBuildIndex: DB not initialized.');
        if (externalProgressCallback) externalProgressCallback(0, 0, true);
        return;
    }
    console.log(`checkAndBuildIndex: Проверка состояния поискового индекса. Контекст: ${context}`);

    const REINDEX_MESSAGE =
        'Выполняется обновление приложения, для загрузки и индексации может требоваться время, это нормально';

    try {
        const indexStatus = await getFromIndexedDB('preferences', 'searchIndexStatus');
        const needsRebuild =
            !indexStatus ||
            !indexStatus.built ||
            indexStatus.version !== DB_VERSION ||
            (indexStatus.schema ?? 1) !== SEARCH_INDEX_SCHEMA ||
            indexStatus.error ||
            forceRebuild;

        if (needsRebuild) {
            const dbJustUpgraded = readSession('dbJustUpgraded') === 'true';

            if (context === 'import') {
                console.log(
                    "[checkAndBuildIndex] Контекст 'import'. Отображается специальное сообщение.",
                );
                if (loadingOverlayManager && loadingOverlayManager.updateProgress) {
                    loadingOverlayManager.updateProgress(
                        loadingOverlayManager.currentProgressValue || 45,
                        REINDEX_MESSAGE,
                    );
                }
            } else if (dbJustUpgraded) {
                console.log(
                    '[checkAndBuildIndex] Обнаружен флаг обновления БД. Отображается специальное сообщение.',
                );
                if (loadingOverlayManager && loadingOverlayManager.updateProgress) {
                    loadingOverlayManager.updateProgress(
                        loadingOverlayManager.currentProgressValue || 45,
                        REINDEX_MESSAGE,
                    );
                }
                writeSession('dbJustUpgraded', null);
            }

            const searchProgressEl = !externalProgressCallback
                ? document.getElementById('search-index-progress')
                : null;
            const searchProgressTextEl = !externalProgressCallback
                ? document.getElementById('search-index-progress-text')
                : null;

            if (searchProgressEl && searchProgressTextEl) {
                searchProgressEl.style.display = 'inline-block';
                searchProgressTextEl.style.display = 'inline';
                searchProgressEl.value = 0;
                searchProgressTextEl.textContent = 'Построение индекса: 0%';
            }

            const defaultUiProgress = (processed, total, error) => {
                if (!searchProgressEl || !searchProgressTextEl) return;
                if (error) {
                    searchProgressTextEl.textContent = 'Ошибка индексации!';
                    searchProgressEl.value = 100;
                    return;
                }
                if (total > 0) {
                    const percentage = Math.round((processed / total) * 100);
                    searchProgressTextEl.textContent = `Построение индекса: ${percentage}% (${processed}/${total})`;
                    searchProgressEl.value = percentage;
                    searchProgressEl.max = 100;
                } else if (processed === 0 && total === 0) {
                    searchProgressTextEl.textContent = 'Нет данных для индексации.';
                    searchProgressEl.value = 100;
                }
            };

            const actualProgressCallback = (processed, total, error) => {
                if (
                    window.BackgroundStatusHUD &&
                    typeof window.BackgroundStatusHUD.reportIndexProgress === 'function'
                ) {
                    window.BackgroundStatusHUD.reportIndexProgress(processed, total, error);
                }
                if (externalProgressCallback) externalProgressCallback(processed, total, error);
                else defaultUiProgress(processed, total, error);
            };

            let _buildError = null;
            try {
                if (
                    window.BackgroundStatusHUD &&
                    typeof window.BackgroundStatusHUD.startTask === 'function'
                ) {
                    window.BackgroundStatusHUD.startTask(
                        'search-index-build',
                        'Индексация контента',
                        {
                            weight: 0.6,
                            total: 100,
                        },
                    );
                }
                await buildInitialSearchIndex(actualProgressCallback);
            } catch (e) {
                _buildError = e;
                throw e;
            } finally {
                if (
                    window.BackgroundStatusHUD &&
                    typeof window.BackgroundStatusHUD.finishTask === 'function'
                ) {
                    window.BackgroundStatusHUD.finishTask('search-index-build', !_buildError);
                }
            }
            if (searchProgressEl && searchProgressTextEl) {
                setTimeout(() => {
                    if (searchProgressEl) searchProgressEl.style.display = 'none';
                    if (searchProgressTextEl) searchProgressTextEl.style.display = 'none';
                }, 3000);
            }
        } else {
            console.log('Поисковый индекс актуален и не требует перестроения.');
            if (externalProgressCallback) externalProgressCallback(1, 1, false);
        }
    } catch (error) {
        console.error('Ошибка при проверке или построении поискового индекса:', error);
        if (showNotification) {
            showNotification('Критическая ошибка при работе с поисковым индексом.', 'error', 10000);
        }
        if (externalProgressCallback) externalProgressCallback(0, 0, true);
    }
}

/**
 * Строит начальный поисковый индекс
 */
export async function buildInitialSearchIndex(progressCallback) {
    const LOG_PREFIX_BUILD = '[SearchIndexBuild V13 - Batch Optimized]';
    if (!State.db) {
        console.error(`${LOG_PREFIX_BUILD} Cannot build search index: DB not initialized.`);
        if (showNotification)
            showNotification(
                'Ошибка построения поискового индекса: База данных недоступна.',
                'error',
            );
        try {
            await saveToIndexedDB('preferences', {
                id: 'searchIndexStatus',
                built: false,
                error: 'DB not initialized',
                version: DB_VERSION,
                timestamp: Date.now(),
            });
        } catch (e) {
            console.error(`${LOG_PREFIX_BUILD} Error saving failed searchIndexStatus:`, e);
        }
        if (progressCallback) progressCallback(0, 0, true);
        return;
    }
    if (isSearchBuildDebug())
        console.log(`${LOG_PREFIX_BUILD} Starting to build initial search index with BATCHING...`);

    let overallSuccess = true;
    let processedItems = 0;
    let totalItemsToEstimate = 0;
    const indexData = new Map();

    try {
        if (isSearchBuildDebug())
            console.log(`${LOG_PREFIX_BUILD} Clearing existing search index...`);
        await clearIndexedDBStore('searchIndex');
        if (isSearchBuildDebug()) console.log(`${LOG_PREFIX_BUILD} Existing search index cleared.`);

        const sourcesToProcess = [
            { name: 'algorithms', type: 'algorithms' },
            { name: 'reglaments', type: 'reglaments' },
            { name: 'links', type: 'links' },
            { name: 'extLinks', type: 'extLinks' },
            { name: 'extLinkCategories', type: 'extLinkCategories' },
            { name: 'bookmarks', type: 'bookmarks' },
            { name: 'bookmarkFolders', type: 'bookmarkFolders' },
            { name: 'clientData', type: 'clientData' },
            { name: 'blacklistedClients', type: 'blacklistedClients' },
            { name: 'reminders', type: 'reminders' },
            { name: 'pdfFiles', type: 'pdfFiles' },
            {
                name: 'preferences',
                type: 'preferences',
                keyForSpecificItem: SEDO_CONFIG_KEY,
            },
        ];

        for (const source of sourcesToProcess) {
            try {
                if (source.name === 'algorithms') {
                    const algoContainer = await getFromIndexedDB('algorithms', 'all');
                    if (algoContainer && algoContainer.data) {
                        if (algoContainer.data.main) totalItemsToEstimate++;
                        Object.keys(algoContainer.data).forEach((key) => {
                            if (key !== 'main' && Array.isArray(algoContainer.data[key])) {
                                totalItemsToEstimate += algoContainer.data[key].length;
                            }
                        });
                    }
                } else if (
                    source.keyForSpecificItem &&
                    source.name === 'preferences' &&
                    source.keyForSpecificItem
                ) {
                    const specificItem = await getFromIndexedDB(
                        source.name,
                        source.keyForSpecificItem,
                    );
                    if (specificItem) totalItemsToEstimate++;
                } else {
                    const count = await performDBOperation(source.name, 'readonly', (store) =>
                        store.count(),
                    );
                    totalItemsToEstimate += count;
                }
            } catch (e) {
                console.warn(
                    `${LOG_PREFIX_BUILD} Could not count items in ${source.name}: ${e.message}`,
                );
            }
        }
        totalItemsToEstimate += 2;
        if (isSearchBuildDebug())
            console.log(
                `${LOG_PREFIX_BUILD} Estimated total items for indexing: ${totalItemsToEstimate}`,
            );
        if (progressCallback) progressCallback(processedItems, totalItemsToEstimate, false);

        let bookmarkFoldersMap = new Map();
        try {
            const folders = await getAllFromIndexedDB('bookmarkFolders');
            folders.forEach((folder) => bookmarkFoldersMap.set(String(folder.id), folder.name));
        } catch (e) {
            console.warn(
                `${LOG_PREFIX_BUILD} Could not pre-fetch bookmark folder names: ${e.message}`,
            );
        }

        let itemDupKeys = new Set();
        const processItemInMemory = (itemData, storeName) => {
            itemDupKeys = new Set();
            const textsByField = getTextForItem(storeName, itemData);
            let indexableId = itemData.id;
            if (storeName === 'clientData') indexableId = 'current';
            if (storeName === 'algorithms' && itemData.id === 'main') indexableId = 'main';
            if (storeName === 'shablony') {
                indexableId = itemData._shablonyDocId ?? itemData.id;
            }

            if (Object.keys(textsByField).length === 0) return;

            for (const [fieldKey, textContent] of Object.entries(textsByField)) {
                if (!textContent || typeof textContent !== 'string' || textContent.trim() === '')
                    continue;

                const tokens = tokenizeNormalized(textContent);
                const storeWeights = FIELD_WEIGHTS[storeName] || FIELD_WEIGHTS.default;
                const fieldWeight = storeWeights[fieldKey] || 1.0;

                const refDetails = {
                    store: storeName,
                    type: storeName,
                    id: String(indexableId),
                    field: fieldKey,
                    weight: fieldWeight,
                };

                if (storeName === 'shablony') {
                    const blockIdx = itemData._internal_block_index ?? itemData.originalIndex;
                    if (blockIdx !== undefined && blockIdx !== null) {
                        refDetails.blockIndex = Number(blockIdx);
                    }
                }

                if (storeName === 'preferences' && itemData.id === SEDO_CONFIG_KEY) {
                    const parts = fieldKey.split('_');
                    if (parts.length >= 3) {
                        if (parts[0] === 'tableCell') {
                            refDetails.tableIndex = parseInt(parts[1].substring(1));
                            refDetails.rowIndex = parseInt(parts[2].substring(1));
                            refDetails.field = parts[3]?.substring(1) || fieldKey;
                        } else if (parts[0] === 'staticListItem') {
                            refDetails.tableIndex = parseInt(parts[1].substring(1));
                            refDetails.rowIndex = parseInt(parts[2].substring(1));
                            refDetails.field = 'staticListItem';
                        }
                    }
                }

                for (const token of tokens) {
                    if (token.length < MIN_TOKEN_LEN_FOR_INDEX && !isExceptionShortToken(token))
                        continue;
                    // Дубликаты возможны только внутри одного элемента (id уникален) —
                    // проверяем по локальному Set вместо O(refs) сканирования на каждый токен.
                    const dupKey = `${token}\u0001${refDetails.field}\u0001${refDetails.blockIndex}\u0001${refDetails.tableIndex}\u0001${refDetails.rowIndex}`;
                    if (itemDupKeys.has(dupKey)) continue;
                    let refs = indexData.get(token);
                    if (!refs) {
                        refs = [];
                        indexData.set(token, refs);
                    }
                    if (refs.length < MAX_REFS_PER_WORD) {
                        itemDupKeys.add(dupKey);
                        refs.push(refDetails);
                    }
                }
            }
        };

        for (const source of sourcesToProcess) {
            if (isSearchBuildDebug())
                console.log(`${LOG_PREFIX_BUILD} Processing source: ${source.name}`);
            if (source.name === 'algorithms') {
                const algoContainer = await getFromIndexedDB('algorithms', 'all');
                if (algoContainer && algoContainer.data) {
                    if (algoContainer.data.main) {
                        processItemInMemory(algoContainer.data.main, 'algorithms');
                        processedItems++;
                        if (progressCallback)
                            progressCallback(processedItems, totalItemsToEstimate, false);
                    }
                    for (const sectionKey in algoContainer.data) {
                        if (
                            sectionKey !== 'main' &&
                            Array.isArray(algoContainer.data[sectionKey])
                        ) {
                            for (const item of algoContainer.data[sectionKey]) {
                                if (item && typeof item.id !== 'undefined') {
                                    processItemInMemory(item, 'algorithms');
                                    processedItems++;
                                    if (progressCallback)
                                        progressCallback(
                                            processedItems,
                                            totalItemsToEstimate,
                                            false,
                                        );
                                }
                            }
                        }
                    }
                }
            } else if (
                source.keyForSpecificItem &&
                source.name === 'preferences' &&
                source.keyForSpecificItem
            ) {
                const specificItem = await getFromIndexedDB(source.name, source.keyForSpecificItem);
                if (specificItem) {
                    processItemInMemory(specificItem, 'preferences');
                    processedItems++;
                    if (progressCallback)
                        progressCallback(processedItems, totalItemsToEstimate, false);
                }
            } else {
                // Порционное чтение курсором (по 2000) с уступкой главному потоку:
                // не держим всё хранилище в памяти и не блокируем UI длинной задачей.
                const processBatch = async (items) => {
                    let sliceStart = performance.now();
                    for (const item of items) {
                        if (
                            item &&
                            typeof item === 'object' &&
                            (item.id !== undefined || source.name === 'clientData')
                        ) {
                            if (source.name === 'bookmarks') {
                                if (item.folder === ARCHIVE_FOLDER_ID) {
                                    processedItems++;
                                    continue;
                                }
                                if (item.folder && bookmarkFoldersMap.has(String(item.folder))) {
                                    item._folderNameForIndex = bookmarkFoldersMap.get(
                                        String(item.folder),
                                    );
                                }
                            }
                            processItemInMemory(item, source.type);
                            processedItems++;
                        }
                        if (performance.now() - sliceStart > 12) {
                            if (progressCallback)
                                progressCallback(processedItems, totalItemsToEstimate, false);
                            await yieldToMain();
                            sliceStart = performance.now();
                        }
                    }
                    if (progressCallback)
                        progressCallback(processedItems, totalItemsToEstimate, false);
                };
                await forEachBatchInStore(source.name, processBatch, {
                    batchSize: 1500,
                });
            }
        }

        try {
            const results = await fetchGoogleDocs([SHABLONY_DOC_ID], false);
            const data = results?.[0]?.data || results?.[0]?.content?.data || [];
            const normalized = normalizeShablonyData(data);
            const flat = Array.isArray(normalized) ? normalized.map((line) => String(line)) : [];
            const blocks = parseShablonyContent(flat);
            blocks.forEach((block) =>
                processItemInMemory(
                    {
                        ...block,
                        _internal_block_index: block.originalIndex,
                        _shablonyDocId: SHABLONY_DOC_ID,
                    },
                    'shablony',
                ),
            );
            processedItems++;
            if (progressCallback) progressCallback(processedItems, totalItemsToEstimate, false);
        } catch (error) {
            // Внешний документ (Google Apps Script) недоступен офлайн — это не повод помечать
            // весь локальный индекс как неудачный и перестраивать его при каждом запуске.
            console.warn(`${LOG_PREFIX_BUILD} Google Doc «Шаблоны» недоступен, пропуск:`, error);
            processedItems++;
            if (progressCallback) progressCallback(processedItems, totalItemsToEstimate, false);
        }

        if (isSearchBuildDebug())
            console.log(
                `${LOG_PREFIX_BUILD} In-memory index created with ${indexData.size} unique tokens. Starting batch write to IndexedDB.`,
            );
        // Запись порциями (каждая — своя транзакция) с уступкой главному потоку;
        // статус «built» ставится только после успешной записи всех порций.
        {
            const WRITE_CHUNK = 4000;
            let chunk = [];
            for (const [word, refs] of indexData.entries()) {
                chunk.push({ word, refs });
                if (chunk.length >= WRITE_CHUNK) {
                    await bulkPutToIndexedDB('searchIndex', chunk);
                    chunk = [];
                    await yieldToMain();
                }
            }
            if (chunk.length) await bulkPutToIndexedDB('searchIndex', chunk);
            indexData.clear();
        }

        if (!overallSuccess) {
            await saveToIndexedDB('preferences', {
                id: 'searchIndexStatus',
                built: false,
                error: 'One or more items failed to index',
                version: DB_VERSION,
                timestamp: Date.now(),
            });
            console.error(
                `${LOG_PREFIX_BUILD} One or more items failed during in-memory processing.`,
            );
        } else {
            await saveToIndexedDB('preferences', {
                id: 'searchIndexStatus',
                built: true,
                version: DB_VERSION,
                schema: SEARCH_INDEX_SCHEMA,
                timestamp: Date.now(),
                error: null,
            });
            if (isSearchBuildDebug())
                console.log(`${LOG_PREFIX_BUILD} Initial search index built successfully.`);
        }

        if (progressCallback)
            progressCallback(totalItemsToEstimate, totalItemsToEstimate, !overallSuccess);
    } catch (error) {
        console.error(`${LOG_PREFIX_BUILD} Critical error building initial search index:`, error);
        if (showNotification) {
            showNotification(
                `Критическая ошибка при построении поискового индекса: ${
                    error.message || String(error)
                }`,
                'error',
                10000,
            );
        }
        try {
            await saveToIndexedDB('preferences', {
                id: 'searchIndexStatus',
                built: false,
                error: String(error.message || error),
                version: DB_VERSION,
                timestamp: Date.now(),
            });
        } catch (e) {
            console.error(
                `${LOG_PREFIX_BUILD} Error saving failed searchIndexStatus after build error:`,
                e,
            );
        }
        if (progressCallback) progressCallback(processedItems, totalItemsToEstimate, true);
    }
}

// ============================================================================
// ВЫПОЛНЕНИЕ ПОИСКА
// ============================================================================

/**
 * Подсказки «Информация по обращению» по цифровому префиксу: сначала DOM, затем IndexedDB (current / default).
 * @param {string} query
 * @returns {Promise<Array<object>>}
 */
async function resolveAppealNotesDigitSuggestions(query) {
    let list = buildAppealNotesDigitQuerySuggestions(query);
    if (list.length > 0) return list;
    const digits = query.replace(/\D/g, '');
    if (digits.length < 2 || !State.db) return list;
    try {
        let row = await getFromIndexedDB('clientData', 'current');
        if (!row || typeof row.notes !== 'string' || !row.notes.trim()) {
            row = await getFromIndexedDB('clientData', 'default');
        }
        const n = row && typeof row.notes === 'string' ? row.notes : '';
        if (n.trim()) list = buildAppealNotesDigitQuerySuggestions(query, n);
    } catch (e) {
        console.warn('[search] resolveAppealNotesDigitSuggestions:', e);
    }
    return list;
}

/**
 * Поиск только по тегам (#тег в запросе без остального текста).
 * @param {string[]} tagFilters
 * @param {string} originalQuery
 * @returns {Promise<Array<object>>}
 */
async function searchByTagsOnly(tagFilters, originalQuery) {
    if (!tagFilters || tagFilters.length === 0 || !State.db) return [];
    const out = [];
    try {
        const bookmarks = (await getAllFromIndexedDB('bookmarks')) || [];
        for (const bm of bookmarks) {
            if (!bm || bm.folder === ARCHIVE_FOLDER_ID) continue;
            if (!itemMatchesAllTags(bm, tagFilters)) continue;
            const ref = { store: 'bookmarks', id: String(bm.id), field: 'tags' };
            const r = convertItemToSearchResult(ref, bm, 4000);
            if (r) {
                r.highlightTerm = originalQuery;
                r.query = originalQuery;
                out.push(r);
            }
        }
        const reglaments = (await getAllFromIndexedDB('reglaments')) || [];
        for (const reg of reglaments) {
            if (!reg || !itemMatchesAllTags(reg, tagFilters)) continue;
            const ref = { store: 'reglaments', id: String(reg.id), field: 'tags' };
            const r = convertItemToSearchResult(ref, reg, 4000);
            if (r) {
                r.highlightTerm = originalQuery;
                r.query = originalQuery;
                out.push(r);
            }
        }
        const algoContainer = await getFromIndexedDB('algorithms', 'all');
        if (algoContainer?.data) {
            const main = algoContainer.data.main;
            if (main && itemMatchesAllTags(main, tagFilters)) {
                const ref = { store: 'algorithms', id: 'main', field: 'tags' };
                const r = convertItemToSearchResult(ref, main, 4000);
                if (r) {
                    r.highlightTerm = originalQuery;
                    r.query = originalQuery;
                    out.push(r);
                }
            }
            for (const sectionKey of Object.keys(algoContainer.data)) {
                if (sectionKey === 'main') continue;
                const arr = algoContainer.data[sectionKey];
                if (!Array.isArray(arr)) continue;
                for (const algo of arr) {
                    if (!algo || !itemMatchesAllTags(algo, tagFilters)) continue;
                    const ref = {
                        store: 'algorithms',
                        id: String(algo.id),
                        field: 'tags',
                    };
                    const r = convertItemToSearchResult(ref, algo, 4000);
                    if (r) {
                        r.highlightTerm = originalQuery;
                        r.query = originalQuery;
                        out.push(r);
                    }
                }
            }
        }
    } catch (e) {
        console.error('[searchByTagsOnly]', e);
    }
    return out;
}

/**
 * Выполняет поиск
 */
let performSearchSeq = 0;
export async function performSearch(query) {
    const mySeq = ++performSearchSeq;
    const isStale = () => mySeq !== performSearchSeq;
    const searchResultsContainer = document.getElementById('searchResults');
    const MIN_SEARCH_LENGTH = 1;
    const loadingIndicatorHTML =
        `<div class="p-3 text-center text-gray-500 dark:text-gray-400">${Spinner.html({ class: 'mr-2' })}Идет поиск...</div>`;

    const noResultsHTML = (q) =>
        `<div class="p-3 text-center text-gray-500 dark:text-gray-400">По запросу «${escapeHtml(
            q,
        )}» ничего не найдено.</div>`;
    const errorHTML = '<div class="p-3 text-center text-red-500">Ошибка во время поиска.</div>';
    const dbErrorHTML =
        '<div class="p-3 text-center text-red-500">Ошибка: База данных не доступна.</div>';

    const startTime = performance.now();

    if (!searchResultsContainer) {
        console.error('[performSearch] searchResultsContainer not found');
        return;
    }

    if (!query) {
        searchResultsContainer.innerHTML = '';
        searchResultsContainer.classList.add('hidden');
        return;
    }

    if (query.length < MIN_SEARCH_LENGTH) {
        const minLengthHTML = `<div class="p-3 text-center text-gray-500 dark:text-gray-400">Введите минимум ${MIN_SEARCH_LENGTH} символ...</div>`;
        searchResultsContainer.innerHTML = minLengthHTML;
        searchResultsContainer.classList.remove('hidden');
        return;
    }

    /** Поиск без индекса: подсказки по ИНН в заметках + совпадения разделов (БД не нужна). */
    function renderSearchWithoutIndexDb() {
        const MAX_SEARCH_RESULTS_DISPLAY = 50;
        const sections = findSectionMatches(query);
        const appeal = buildAppealNotesDigitQuerySuggestions(query);
        const combined = sortSearchResults([...sections, ...appeal]);
        const limited = diversifyResults(combined, MAX_SEARCH_RESULTS_DISPLAY);
        if (limited.length > 0) {
            renderSearchResults(limited, query);
        } else {
            searchResultsContainer.innerHTML = noResultsHTML(query);
            searchResultsContainer.classList.remove('hidden');
        }
    }

    if (!State.db) {
        console.warn(
            '[performSearch] DB not ready — показ локальных подсказок (ИНН в обращении, разделы).',
        );
        renderSearchWithoutIndexDb();
        return;
    }

    searchResultsContainer.innerHTML = loadingIndicatorHTML;
    searchResultsContainer.classList.remove('hidden');

    try {
        const MAX_SEARCH_RESULTS_DISPLAY = 50;
        const core = await searchAll(query, { max: MAX_SEARCH_RESULTS_DISPLAY });
        if (isStale()) return;
        const searchContext = core.context;
        let limitedResults = core.results;
        // Подсветка — по той формулировке, которая реально нашла (раскладка, транслит, склейка).
        if (core.effectiveQuery && core.effectiveQuery !== query) query = core.effectiveQuery;
        try {
            if (isDebugEnabled()) {
                window.__copilotLastSearch = limitedResults.map((r) => ({
                    title: r.title,
                    type: r.type,
                    score: r.score,
                    rawScore: r.rawScore,
                    exact: !!r.isExactTitleMatch,
                    phrase: !!r.isPhraseInContentMatch,
                    semantic: !!r.semantic,
                }));
            }
        } catch {
            /* отладка недоступна */
        }
        if (core.suggestion) limitedResults.suggestion = core.suggestion;
        const endTime = performance.now();
        const executionTime = endTime - startTime;

        trackSearchMetrics(query, limitedResults.length, executionTime, searchContext);

        console.log(
            `[performSearch] Поиск завершен за ${executionTime.toFixed(2)}ms, найдено ${
                limitedResults.length
            } результатов`,
        );

        if (limitedResults.length === 0 && !limitedResults.suggestion) {
            searchResultsContainer.innerHTML = noResultsHTML(query) + scopeHintHTML(core.scope);
        } else {
            // Пустой результат с подсказкой «Возможно, вы искали…» тоже рисует renderSearchResults.
            renderSearchResults(limitedResults, query);
        }
    } catch (error) {
        console.error('[performSearch] Ошибка поиска:', error);
        if (isStale()) return;
        const msg = error && /** @type {any} */ (error).message ? String(error.message) : '';
        const looksLikeDb =
            /indexeddb|idb|database|баз[аы]\s+данн/i.test(msg) ||
            /** @type {any} */ (error)?.name === 'InvalidStateError';
        searchResultsContainer.innerHTML = looksLikeDb ? dbErrorHTML : errorHTML;

        if (showNotification) {
            showNotification(`Ошибка поиска: ${error.message}`, 'error');
        }
    }
}

/** Подсказка под «ничего не найдено», если результат сузили параметры поиска. */
function scopeHintHTML(scope) {
    if (!scope) return '';
    const reasons = [];
    if (scope.sources && scope.sources.size < SEARCH_SOURCE_KEYS.length)
        reasons.push('выбраны не все разделы');
    if (fieldFiltersRestricted()) reasons.push('выбраны не все поля');
    if (scope.phrases?.length) reasons.push('ищется точная фраза');
    if (scope.exclude?.length) reasons.push(`исключены слова: ${scope.exclude.join(', ')}`);
    if (!reasons.length) return '';
    return `<div class="search-scope-hint">Поиск сужен: ${escapeHtml(reasons.join('; '))}. <button type="button" class="search-scope-hint__reset" data-search-scope-reset>Искать везде</button></div>`;
}

/**
 * Выполняет поиск (обёртка)
 */
export async function executeSearch(query) {
    console.log(`[executeSearch] Начало поиска по запросу: "${query}"`);
    try {
        await performSearch(query);
        console.log(
            `[executeSearch] Поиск для запроса "${query}" успешно выполнен (или инициирован).`,
        );
    } catch (error) {
        console.error(`script.js:6135 Search failed: ${error.name}: ${error.message}`);
        if (showNotification) {
            showNotification(`Ошибка во время поиска: ${error.message}`, 'error');
        }
    }
}

/**
 * Debounced поиск
 */
export function debouncedSearch(query, delay = 300) {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
        performSearch(query);
    }, delay);
}

/**
 * Возвращает результаты глобального поиска по индексу без рендера в DOM.
 * Используется палитрой команд для объединения с результатами по алгоритмам/вкладкам/действиям.
 * @param {string} query - поисковый запрос
 * @returns {Promise<Array<object>>} массив результатов в формате { type, title, description, id, section, score, highlightTerm, ... }
 */
export async function getGlobalSearchResults(query) {
    const { results } = await searchAll(query, { max: 50 });
    return results;
}

/**
 * Поиск по индексу токенов (одна формулировка запроса, без переписываний и смыслового слоя).
 * @param {string} q
 * @returns {Promise<{ results: object[], context: string, tagFilters: string[] }>}
 */
async function indexSearchResults(q) {
    const { textQuery, tagFilters } = parseSearchQueryTagsAndText(q);
    const textForContext = textQuery || q;
    const searchContext = determineSearchContext(textForContext);
    let queryTokens = indexQueryTokensFromUserQuery(textQuery);
    const originalQueryTokens = queryTokens.slice();
    if (queryTokens.length <= 1) {
        queryTokens = expandQueryTokensWithSynonyms(queryTokens);
    }
    const sectionMatches = findSectionMatches(textForContext);

    if (queryTokens.length === 0) {
        const tagResults = tagFilters.length > 0 ? await searchByTagsOnly(tagFilters, q) : [];
        const appealZero = await resolveAppealNotesDigitSuggestions(q);
        const combinedZero = [...sectionMatches, ...tagResults, ...appealZero];
        return {
            results: sortSearchResults(combinedZero),
            context: searchContext,
            tagFilters,
        };
    }

    let candidateDocs;
    try {
        const conjunctiveSearch = originalQueryTokens.length > 1;
        candidateDocs = await searchCandidates(queryTokens, searchContext, {
            conjunctive: conjunctiveSearch,
        });
        if (conjunctiveSearch && candidateDocs.size === 0) {
            candidateDocs = await searchCandidates(queryTokens, searchContext, {
                conjunctive: false,
            });
        }
        if (candidateDocs.size < FUZZY_CANDIDATES_THRESHOLD && queryTokens.length >= 1) {
            const existingInIndex = await findTokensThatExistInIndex(
                await fuzzyQueryVariants(queryTokens),
            );
            if (existingInIndex.length > 0) {
                const fuzzyCandidates = await searchCandidates(existingInIndex, searchContext, {
                    conjunctive: false,
                });
                mergeFuzzyCandidatesInto(candidateDocs, fuzzyCandidates);
            }
        }
    } catch (err) {
        console.warn('[search] searchCandidates failed:', err);
        return { results: sectionMatches, context: searchContext, tagFilters };
    }

    const finalResults = await processSearchResults(
        candidateDocs,
        q,
        q,
        originalQueryTokens,
        tagFilters,
    );
    const appealSuggestions = await resolveAppealNotesDigitSuggestions(q);
    let mergedFinal = finalResults;
    if (appealSuggestions.length > 0) {
        mergedFinal = finalResults.filter((r) => r.type !== 'clientNote');
    }
    const combined = [...sectionMatches, ...mergedFinal, ...appealSuggestions];
    return {
        results: sortSearchResults(combined),
        context: searchContext,
        tagFilters,
    };
}

/** Медленный скан хранилищ регулярным выражением — когда индекс ничего не дал. */
async function regexFallbackResults(text, highlight) {
    const t = String(text || '').trim();
    if (t.length < 2) return [];
    try {
        const fallbackRegex = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const found = await searchWithRegex(`/${fallbackRegex}/`);
        if (!Array.isArray(found)) return [];
        return found
            .map((item) => {
                const ref = {
                    store: item.originalType || 'links',
                    id: item.id != null ? String(item.id) : '',
                };
                const normalized = convertItemToSearchResult(ref, item, 0);
                return normalized ? { ...normalized, highlightTerm: highlight, query: highlight } : null;
            })
            .filter(Boolean);
    } catch (e) {
        console.warn('[search] regex fallback failed:', e);
        return [];
    }
}

/** Версия данных, из которых собран смысловой корпус: растёт при любой записи через performDBOperation. */
const SEMANTIC_STORES = [
    'links',
    'bookmarks',
    'reglaments',
    'extLinks',
    'blacklistedClients',
    'reminders',
    'algorithms',
    'pdfFiles',
];
function semanticCorpusVersion() {
    return SEMANTIC_STORES.map((st) => getStoreVersion(st)).join('.');
}

/** Смысловой слой: синонимы предметной области, опечатки, выученные связи, раскладка. */
async function semanticLayerResults(text) {
    const q = String(text || '').trim();
    if (q.length < 2 || /^[#/]/.test(q)) return { results: [], suggestion: null };
    try {
        const sem = await semanticGlobalSearch(
            q,
            {
                getAll: (st) => getAllFromIndexedDB(st),
                getOne: (st, k) => getFromIndexedDB(st, k),
                getText: getTextForItem,
                version: semanticCorpusVersion,
            },
            40,
        );
        const results = [];
        for (const h of sem.hits) {
            const r = convertItemToSearchResult({ store: h.ref.store, id: h.ref.id }, h.ref.item, h.score);
            if (r) results.push({ ...r, semantic: true, why: h.why, highlightTerm: '' });
        }
        return { results, suggestion: sem.suggestion || null };
    } catch (e) {
        console.warn('[search] semantic layer failed:', e);
        return { results: [], suggestion: null };
    }
}

const searchResultKey = (r) =>
    r && r.type ? `${r.type}|${r.id}|${r.blockIndex ?? ''}|${r.section === 'shablony' ? r.title : ''}` : '';

/**
 * Единое ядро поиска по приложению (шапка, палитра команд, выбор внутренней ссылки).
 *
 * 1. Индекс токенов по исходному запросу (BM25, префиксы, опечатки, синонимы).
 * 2. Если результат слабый — переписанные варианты: раскладка, транслит, склейка слов;
 *    номер телефона в любой записи нормализуется до цифр.
 * 3. Смысловой слой (тезаурус, выученные связи, опечатки) по всем записям.
 * 4. Слияние списков Reciprocal Rank Fusion; точные совпадения заголовка/кода и разделы — сверху.
 * 5. Если всё пусто — медленный скан хранилищ.
 *
 * @param {string} query
 * @param {{ max?: number }} [opts]
 * @returns {Promise<{ results: object[], suggestion: string|null, context: string, effectiveQuery: string }>}
 */
/** Настройки панели «Параметры поиска» (разделы, точная фраза, поля); читаются лениво. */
let searchScopeSettings = null;
function getSearchScopeSettings() {
    if (!searchScopeSettings) searchScopeSettings = loadSearchScopeSettings();
    return searchScopeSettings;
}

/** Ограничены ли поля «Искать по» (часть флажков снята). */
function fieldFiltersRestricted() {
    const { total, checked } = fieldFilterState();
    return total > 0 && checked.length > 0 && checked.length < total;
}

/*
 * Флажки «Искать по» живут в панели #advancedSearchOptions: ищем в ней, а не во всём документе.
 * Раньше каждый поиск дважды обходил весь документ querySelectorAll('.search-field-filter…') —
 * на большой базе это десятки тысяч узлов карточек на каждый запрос.
 */
function fieldFilterState() {
    if (typeof document === 'undefined') return { total: 0, checked: [] };
    const root = document.getElementById('advancedSearchOptions') || document;
    const boxes = root.querySelectorAll('.search-field-filter');
    const checked = [];
    for (const el of boxes) if (el.checked) checked.push(el);
    return { total: boxes.length, checked };
}

export async function searchAll(query, opts = {}) {
    const MAX = opts.max ?? 50;
    const rawQ = typeof query === 'string' ? query.trim() : '';
    // Операторы ("фраза", -слово) и выбранные разделы применяются к итоговому списку;
    // в индекс уходит запрос без операторов.
    const scope = resolveSearchScope(rawQ, opts.scopeSettings || getSearchScopeSettings());
    const q = scope.text;
    const empty = {
        results: [],
        suggestion: null,
        context: 'general',
        effectiveQuery: q,
    };
    if (!q) return empty;
    const finish = (out) => ({
        ...out,
        results: diversifyResults(applySearchScope(out.results, scope), MAX),
    });

    if (!State.db) {
        const sections = findSectionMatches(q);
        const appeal = buildAppealNotesDigitQuerySuggestions(q);
        return finish({ ...empty, results: sortSearchResults([...sections, ...appeal]) });
    }

    const phone = normalizePhoneQuery(q);
    const baseQ = phone || q;
    const primary = await indexSearchResults(baseQ);
    const { textQuery } = parseSearchQueryTagsAndText(q);
    const textQ = (textQuery || q).trim();
    const hasTags = primary.tagFilters && primary.tagFilters.length > 0;

    const lists = [{ items: primary.results, weight: 1 }];
    let effectiveQuery = baseQ;
    const meaningful = primary.results.filter((r) => r.type !== 'section_link');
    const weak = meaningful.length < 3;

    if (weak && !phone && !hasTags && !/^[#/]/.test(textQ)) {
        const alts = new Set();
        const lay = fixKeyboardLayout(textQ);
        if (lay) alts.add(lay);
        const tr = transliterateLatinQuery(textQ);
        if (tr) alts.add(tr);
        const words = normalizeTextForIndex(textQ).split(/\s+/).filter(Boolean);
        if (words.length > 1) {
            const vocab = new Set(await getIndexVocabulary());
            for (const v of joinAdjacentWordVariants(words, (w) => vocab.has(w))) alts.add(v);
        }
        alts.delete(textQ);
        for (const alt of alts) {
            const r = await indexSearchResults(alt);
            const useful = r.results.filter((x) => x.type !== 'section_link');
            if (!useful.length) continue;
            lists.push({ items: useful, weight: 0.85 });
            if (!meaningful.length && effectiveQuery === baseQ) effectiveQuery = alt;
        }
    }

    let suggestion = null;
    // Поля «Искать по» ограничены — смысловой слой не знает полей, не подмешиваем его.
    const fieldsLimited = fieldFiltersRestricted();
    if (!hasTags && !fieldsLimited) {
        const sem = await semanticLayerResults(phone ? '' : textQ);
        suggestion = sem.suggestion;
        if (sem.results.length) lists.push({ items: sem.results, weight: 0.9 });
        if (weak && effectiveQuery !== baseQ && !phone) {
            const sem2 = await semanticLayerResults(effectiveQuery);
            if (sem2.results.length) lists.push({ items: sem2.results, weight: 0.7 });
        }
    }

    if (!fieldsLimited && lists.every((l) => !l.items.length)) {
        const fb = await regexFallbackResults(textQ, q);
        if (fb.length) lists.push({ items: fb, weight: 0.5 });
    }

    // Закреплённые сверху: разделы, точное совпадение заголовка, прямое попадание кода/ПВСО.
    const pinned = primary.results.filter(
        (r) => r.type === 'section_link' || r.isExactTitleMatch || r.isDirectPvsoOrCodeMatch,
    );
    const pinnedKeys = new Set(pinned.map(searchResultKey));
    const fused = fuseRankedLists(lists, searchResultKey).filter((f) => !pinnedKeys.has(f.key));

    const topRaw = Math.max(40, ...primary.results.map((r) => Number(r.score) || 0));
    const topFused = fused.length ? fused[0].score : 1;
    const semanticOnlyIdx = new Set(
        lists.map((l, i) => (l.items[0]?.semantic ? i : -1)).filter((i) => i >= 0),
    );
    const rest = fused.map((f) => {
        const r = f.item;
        const fromSemanticOnly = f.sources.every((i) => semanticOnlyIdx.has(i));
        const score = Math.max(1, Math.round((topRaw * f.score) / topFused));
        return {
            ...r,
            rawScore: r.score,
            score,
            semantic: fromSemanticOnly,
            highlightTerm: r.highlightTerm || (fromSemanticOnly ? '' : effectiveQuery),
        };
    });
    // правила ранжирования (words → typo → proximity → attribute → exactness) поверх слияния
    const ranked = applyRankingRules(rest, effectiveQuery);
    return finish({
        results: [...pinned, ...ranked],
        suggestion,
        context: primary.context,
        effectiveQuery,
        scope,
    });
}

// ============================================================================
// ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ПОИСКА
// ============================================================================

const FUZZY_CANDIDATES_THRESHOLD = 2;
const FUZZY_SCORE_FACTOR = 0.4;

/** Токены короче этого порога ищем только точным ключом `get`, без префиксного курсора */
const MIN_QUERY_TOKEN_PREFIX_RANGE = 4;

/** Словарь поискового индекса (ключи) — для исправления опечаток; кэш на 30 с. */
let indexVocabularyCache = null;
async function getIndexVocabulary() {
    if (indexVocabularyCache && Date.now() - indexVocabularyCache.at < 30000) {
        return indexVocabularyCache.keys;
    }
    if (!State.db) return [];
    const keys = await new Promise((resolve) => {
        try {
            const req = State.db
                .transaction(['searchIndex'], 'readonly')
                .objectStore('searchIndex')
                .getAllKeys();
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => resolve([]);
        } catch {
            resolve([]);
        }
    });
    indexVocabularyCache = { at: Date.now(), keys };
    return keys;
}

/**
 * Ближайшие к токену слова словаря индекса (Дамерау — Левенштейн: 1 правка для коротких
 * слов, 2 — от 8 букв). Сначала меньшее расстояние, затем ближе по длине, затем длиннее.
 * @param {string} token
 * @param {string[]} keys
 * @param {number} [limit]
 * @returns {string[]}
 */
export function nearestIndexTokens(token, keys, limit = 3) {
    const t = String(token || '');
    if (t.length < 4) return [];
    const maxD = t.length >= 8 ? 2 : 1;
    const scored = [];
    for (const k of keys) {
        if (typeof k !== 'string' || k === t || k.length < 4) continue;
        if (Math.abs(k.length - t.length) > maxD) continue;
        const d = editDistance(t, k, maxD);
        if (d <= maxD) scored.push({ k, d, dl: Math.abs(k.length - t.length) });
    }
    scored.sort((a, b) => a.d - b.d || a.dl - b.dl || b.k.length - a.k.length);
    return scored.slice(0, limit).map((x) => x.k);
}

/**
 * Варианты слов запроса с опечаткой: ближайшие слова словаря индекса (до 3 слов запроса)
 * + прежние замены букв. Раньше были только замены первой буквы на два символа —
 * «отчот» не находил «отчет».
 */
async function fuzzyQueryVariants(queryTokens) {
    const variants = new Set();
    const vocabulary = await getIndexVocabulary();
    for (const tok of queryTokens.slice(0, 3)) {
        for (const v of nearestIndexTokens(tok, vocabulary, 3)) variants.add(v);
    }
    const first = queryTokens[0];
    if (first && first.length >= 3 && first.length <= 8) {
        for (const v of suggestTokenVariants(first, 2)) variants.add(v);
    }
    return [...variants];
}

/**
 * Возвращает те токены из списка, которые есть в индексе (точное совпадение ключа).
 */
async function findTokensThatExistInIndex(tokens) {
    if (!State.db || !tokens || tokens.length === 0) return [];
    const found = [];
    const transaction = State.db.transaction(['searchIndex'], 'readonly');
    const store = transaction.objectStore('searchIndex');
    for (const t of tokens) {
        const result = await new Promise((resolve, reject) => {
            const r = store.get(t);
            r.onsuccess = () => resolve(r.result);
            r.onerror = () => reject(r.error);
        });
        if (result && result.word) found.push(result.word);
    }
    return found;
}

/**
 * Добавляет кандидатов из fuzzySearch в candidateDocs с пониженным весом.
 */
function mergeFuzzyCandidatesInto(candidateDocs, fuzzyCandidates) {
    for (const [docKey, candidate] of fuzzyCandidates.entries()) {
        const scaledScore = candidate.score * FUZZY_SCORE_FACTOR;
        if (candidateDocs.has(docKey)) {
            const existing = candidateDocs.get(docKey);
            existing.score += scaledScore;
            candidate.matchedTokens.forEach((t) => existing.matchedTokens.add(t));
        } else {
            candidateDocs.set(docKey, {
                ...candidate,
                score: scaledScore,
                matchedTokens: new Set(candidate.matchedTokens),
            });
        }
    }
}

/**
 * Пересчёт BM25-подобного score по накопленным term* картам.
 * @param {Map<string, object>} candidateDocs
 */
function recomputeCandidateBm25Scores(candidateDocs) {
    for (const candidate of candidateDocs.values()) {
        let s = 0;
        for (const term of candidate.matchedTokens) {
            const tf = candidate.termHitCounts.get(term) || 0;
            const idf = candidate.termIdf.get(term) || 1;
            const rawSum = candidate.termRawScores.get(term) || 0;
            if (tf <= 0) continue;
            s += idf * (tf / (tf + SEARCH_BM25_K1)) * (rawSum / tf);
        }
        candidate.score = s;
    }
}

/**
 * Загружает записи searchIndex для одного токена запроса (префиксный курсор или точный get).
 * @param {IDBObjectStore} indexStore
 * @param {string} queryToken
 * @returns {Promise<object[]>}
 */
async function fetchIndexEntriesForQueryToken(indexStore, queryToken) {
    const entries = [];
    if (queryToken.length >= MIN_QUERY_TOKEN_PREFIX_RANGE) {
        await new Promise((resolve, reject) => {
            const range = IDBKeyRange.bound(queryToken, queryToken + '\uffff');
            const request = indexStore.openCursor(range);
            request.onsuccess = (e) => {
                const cursor = e.target.result;
                if (cursor) {
                    entries.push(cursor.value);
                    cursor.continue();
                } else {
                    resolve();
                }
            };
            request.onerror = (e) => reject(e.target.error);
        });
    } else {
        await new Promise((resolve, reject) => {
            const r = indexStore.get(queryToken);
            r.onsuccess = () => {
                if (r.result) entries.push(r.result);
                resolve();
            };
            r.onerror = () => reject(r.error);
        });
    }
    return entries;
}

/**
 * Добавляет ссылки из одной записи индекса в карту кандидатов.
 */
function accumulateIndexEntryIntoCandidateMap(
    candidateDocs,
    indexEntry,
    queryToken,
    searchContext,
) {
    const actualToken = indexEntry.word;
    if (!indexEntry.refs || !Array.isArray(indexEntry.refs)) return;

    const docFreq = new Set(
        indexEntry.refs
            .filter((r) => r && r.store != null && r.id != null)
            .map((r) => `${r.store}:${r.id}`),
    ).size;
    const idf = Math.min(SEARCH_MAX_IDF, Math.log(1 + 1 / (docFreq + 0.5)));

    indexEntry.refs.forEach((ref) => {
        if (!ref || typeof ref !== 'object' || !ref.store || ref.id == null) {
            return;
        }
        if (String(ref.id) === 'undefined' || String(ref.id) === '') {
            return;
        }
        // Старые записи базы клиентов в индексе (до пересборки) в выдачу не попадают.
        if (isExcludedFromGlobalSearch(ref.store)) return;
        if (ref.store === 'shablony' && (ref.blockIndex === undefined || ref.blockIndex === null)) {
            return;
        }
        // Контекст запроса (СКЗИ, СЭДО, …) — мягкое усиление, а не фильтр: иначе запросы
        // «налоговая декларация не уходит», «продление эцп» теряли все прочие записи.
        const ctxBoost =
            searchContext && searchContext !== 'general' && isRelevantForContext(ref, searchContext)
                ? 1.25
                : 1;

        const docKey = generateDocKey(ref);
        if (!candidateDocs.has(docKey)) {
            candidateDocs.set(docKey, {
                ref: ref,
                score: 0,
                matchedTokens: new Set(),
                termHitCounts: new Map(),
                termRawScores: new Map(),
                termIdf: new Map(),
                context: searchContext,
            });
        }

        const candidate = candidateDocs.get(docKey);
        const rawScore = calculateTokenScore(actualToken, queryToken, ref) * ctxBoost;
        candidate.termIdf.set(queryToken, idf);
        candidate.score += rawScore * idf;
        candidate.matchedTokens.add(queryToken);
        candidate.termHitCounts.set(queryToken, (candidate.termHitCounts.get(queryToken) || 0) + 1);
        candidate.termRawScores.set(
            queryToken,
            (candidate.termRawScores.get(queryToken) || 0) + rawScore,
        );
    });
}

/**
 * OR по всем токенам (одно слово пользователя, синонимы, fuzzy-варианты).
 */
async function searchCandidatesUnionAll(queryTokens, searchContext) {
    const candidateDocs = new Map();
    const uniqueTokens = [...new Set(queryTokens)].filter(Boolean);
    if (uniqueTokens.length === 0) return candidateDocs;

    const transaction = State.db.transaction(['searchIndex'], 'readonly');
    const indexStore = transaction.objectStore('searchIndex');
    for (const queryToken of uniqueTokens) {
        const indexEntries = await fetchIndexEntriesForQueryToken(indexStore, queryToken);
        for (const indexEntry of indexEntries) {
            accumulateIndexEntryIntoCandidateMap(
                candidateDocs,
                indexEntry,
                queryToken,
                searchContext,
            );
        }
    }
    recomputeCandidateBm25Scores(candidateDocs);
    return candidateDocs;
}

/**
 * Кандидаты по одному токену запроса (для последующего AND между токенами).
 */
async function collectCandidatesForSingleQueryToken(queryToken, searchContext) {
    const candidateDocs = new Map();
    const transaction = State.db.transaction(['searchIndex'], 'readonly');
    const indexStore = transaction.objectStore('searchIndex');
    const indexEntries = await fetchIndexEntriesForQueryToken(indexStore, queryToken);
    for (const indexEntry of indexEntries) {
        accumulateIndexEntryIntoCandidateMap(candidateDocs, indexEntry, queryToken, searchContext);
    }
    recomputeCandidateBm25Scores(candidateDocs);
    return candidateDocs;
}

/**
 * Пересечение кандидатов по словам запроса (AND): документ должен содержать все токены.
 */
function intersectSearchCandidateMaps(mapA, mapB) {
    const out = new Map();
    for (const [docKey, ca] of mapA) {
        const cb = mapB.get(docKey);
        if (!cb) continue;
        out.set(docKey, mergeSearchCandidatePair(ca, cb));
    }
    return out;
}

/**
 * Объединяет два кандидата одного документа с разных токенов запроса.
 */
function mergeSearchCandidatePair(ca, cb) {
    const matchedTokens = new Set([...ca.matchedTokens, ...cb.matchedTokens]);
    const termHitCounts = new Map(ca.termHitCounts);
    for (const [k, v] of cb.termHitCounts) {
        termHitCounts.set(k, (termHitCounts.get(k) || 0) + v);
    }
    const termRawScores = new Map(ca.termRawScores);
    for (const [k, v] of cb.termRawScores) {
        termRawScores.set(k, (termRawScores.get(k) || 0) + v);
    }
    const termIdf = new Map(ca.termIdf);
    for (const [k, v] of cb.termIdf) {
        if (!termIdf.has(k)) termIdf.set(k, v);
    }
    const merged = {
        ref: ca.ref,
        score: 0,
        matchedTokens,
        termHitCounts,
        termRawScores,
        termIdf,
        context: ca.context,
    };
    let s = 0;
    for (const term of matchedTokens) {
        const tf = termHitCounts.get(term) || 0;
        const idf = termIdf.get(term) || 1;
        const rawSum = termRawScores.get(term) || 0;
        if (tf <= 0) continue;
        s += idf * (tf / (tf + SEARCH_BM25_K1)) * (rawSum / tf);
    }
    merged.score = s;
    return merged;
}

/**
 * Ищет кандидатов в индексе.
 * @param {{ conjunctive?: boolean }} [opts] — conjunctive: AND по токенам (несколько слов в запросе); иначе OR (синонимы, fuzzy).
 */
async function searchCandidates(queryTokens, searchContext, opts = {}) {
    const uniqueTokens = [...new Set(queryTokens)].filter(Boolean);
    if (uniqueTokens.length === 0) {
        return new Map();
    }

    const conjunctive = opts.conjunctive === true;

    try {
        if (conjunctive && uniqueTokens.length > 1) {
            let merged = await collectCandidatesForSingleQueryToken(uniqueTokens[0], searchContext);
            for (let i = 1; i < uniqueTokens.length; i++) {
                const next = await collectCandidatesForSingleQueryToken(
                    uniqueTokens[i],
                    searchContext,
                );
                merged = intersectSearchCandidateMaps(merged, next);
            }
            return merged;
        }
        return searchCandidatesUnionAll(uniqueTokens, searchContext);
    } catch (error) {
        console.error('[searchCandidates] Ошибка поиска кандидатов:', error);
        throw error;
    }
}

/**
 * Проверяет релевантность для контекста
 */
function isRelevantForContext(ref, searchContext) {
    if (searchContext === 'general') {
        return true;
    }

    switch (searchContext) {
        case 'skzi':
            if (
                ref.store === 'algorithms' &&
                ref.id &&
                typeof ref.id === 'string' &&
                ref.id.startsWith('skzi')
            ) {
                return true;
            }
            return false;

        case 'sedo':
            if (ref.store === 'preferences' && String(ref.id) === SEDO_CONFIG_KEY) {
                return true;
            }
            return false;

        case 'fns':
        case 'pfr':
            return false;

        default:
            return false;
    }
}

/**
 * Генерирует ключ документа
 */
function generateDocKey(ref) {
    if (!ref || typeof ref !== 'object' || ref.store == null || ref.id == null) {
        return 'invalid:legacy-ref';
    }
    let docKey = `${ref.store}:${ref.id}`;
    if (ref.tableIndex !== undefined) docKey += `#t${ref.tableIndex}`;
    if (ref.rowIndex !== undefined) docKey += `#r${ref.rowIndex}`;
    if (ref.blockIndex !== undefined) docKey += `#b${ref.blockIndex}`;

    if (ref.field) docKey += `#f${String(ref.field).replace(/[:#]/g, '_')}`;
    return docKey;
}

/** Поля-заголовки: совпадение в них даёт дополнительный буст */
const TITLE_LIKE_FIELDS = new Set(['title', 'name', 'tableTitle', 'sectionNameForAlgo']);

/**
 * Вычисляет базовый score для токена (без IDF).
 * IDF применяется в searchCandidates; насыщение TF — при финальном пересчёте.
 */
function calculateTokenScore(actualToken, queryToken, ref) {
    let score = 1.0 + Math.pow(actualToken.length, 0.6);

    if (actualToken === queryToken) {
        score += 100 * queryToken.length;
    } else if (actualToken.startsWith(queryToken)) {
        score += 15 * queryToken.length;
    }

    const fieldWeight = ref.weight || 1;
    score *= fieldWeight;

    if (ref.field && TITLE_LIKE_FIELDS.has(ref.field)) {
        score *= 1.5;
    }

    return score;
}

/**
 * Диверсификация: ограничивает число результатов одного типа в топ-N.
 * @param {Array<{ type?: string }>} results — отсортированный по релевантности массив
 * @param {number} maxTotal — максимум элементов в выдаче
 * @returns {Array} подмассив results с лимитами по типам
 */
function diversifyResults(results, maxTotal) {
    if (!results || results.length === 0 || maxTotal <= 0) return [];
    const counts = new Map();
    const out = [];
    for (const r of results) {
        if (out.length >= maxTotal) break;
        const type = r.type || 'default';
        const limit = SEARCH_DIVERSITY_LIMITS[type] ?? SEARCH_DIVERSITY_LIMITS.default ?? 6;
        const n = (counts.get(type) || 0) + 1;
        counts.set(type, n);
        if (n <= limit) out.push(r);
    }
    return out;
}

/**
 * Сравнение по score с учётом NaN/undefined (иначе NaN тянет сортировку в эвристики «алгоритм выше»).
 * @returns {number} отрицательное — a раньше, положительное — b раньше, 0 — равны по score
 */
function compareSearchResultScores(a, b) {
    const sa = Number(a?.score);
    const sb = Number(b?.score);
    const fa = Number.isFinite(sa);
    const fb = Number.isFinite(sb);
    if (fa && fb && Math.abs(sb - sa) > 0.01) return sb - sa;
    if (fa && !fb) return -1;
    if (!fa && fb) return 1;
    return 0;
}

/**
 * Сортирует результаты поиска
 */
function sortSearchResults(results) {
    return results.sort((a, b) => {
        if (a.type === 'section_link' && b.type !== 'section_link') return -1;
        if (a.type !== 'section_link' && b.type === 'section_link') return 1;
        if (a.type === 'section_link' && b.type === 'section_link') {
            const sc = compareSearchResultScores(a, b);
            if (sc !== 0) return sc;
            return (a.title || '').localeCompare(b.title || '');
        }
        if (a.isDirectPvsoOrCodeMatch && !b.isDirectPvsoOrCodeMatch) return -1;
        if (!a.isDirectPvsoOrCodeMatch && b.isDirectPvsoOrCodeMatch) return 1;
        if (a.isExactTitleMatch && !b.isExactTitleMatch) return -1;
        if (!a.isExactTitleMatch && b.isExactTitleMatch) return 1;
        const sc = compareSearchResultScores(a, b);
        if (sc !== 0) return sc;

        const aIsAlgo = a.type === 'algorithm' || a.type === 'main';
        const bIsAlgo = b.type === 'algorithm' || b.type === 'main';
        if (aIsAlgo && !bIsAlgo) return -1;
        if (!aIsAlgo && bIsAlgo) return 1;

        return (a.title || '').localeCompare(b.title || '');
    });
}

/**
 * Находит совпадения с разделами
 */
function findSectionMatches(normalizedQuery) {
    const sectionMatches = [];
    if (typeof tabsConfig === 'undefined' || !Array.isArray(tabsConfig)) {
        console.warn(
            '[findSectionMatches] tabsConfig is not defined or not an array. Cannot find section matches.',
        );
        return sectionMatches;
    }

    tabsConfig.forEach((tab) => {
        const tabNameLower = (tab.name || '').toLowerCase().replace(/ё/g, 'е');
        const tabIdLower = (tab.id || '').toLowerCase();
        const queryFoundInId = tabIdLower.includes(normalizedQuery);
        const queryFoundInName = tabNameLower.includes(normalizedQuery);

        if (queryFoundInId || queryFoundInName) {
            let sectionScore = 10000;
            if (tabIdLower === normalizedQuery || tabNameLower === normalizedQuery) {
                sectionScore += 5000;
            }

            sectionMatches.push({
                section: tab.id,
                type: 'section_link',
                id: `section-${tab.id}`,
                title: `Перейти в раздел "${tab.name}"`,
                description: `Открыть вкладку ${tab.name}`,
                score: sectionScore,
            });
        }
    });
    return sectionMatches;
}

/**
 * Применяет фильтры полей
 */
function applyFieldFilters(docEntries) {
    const { total, checked: searchFieldCheckboxes } = fieldFilterState();
    if (
        searchFieldCheckboxes.length === 0 ||
        (total > 0 && searchFieldCheckboxes.length === total)
    ) {
        return docEntries;
    }

    const selectedFields = new Set(searchFieldCheckboxes.map((cb) => cb.value));

    return docEntries.filter((entry) => {
        const ref = entry.ref;

        for (const field of selectedFields) {
            if (isFieldMatch(ref, field)) {
                return true;
            }
        }
        return false;
    });
}

/**
 * Проверяет соответствие поля
 */
function isFieldMatch(ref, selectedField) {
    const fieldMapping = {
        title: ['title', 'name', 'tableTitle'],
        description: ['description', 'notes', 'content'],
        steps: ['steps', 'stepTitle'],
        tags: ['tags'],
        url: ['url', 'link_path'],
        category: ['folderName', 'categoryName', 'sectionNameForAlgo', 'category_title'],
    };

    const matchingFields = fieldMapping[selectedField] || [selectedField];
    return matchingFields.some((field) => ref.field === field || ref.field?.includes(field));
}

/**
 * Загружает полные данные для результатов
 */
async function loadFullDataForResults(docEntries) {
    const storeGroups = new Map();

    docEntries.forEach((entry) => {
        if (!entry || !entry.ref || typeof entry.ref !== 'object') {
            return;
        }
        const storeName = entry.ref.store;
        const refId = entry.ref.id;
        if (storeName == null || storeName === '' || refId == null) {
            return;
        }
        if (String(refId) === 'undefined' || String(refId) === '') {
            return;
        }
        if (!storeGroups.has(storeName)) {
            storeGroups.set(storeName, new Set());
        }
        storeGroups.get(storeName).add(refId);
    });

    const loadedData = new Map();

    for (const [storeName, ids] of storeGroups.entries()) {
        const storeData = new Map();
        loadedData.set(storeName, storeData);

        try {
            if (storeName === 'shablony') {
                ids.forEach((id) => {
                    storeData.set(String(id), { id: id, _isPlaceholder: true });
                });
                continue;
            }

            if (storeName === 'algorithms') {
                const algoContainer = await getFromIndexedDB('algorithms', 'all');
                if (algoContainer?.data) {
                    if (algoContainer.data.main) {
                        storeData.set('main', algoContainer.data.main);
                    }

                    Object.keys(algoContainer.data).forEach((sectionKey) => {
                        if (
                            sectionKey !== 'main' &&
                            Array.isArray(algoContainer.data[sectionKey])
                        ) {
                            algoContainer.data[sectionKey].forEach((algo) => {
                                if (algo?.id) {
                                    storeData.set(String(algo.id), algo);
                                }
                            });
                        }
                    });
                }
            } else if (storeName === 'pdfFiles') {
                for (const id of ids) {
                    const rec = await getFromIndexedDB('pdfFiles', Number(id));
                    if (!rec) continue;
                    let ownerTitle = '';
                    if (rec.parentType === 'bookmark' || rec.parentType === 'reglament') {
                        const owner = await getFromIndexedDB(
                            rec.parentType === 'bookmark' ? 'bookmarks' : 'reglaments',
                            parseInt(rec.parentId, 10),
                        ).catch(() => null);
                        ownerTitle = owner?.title || '';
                    }
                    storeData.set(String(rec.id), { ...rec, blob: undefined, _ownerTitle: ownerTitle });
                }
            } else if (storeName === 'clientData') {
                const clientData = await getFromIndexedDB('clientData', 'current');
                if (clientData) {
                    storeData.set('current', clientData);
                }
            } else {
                const items = await getAllFromIndexedDB(storeName);
                items.forEach((item) => {
                    if (item?.id !== undefined) {
                        storeData.set(String(item.id), item);
                    }
                });
            }
        } catch (error) {
            console.error(`[loadFullDataForResults] Ошибка загрузки ${storeName}:`, error);
        }
    }

    const resultsWithData = [];

    docEntries.forEach((entry) => {
        if (!entry || !entry.ref || typeof entry.ref !== 'object') {
            return;
        }
        const ref = entry.ref;
        if (
            ref.store === 'shablony' &&
            (ref.id == null || String(ref.id) === 'undefined' || ref.blockIndex === undefined)
        ) {
            return;
        }
        const storeData = loadedData.get(ref.store);
        if (storeData) {
            const itemData = storeData.get(String(ref.id));
            if (itemData) {
                resultsWithData.push({
                    ...entry,
                    itemData: itemData,
                });
            }
        }
    });

    return resultsWithData;
}

/**
 * Обрабатывает результаты поиска
 * @param {Map} candidateDocs
 * @param {string} normalizedQuery
 * @param {string} originalQuery
 * @param {string[]} [originalQueryTokens] — токены запроса до расширения синонимами (для бонуса «все слова нашлись»)
 */
async function processSearchResults(
    candidateDocs,
    normalizedQuery,
    originalQuery,
    originalQueryTokens = null,
    tagFilters = [],
) {
    const startTime = performance.now();
    console.log(
        `[processSearchResults V4] Начало обработки ${candidateDocs.size} кандидатов для запроса "${originalQuery}"`,
    );

    const finalDocEntries = Array.from(candidateDocs.values()).filter(
        (candidate) =>
            candidate.matchedTokens.size > 0 && !isExcludedFromGlobalSearch(candidate.ref?.store),
    );

    const filteredEntries = applyFieldFilters(finalDocEntries);

    let fullResults = await loadFullDataForResults(filteredEntries);
    if (tagFilters && tagFilters.length > 0) {
        fullResults = fullResults.filter((entry) => itemMatchesAllTags(entry.itemData, tagFilters));
    }

    const groupedByActualItem = new Map();
    fullResults.forEach((entry) => {
        if (!entry || !entry.ref || !entry.itemData) {
            return;
        }
        const ref = entry.ref;
        if (
            ref.id === undefined ||
            ref.id === null ||
            String(ref.id) === 'undefined' ||
            String(ref.id) === ''
        ) {
            return;
        }
        if (ref.store === 'shablony' && (ref.blockIndex === undefined || ref.blockIndex === null)) {
            return;
        }

        let groupKey;
        const itemData = entry.itemData;

        if (ref.store === 'shablony' && ref.blockIndex !== undefined) {
            groupKey = `shablony:${ref.id}:${ref.blockIndex}`;
        } else {
            let actualItemIdValue;
            if (ref.store === 'clientData') {
                actualItemIdValue = 'current';
            } else if (ref.store === 'algorithms' && itemData.id === 'main') {
                actualItemIdValue = 'main';
            } else {
                actualItemIdValue = String(itemData.id || ref.id);
            }
            groupKey = `${ref.store}:${actualItemIdValue}`;
        }

        if (!groupedByActualItem.has(groupKey)) {
            groupedByActualItem.set(groupKey, {
                itemData: entry.itemData,
                totalScore: 0,
                matchedTokensUnion: new Set(),
                context: entry.context,
                refsForConversion: [],
            });
        }
        const group = groupedByActualItem.get(groupKey);
        group.refsForConversion.push(entry.ref);
        group.totalScore += entry.score;
        entry.matchedTokens.forEach((token) => group.matchedTokensUnion.add(token));
    });

    const phraseParsedForBonus = parseSearchQueryTagsAndText(originalQuery);
    const phraseNeedleForBonus = (phraseParsedForBonus.textQuery || originalQuery || '')
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/\s+/g, ' ')
        .trim();
    const phraseNeedleIsMultiWord = phraseNeedleForBonus.split(/\s+/).filter(Boolean).length >= 2;

    const searchResults = [];
    for (const [, group] of groupedByActualItem.entries()) {
        if (!group.refsForConversion || group.refsForConversion.length === 0) {
            continue;
        }

        const representativeRef = group.refsForConversion[0];
        const result = convertItemToSearchResult(
            representativeRef,
            group.itemData,
            group.totalScore,
        );

        if (result) {
            result.highlightTerm = normalizedQuery;
            result.query = originalQuery;

            // Алгоритм: показать совпавший шаг, а не первый шаг алгоритма.
            if (
                (result.type === 'main' || result.type === 'algorithm') &&
                Array.isArray(group.itemData?.steps)
            ) {
                const stepMatch = findBestMatchingStep(group.itemData.steps, originalQuery);
                if (stepMatch) {
                    result.stepIndex = stepMatch.index;
                    result.stepLabel = formatStepLabel(stepMatch);
                    const prefix =
                        result.type === 'algorithm' && /^\[[^\]]+\] /.test(result.description || '')
                            ? (result.description.match(/^\[[^\]]+\] /) || [''])[0]
                            : '';
                    result.description = `${prefix}${result.stepLabel}${stepMatch.snippet ? ` — ${stepMatch.snippet}` : ''}`;
                }
            }

            const lowerOriginalQuery = originalQuery.toLowerCase();

            if (
                group.itemData &&
                group.itemData.id === SEDO_CONFIG_KEY &&
                representativeRef.store === 'preferences'
            ) {
                let sedoCodeMatchFound = false;
                if (group.itemData.tables && Array.isArray(group.itemData.tables)) {
                    for (const table of group.itemData.tables) {
                        if (table.items && Array.isArray(table.items) && table.codeField) {
                            for (const rowItem of table.items) {
                                if (rowItem && typeof rowItem === 'object') {
                                    const codeFieldValue = String(
                                        rowItem[table.codeField] || '',
                                    ).toLowerCase();
                                    if (codeFieldValue === lowerOriginalQuery) {
                                        sedoCodeMatchFound = true;
                                        break;
                                    }
                                }
                            }
                        }
                        if (sedoCodeMatchFound) break;
                        if (
                            !table.codeField &&
                            table.items &&
                            Array.isArray(table.items) &&
                            table.columns &&
                            table.columns[0]
                        ) {
                            const firstColNameLower = table.columns[0].toLowerCase();
                            if (
                                firstColNameLower.includes('код') ||
                                firstColNameLower.includes('тип')
                            ) {
                                for (const rowItem of table.items) {
                                    if (rowItem && typeof rowItem === 'object') {
                                        const keys = Object.keys(rowItem);
                                        if (keys.length > 0) {
                                            const firstColValue = String(
                                                rowItem[keys[0]] || '',
                                            ).toLowerCase();
                                            if (firstColValue === lowerOriginalQuery) {
                                                sedoCodeMatchFound = true;
                                                break;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        if (sedoCodeMatchFound) break;
                    }
                }
                if (sedoCodeMatchFound) {
                    result.isDirectPvsoOrCodeMatch = true;
                    result.score = (result.score || 0) + 100000;
                }
            } else {
                let itemTitleOrName = result.title || '';

                if (itemTitleOrName.toLowerCase() === lowerOriginalQuery) {
                    result.isExactTitleMatch = true;
                    result.score = (result.score || 0) + 50000;
                }
            }
            if (
                Array.isArray(originalQueryTokens) &&
                originalQueryTokens.length > 1 &&
                originalQueryTokens.every((t) => group.matchedTokensUnion.has(t))
            ) {
                result.score = (result.score || 0) + 5000;
            }
            if (
                phraseNeedleForBonus.length >= 4 &&
                phraseNeedleIsMultiWord &&
                !result.isExactTitleMatch
            ) {
                const hay = `${result.title || ''} ${result.description || ''}`
                    .toLowerCase()
                    .replace(/ё/g, 'е')
                    .replace(/\s+/g, ' ');
                if (hay.includes(phraseNeedleForBonus)) {
                    result.score = (result.score || 0) + 7500;
                    result.isPhraseInContentMatch = true;
                }
            }
            searchResults.push(result);
        }
    }
    const endTime = performance.now();
    console.log(
        `[processSearchResults V4] Обработка кандидатов завершена за ${(
            endTime - startTime
        ).toFixed(2)}ms. Финальных результатов: ${searchResults.length}.`,
    );
    return searchResults;
}

/**
 * Конвертирует элемент в результат поиска
 */
function convertItemToSearchResult(ref, itemData, score) {
    if (!ref || typeof ref !== 'object') {
        return null;
    }
    if (ref.store == null || ref.id == null) {
        return null;
    }
    if (String(ref.id) === 'undefined' || String(ref.id) === '') {
        return null;
    }

    const storeName = ref.store;
    const itemIdFromRef = ref.id;

    if (storeName === 'shablony') {
        const docId = itemIdFromRef;
        const blockIndex = ref.blockIndex;

        if (typeof blockIndex !== 'number') {
            return null;
        }
        const allBlocks = parseShablonyContent(getOriginalShablonyData() || []);
        const blockData = allBlocks.find((b) => b.originalIndex === blockIndex);

        if (blockData) {
            return {
                section: 'shablony',
                type: 'shablony_block',
                id: `${docId}_block_${blockIndex}`,
                title: blockData.title,
                description: truncateText(blockData.content, 150),
                score: score || 0,
                blockIndex: blockIndex,
            };
        }
        return null;
    }

    if (!itemData) {
        return null;
    }

    let finalItemId = itemIdFromRef;
    let finalSection = storeName;

    const algoSectionsFromTabs =
        typeof tabsConfig !== 'undefined' && Array.isArray(tabsConfig)
            ? tabsConfig
                  .filter(
                      (t) =>
                          t.id !== 'main' &&
                          t.id !== 'links' &&
                          t.id !== 'extLinks' &&
                          t.id !== 'reglaments' &&
                          t.id !== 'bookmarks' &&
                          t.id !== 'sedoTypes' &&
                          t.id !== 'uiSettingsControl',
                  )
                  .map((t) => t.id)
            : ['program', 'skzi', 'webReg', 'lk1c'];

    if (storeName === 'algorithms') {
        if (itemIdFromRef === 'main') {
            finalSection = 'main';
            finalItemId = 'main';
        } else {
            let determinedSection =
                itemData.section && algoSectionsFromTabs.includes(itemData.section)
                    ? itemData.section
                    : algoSectionsFromTabs.find((prefix) =>
                          String(itemData.id || itemIdFromRef)
                              .toLowerCase()
                              .startsWith(prefix.toLowerCase()),
                      );

            if (determinedSection) {
                finalSection = determinedSection;
            } else {
                finalSection = 'program';
            }
            finalItemId = itemData.id || itemIdFromRef;
        }
        if (itemData) {
            if (!itemData.id || String(itemData.id) !== String(finalItemId))
                itemData.id = finalItemId;
            if (!itemData.section || itemData.section !== finalSection)
                itemData.section = finalSection;
        }
    } else if (storeName === 'clientData') {
        finalItemId = 'current';
        finalSection = 'main';
    } else if (storeName === 'bookmarkFolders') {
        finalItemId = String(itemData.id || itemIdFromRef);
        finalSection = 'bookmarks';
    } else if (storeName === 'extLinkCategories') {
        finalItemId = String(itemData.id || itemIdFromRef);
        finalSection = 'extLinks';
    } else if (storeName === 'preferences') {
        if (itemIdFromRef === SEDO_CONFIG_KEY) {
            finalSection = 'sedoTypes';
        } else if (itemIdFromRef === 'uiSettings') {
            finalSection = 'uiSettingsControl';
            finalItemId = 'customizeUIBtn';
        } else {
            finalSection = 'preferences';
        }
    } else if (storeName === 'blacklistedClients') {
        finalSection = 'blacklistedClients';
        finalItemId = String(itemData.id || itemIdFromRef);
    } else if (storeName === 'clientAnalyticsRecords') {
        finalSection = 'clientAnalytics';
        finalItemId = String(itemData.id || itemIdFromRef);
    } else if (storeName === 'reminders') {
        finalSection = 'reminders';
        finalItemId = String(itemData.id ?? itemIdFromRef);
    } else if (storeName === 'pdfFiles') {
        finalSection =
            itemData.parentType === 'bookmark'
                ? 'bookmarks'
                : itemData.parentType === 'reglament'
                  ? 'reglaments'
                  : 'main';
        finalItemId = String(itemData.id ?? itemIdFromRef);
    } else {
        finalSection = storeName;
        finalItemId = String(itemData.id || itemIdFromRef);
    }

    let result = {
        section: finalSection,
        type: '',
        id: finalItemId,
        title: itemData.title || itemData.name || '',
        description: itemData.description || '',
        score: score || 0,
    };

    switch (storeName) {
        case 'algorithms':
            result.type = finalItemId === 'main' ? 'main' : 'algorithm';
            result.title =
                itemData.title || (finalItemId === 'main' ? 'Главная' : `Алгоритм ${finalItemId}`);
            result.description =
                itemData.description ||
                itemData.steps?.[0]?.description ||
                itemData.steps?.[0]?.title ||
                '';
            if (
                result.type === 'algorithm' &&
                itemData.section &&
                typeof getSectionName === 'function'
            ) {
                result.description = `[${getSectionName(itemData.section)}] ${result.description}`;
            }
            break;
        case 'links':
            result.type = 'link';
            break;
        case 'bookmarks':
            result.type = itemData.url ? 'bookmark' : 'bookmark_note';
            break;
        case 'reglaments':
            result.type = 'reglament';
            result.description =
                `Категория: ${
                    itemData.category
                        ? categoryDisplayInfo[itemData.category]?.title || itemData.category
                        : 'Без категории'
                }. ` +
                (itemData.content || '').substring(0, 100) +
                '...';
            break;
        case 'extLinks':
            result.type = 'extLink';
            break;
        case 'extLinkCategories':
            result.type = 'extLinkCategory';
            result.title = itemData.name
                ? `Категория: ${itemData.name}`
                : 'Категория внешних ресурсов';
            result.description = itemData.color
                ? `Цвет категории: ${itemData.color}`
                : 'Категория внешних ресурсов';
            result.categoryId = String(itemData.id || itemIdFromRef);
            break;
        case 'clientData':
            result.type = 'clientNote';
            result.title = 'Информация по обращению';
            result.description = (itemData.notes || '').substring(0, 100) + '...';
            break;
        case 'bookmarkFolders':
            result.type = 'bookmarkFolder';
            result.title = `Папка: ${itemData.name}`;
            break;
        case 'blacklistedClients':
            result.type = 'blacklistedClient';
            result.title = itemData.organizationName || `Запись ЧС #${finalItemId}`;
            result.description = `ИНН: ${itemData.inn || '-'}, Тел: ${itemData.phone || '-'}`;
            break;
        case 'pdfFiles': {
            result.type = 'pdfAttachment';
            result.title = itemData.filename || 'PDF';
            result.parentType = itemData.parentType;
            result.parentId = String(itemData.parentId ?? '');
            const owner =
                itemData.parentType === 'bookmark'
                    ? 'закладке'
                    : itemData.parentType === 'reglament'
                      ? 'регламенте'
                      : 'алгоритме';
            let ownerTitle = itemData._ownerTitle || '';
            if (!ownerTitle && itemData.parentType === 'algorithm') {
                const algos =
                    algorithms || (typeof window !== 'undefined' ? window.algorithms : null);
                if (algos) {
                    if (String(itemData.parentId) === 'main') ownerTitle = algos.main?.title || '';
                    else
                        for (const list of Object.values(algos)) {
                            if (!Array.isArray(list)) continue;
                            const a = list.find((x) => String(x?.id) === String(itemData.parentId));
                            if (a) {
                                ownerTitle = a.title || '';
                                break;
                            }
                        }
                }
            }
            const kb =
                Number(itemData.size) > 0 ? Math.max(1, Math.round(itemData.size / 1024)) : 0;
            result.description = [
                `PDF в ${owner}${ownerTitle ? ` «${ownerTitle}»` : ''}`,
                kb ? `${kb} КБ` : '',
            ]
                .filter(Boolean)
                .join(' · ');
            break;
        }
        case 'reminders': {
            result.type = 'reminder';
            result.title = itemData.title || 'Напоминание';
            const due = new Date(itemData.dueAt);
            const dueText = Number.isFinite(due.getTime())
                ? due.toLocaleString('ru-RU', {
                      day: '2-digit',
                      month: '2-digit',
                      year: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                  })
                : '';
            const state =
                itemData.status === 'done'
                    ? 'выполнено'
                    : itemData.status === 'dismissed'
                      ? 'закрыто'
                      : 'активно';
            result.description = [
                dueText ? `Срок: ${dueText}` : '',
                state,
                itemData.contextLabel || '',
                itemData.note ? String(itemData.note).slice(0, 120) : '',
            ]
                .filter(Boolean)
                .join(' · ');
            break;
        }
        case 'clientAnalyticsRecords':
            result.type = 'clientAnalyticsRecord';
            {
                if (itemData.inn) {
                    result.title = `ИНН ${itemData.inn} · ${itemData.sourceFileName || 'файл'}`;
                } else if (itemData.phonesJoined) {
                    result.title = `Тел. ${itemData.phonesJoined} · ${itemData.sourceFileName || 'файл'}`;
                } else if (itemData.kpp) {
                    result.title = `КПП ${itemData.kpp} · ${itemData.sourceFileName || 'файл'}`;
                } else {
                    result.title = `${itemData.sourceFileName || 'Запись аналитики'}`;
                }
            }
            result.description = (itemData.question || itemData.contextSnippet || '').substring(
                0,
                160,
            );
            break;
        case 'preferences':
            if (itemIdFromRef === SEDO_CONFIG_KEY) {
                const table = itemData.tables?.[ref.tableIndex];
                result.type = 'sedoInfoItem';
                result.sedoTableIndex = ref.tableIndex;
                result.sedoRowIndex = ref.rowIndex;
                result.sedoHighlightField = ref.field;
                if (ref.tableTitle) result.sedoTableTitle = ref.tableTitle;
                if (table) {
                    const row = table.items?.[ref.rowIndex];
                    if (row) {
                        result.title = row.name || row.code || row.type || table.title;
                        result.description =
                            `В поле "${ref.field}": ` + truncateText(String(row[ref.field]), 100);
                    } else if (ref.field === 'tableTitle') {
                        result.title = table.title;
                        result.description = 'Найдено в заголовке таблицы';
                    } else {
                        result.title = table.title || 'Элемент СЭДО';
                        result.description = 'Найдено совпадение в таблице СЭДО';
                    }
                }
            } else if (itemIdFromRef === 'uiSettings') {
                result.type = 'uiSetting';
                result.title = 'Настройки интерфейса';
            } else {
                result.type = 'preference';
            }
            break;
        default:
            result.type = storeName;
            break;
    }

    const tagSnip = formatTagsForSearchSnippet(itemData);
    if (
        tagSnip &&
        (storeName === 'algorithms' || storeName === 'bookmarks' || storeName === 'reglaments')
    ) {
        result.description = result.description
            ? `${result.description} · Теги: ${tagSnip}`
            : `Теги: ${tagSnip}`;
    }

    if (result.description) {
        result.description = stripAppLinkTokens(String(result.description))
            .replace(/<[^>]*>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }
    if (!result.title) {
        result.title = `(${result.type} ${result.id})`;
    }
    if (!result.type) {
        result.type = storeName || 'record';
    }
    return result;
}

// ============================================================================
// РЕНДЕРИНГ РЕЗУЛЬТАТОВ
// ============================================================================

/**
 * Рендерит результаты поиска
 */
export function renderSearchResults(results, query) {
    console.log(
        `[renderSearchResults V3] Отображение ${
            results?.length ?? 0
        } результатов для запроса "${query}"`,
    );
    const searchResultsContainer = document.getElementById('searchResults');

    if (!searchResultsContainer) {
        console.warn('[renderSearchResults V3] Контейнер для результатов поиска не найден.');
        if (showNotification) {
            showNotification(
                'Ошибка: не найден контейнер для отображения результатов поиска.',
                'error',
            );
        }
        return;
    }

    searchResultsContainer.innerHTML = '';

    if (!results || results.length === 0) {
        const noResultsMessage = document.createElement('div');
        noResultsMessage.className = 'p-3 text-center text-gray-500 dark:text-gray-400';
        noResultsMessage.textContent = `По запросу «${query}» ничего не найдено.`;
        searchResultsContainer.appendChild(noResultsMessage);
    }

    if (results?.suggestion) {
        const sg = document.createElement('div');
        sg.className = 'search-suggest px-3 py-2 text-sm text-gray-600 dark:text-gray-300';
        sg.innerHTML = `Возможно, вы искали <button type="button" class="search-hint-apply">${escapeHtml(
            results.suggestion,
        )}</button>`;
        sg.querySelector('button').addEventListener('click', () => {
            const inp = document.getElementById('globalSearchInput') || document.getElementById('searchInput');
            if (inp) {
                inp.value = results.suggestion;
                inp.dispatchEvent(new Event('input', { bubbles: true }));
                inp.focus();
            }
        });
        searchResultsContainer.appendChild(sg);
    }

    if (!results || results.length === 0) {
        searchResultsContainer.classList.remove('hidden');
        return;
    }

    const ul = document.createElement('ul');
    ul.className = 'divide-y divide-gray-200 dark:divide-gray-600';
    results.forEach((result) => {
        if (!result || typeof result !== 'object') {
            return;
        }

        const li = document.createElement('li');
        li.className =
            'p-3 hover:bg-gray-50 dark:hover:bg-gray-700 cursor-pointer search-result-item';
        li.tabIndex = 0;

        let iconClass = 'fa-question-circle';
        let typeText = result.type || 'Запись';
        let resultSectionForDataset = result.section;

        switch (result.type) {
            case 'algorithm':
                iconClass = 'fa-sitemap';
                typeText = 'Алгоритм';
                break;
            case 'main':
                iconClass = 'fa-sitemap';
                typeText = 'Главная';
                resultSectionForDataset = 'main';
                break;
            case 'link':
                iconClass = 'fa-link';
                typeText = 'Ссылка 1С';
                break;
            case 'bookmark':
                iconClass = 'fa-bookmark';
                typeText = 'Закладка (URL)';
                break;
            case 'bookmark_note':
                iconClass = 'fa-sticky-note';
                typeText = 'Заметка';
                break;
            case 'reglament':
                iconClass = 'fa-file-alt';
                typeText = 'Регламент';
                break;
            case 'extLink':
                iconClass = 'fa-external-link-square-alt';
                typeText = 'Внешний ресурс';
                break;
            case 'clientNote':
                iconClass = 'fa-user-edit';
                typeText = 'Информация по обращению';
                break;
            case 'bookmarkFolder':
                iconClass = 'fa-folder-open';
                typeText = 'Папка закладок';
                break;
            case 'sedoInfoItem':
                iconClass = 'fa-info-circle';
                typeText = 'Инфо СЭДО';
                resultSectionForDataset = 'sedoTypes';
                break;
            case 'sedoInfo':
                iconClass = 'fa-info-circle';
                typeText = 'Инфо СЭДО (раздел)';
                resultSectionForDataset = 'sedoTypes';
                break;
            case 'uiSetting':
                iconClass = 'fa-palette';
                typeText = 'Настройка UI';
                resultSectionForDataset = 'uiSettingsControl';
                break;
            case 'section_link':
                iconClass = 'fa-columns';
                typeText = 'Раздел';
                break;
            case 'shablony_block':
                iconClass = 'fa-file-invoice';
                typeText = 'Шаблоны';
                break;
            case 'clientAnalyticsRecord':
                iconClass = 'fa-address-card';
                typeText = 'База клиентов';
                break;
            case 'blacklistedClient':
                iconClass = 'fa-user-secret';
                typeText = 'Чёрный список';
                break;
            case 'reminder':
                iconClass = 'fa-bell';
                typeText = 'Напоминание';
                break;
            case 'pdfAttachment':
                iconClass = 'fa-file-pdf';
                typeText = 'PDF';
                break;
            case 'extLinkCategory':
                iconClass = 'fa-folder';
                typeText = 'Категория ресурсов';
                break;
            case 'preference':
                iconClass = 'fa-cog';
                typeText = 'Настройки';
                break;
            default:
                // Технические имена хранилищ пользователю не показываем.
                if (/^[a-z]+[A-Z]/.test(typeText)) typeText = 'Запись';
                break;
        }

        const titleContainer = document.createElement('div');
        titleContainer.className = 'flex items-center';

        const titleSpan = document.createElement('span');
        titleSpan.className = 'font-medium text-gray-900 dark:text-gray-100';

        const titleText = result.title || 'Без заголовка';
        const highlightTerm = result.highlightTerm || query;

        if (highlightTerm && titleText.toLowerCase().includes(highlightTerm.toLowerCase())) {
            titleSpan.innerHTML = highlightTextInString(titleText, highlightTerm);
        } else {
            titleSpan.textContent = titleText;
        }
        titleContainer.appendChild(titleSpan);

        if (result.isDirectPvsoOrCodeMatch || result.isExactTitleMatch) {
            li.classList.add('exact-match-highlight', 'dark:exact-match-highlight-dark');

            const exactMatchBadge = document.createElement('span');
            exactMatchBadge.className = 'ml-2 px-1.5 py-0.5 text-xs font-semibold rounded-full';
            if (result.isDirectPvsoOrCodeMatch) {
                exactMatchBadge.classList.add(
                    'bg-green-100',
                    'text-green-700',
                    'dark:bg-green-700',
                    'dark:text-green-100',
                );
                exactMatchBadge.textContent = 'Совпадение';
            } else {
                exactMatchBadge.classList.add(
                    'bg-blue-100',
                    'text-blue-700',
                    'dark:bg-blue-700',
                    'dark:text-blue-100',
                );
                exactMatchBadge.textContent = 'Совпадение';
            }
            titleContainer.appendChild(exactMatchBadge);
        }

        const typeSpan = document.createElement('span');
        typeSpan.className = 'text-xs text-gray-500 dark:text-gray-400 ml-2';
        typeSpan.innerHTML = `<i class="fas ${iconClass} mr-1 opacity-75"></i>${typeText}`;
        titleContainer.appendChild(typeSpan);

        const descriptionSpan = document.createElement('p');
        descriptionSpan.className = 'text-sm text-gray-600 dark:text-gray-400 mt-0.5 truncate';

        const descriptionText = result.description || '';
        if (highlightTerm && descriptionText.toLowerCase().includes(highlightTerm.toLowerCase())) {
            descriptionSpan.innerHTML = highlightTextInString(descriptionText, highlightTerm);
        } else {
            descriptionSpan.textContent = descriptionText;
        }
        descriptionSpan.title = descriptionText;

        li.appendChild(titleContainer);
        if (result.description) {
            li.appendChild(descriptionSpan);
        }
        if (result.semantic && Array.isArray(result.why) && result.why.length) {
            const whySpan = document.createElement('p');
            whySpan.className = 'search-why text-xs text-gray-500 dark:text-gray-400 mt-0.5';
            // Найдено «по смыслу» (синоним, опечатка, связь) — объясняем почему, прямо в строке:
            // такие результаты теперь стоят в общем рейтинге, а не отдельным хвостом.
            whySpan.textContent = `По смыслу: ${result.why.join(' · ')}`;
            li.appendChild(whySpan);
        }

        if (result.id) {
            li.dataset.id = result.id;
        }
        li.dataset.type = result.type;
        if (resultSectionForDataset) {
            li.dataset.section = resultSectionForDataset;
        }
        li.dataset.highlightTerm = highlightTerm;

        const handleResultClickLocal = () => {
            handleSearchResultClick(result);
        };

        li.addEventListener('click', handleResultClickLocal);
        li.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleResultClickLocal();
            }
        });

        ul.appendChild(li);
    });

    searchResultsContainer.appendChild(ul);
    attachSearchFilter(searchResultsContainer);
    searchResultsContainer.classList.remove('hidden');
}

// ============================================================================
// ОБРАБОТКА КЛИКА ПО РЕЗУЛЬТАТУ
// ============================================================================

/**
 * Обрабатывает клик по результату поиска
 */
export async function handleSearchResultClick(result) {
    const fromAppLink = result?.fromAppLink === true;
    if (!fromAppLink) {
        try {
            recordSearchQuery(
                result?.query || document.getElementById('searchInput')?.value || '',
            );
        } catch {
            /* история — необязательная */
        }
    }
    console.log(
        '[handleSearchResultClick V11 - Google Docs] Clicked on result:',
        JSON.parse(JSON.stringify(result)),
    );
    const searchInput = document.getElementById('searchInput');
    const searchResultsContainer = document.getElementById('searchResults');

    // Переход по внутренней ссылке не должен стирать то, что пользователь ищет сейчас.
    if (searchInput && !fromAppLink) searchInput.value = '';
    if (searchResultsContainer) searchResultsContainer.classList.add('hidden');

    async function tryScrollAndHighlight(tabId, itemSelector, highlightTerm) {
        const tabSwitched = typeof setActiveTab === 'function' && State.currentSection !== tabId;
        if (tabSwitched && setActiveTab) {
            await setActiveTab(tabId, false, NAV_FROM_SEARCH);
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        const findAndHighlight = () => {
            const element = document.querySelector(itemSelector);
            if (element) {
                element.scrollIntoView({ behavior: 'smooth', block: 'center' });
                if (typeof highlightElement === 'function')
                    highlightElement(element, highlightTerm);
                return true;
            }
            return false;
        };
        return new Promise((resolve) => {
            requestAnimationFrame(() => {
                if (findAndHighlight()) {
                    resolve({ success: true, elementFound: true });
                    return;
                }
                if (tabSwitched) {
                    setTimeout(() => {
                        requestAnimationFrame(() => {
                            if (findAndHighlight()) {
                                resolve({ success: true, elementFound: true });
                            } else {
                                console.warn(
                                    `[tryScrollAndHighlight] Element ${itemSelector} not found (after retry).`,
                                );
                                resolve({ success: false, elementFound: false });
                            }
                        });
                    }, 250);
                } else {
                    console.warn(`[tryScrollAndHighlight] Element ${itemSelector} not found.`);
                    resolve({ success: false, elementFound: false });
                }
            });
        });
    }

    const effectiveType =
        result.type ?? result.originalType ?? (result.section ? 'section_fallback' : 'unknown');

    try {
        let tabId, itemSelector;
        switch (effectiveType) {
            case 'shablony_block':
                tabId = 'shablony';
                itemSelector = `#doc-content-shablony div[data-block-index="${result.blockIndex}"]`;
                await tryScrollAndHighlight(
                    tabId,
                    itemSelector,
                    result.highlightTerm || result.title,
                );
                break;
            case 'algorithm':
            case 'main': {
                const algoId = result.type === 'main' ? 'main' : result.id;
                const algoSection = result.section;
                const targetStep = Number.isInteger(result.stepIndex) ? result.stepIndex : null;
                // Главный алгоритм открыт на главной вкладке: ведём прямо к шагу.
                if (algoId === 'main' && targetStep !== null) {
                    const found = await tryScrollAndHighlight(
                        'main',
                        `#mainAlgorithm .algorithm-step[data-step-index="${targetStep}"]`,
                        result.highlightTerm || result.title,
                    );
                    if (found?.elementFound) break;
                }
                if (algoId !== 'main') {
                    await tryScrollAndHighlight(
                        algoSection,
                        `#${algoSection}Algorithms .algorithm-card[data-id="${algoId}"]`,
                        result.highlightTerm || result.title,
                    );
                }
                const algoData =
                    algoId === 'main'
                        ? algorithms?.main
                        : algorithms?.[algoSection]?.find((a) => String(a.id) === String(algoId));
                if (algoData && showAlgorithmDetail) {
                    await showAlgorithmDetail(algoData, algoSection);
                    if (targetStep !== null) {
                        setTimeout(() => {
                            const stepEl = document.querySelector(
                                `#algorithmSteps [data-step-index="${targetStep}"]`,
                            );
                            if (stepEl) {
                                stepEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                highlightElement?.(stepEl, result.highlightTerm || result.title);
                            }
                        }, 260);
                    }
                }
                break;
            }
            case 'bookmark':
            case 'bookmark_note':
                await tryScrollAndHighlight(
                    'bookmarks',
                    `.bookmark-item[data-id="${result.id}"]`,
                    result.highlightTerm || result.title,
                );
                if (typeof showBookmarkDetailModal === 'function')
                    showBookmarkDetailModal(parseInt(result.id, 10));
                break;
            case 'reglament': {
                const reglamentData = await getFromIndexedDB('reglaments', parseInt(result.id, 10));
                if (reglamentData && reglamentData.category) {
                    if (setActiveTab) await setActiveTab('reglaments', false, NAV_FROM_SEARCH);
                    if (showReglamentsForCategory)
                        await showReglamentsForCategory(reglamentData.category);
                    await new Promise((r) => setTimeout(r, 350));
                }
                await tryScrollAndHighlight(
                    'reglaments',
                    `.reglament-item[data-id="${result.id}"]`,
                    result.highlightTerm || result.title,
                );
                if (typeof showReglamentDetail === 'function')
                    showReglamentDetail(parseInt(result.id, 10));
                break;
            }
            case 'extLink':
                if (setActiveTab) await setActiveTab('extLinks', false, NAV_FROM_SEARCH);
                await tryScrollAndHighlight(
                    'extLinks',
                    `.ext-link-item[data-id="${result.id}"]`,
                    result.highlightTerm || result.title,
                );
                break;
            case 'extLinkCategory':
                if (setActiveTab) await setActiveTab('extLinks', false, NAV_FROM_SEARCH);
                {
                    const categoryFilter = document.getElementById('extLinkCategoryFilter');
                    const searchInput = document.getElementById('extLinkSearchInput');
                    if (searchInput && searchInput.value) {
                        searchInput.value = '';
                        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                    if (categoryFilter) {
                        categoryFilter.value = String(result.categoryId || result.id || '');
                        categoryFilter.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                }
                break;
            case 'link':
                if (setActiveTab) await setActiveTab('links', false, NAV_FROM_SEARCH);
                await tryScrollAndHighlight(
                    'links',
                    `.cib-link-item[data-id="${result.id}"]`,
                    result.highlightTerm || result.title,
                );
                break;
            case 'sedoInfoItem':
                if (setActiveTab) await setActiveTab('sedoTypes', false, NAV_FROM_SEARCH);
                if (window._highlightAndScrollSedoItem) {
                    await window._highlightAndScrollSedoItem(
                        result.sedoTableIndex,
                        result.sedoRowIndex,
                        result.sedoHighlightField,
                        result.highlightTerm || result.title,
                    );
                }
                break;
            case 'clientNote': {
                const term = result.highlightTerm || result.query || '';
                const panelTa =
                    typeof isClientNotesWindowOpen === 'function' &&
                    isClientNotesWindowOpen() &&
                    typeof getClientNotesPanelTextarea === 'function'
                        ? getClientNotesPanelTextarea()
                        : null;
                const jumped = await navigateMainTabToAppealNotesMatch(term, {
                    setActiveTab,
                    panelTextarea: panelTa,
                    isClientNotesPanelOpen:
                        typeof isClientNotesWindowOpen === 'function'
                            ? isClientNotesWindowOpen
                            : undefined,
                });
                if (!jumped && typeof showNotification === 'function' && term.trim() !== '') {
                    showNotification(
                        'Не удалось найти выделенный фрагмент в поле «Информация по обращению».',
                        'info',
                    );
                }
                break;
            }
            case 'section_link':
                if (result.section && setActiveTab) {
                    setActiveTab(result.section, false, NAV_FROM_SEARCH);
                }
                break;
            case 'bookmarkFolder':
                if (setActiveTab) await setActiveTab('bookmarks', false, NAV_FROM_SEARCH);
                await tryScrollAndHighlight(
                    'bookmarks',
                    `.folder-item[data-folder-id="${result.id}"]`,
                    result.highlightTerm || result.title,
                );
                break;
            case 'blacklistedClient':
                if (setActiveTab) await setActiveTab('blacklistedClients', false, NAV_FROM_SEARCH);
                await tryScrollAndHighlight(
                    'blacklistedClients',
                    `tr[data-entry-id="${result.id}"]`,
                    result.highlightTerm || result.title,
                );
                break;
            case 'pdfAttachment': {
                const pid = result.parentId;
                const fname = result.title || '';
                const flashPdfRow = () =>
                    setTimeout(() => {
                        const rows = document.querySelectorAll('.pdf-attachments-section li');
                        for (const li of rows) {
                            if ((li.textContent || '').includes(fname)) {
                                li.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                highlightElement?.(li, fname);
                                break;
                            }
                        }
                    }, 450);
                if (result.parentType === 'bookmark') {
                    const rec = await getFromIndexedDB('bookmarks', parseInt(pid, 10));
                    if (!rec) {
                        showNotification?.('Закладка с этим PDF не найдена.', 'warning');
                        break;
                    }
                    if (typeof showBookmarkDetailModal === 'function')
                        await showBookmarkDetailModal(parseInt(pid, 10));
                    flashPdfRow();
                } else if (result.parentType === 'reglament') {
                    if (typeof showReglamentDetail === 'function')
                        await showReglamentDetail(parseInt(pid, 10));
                    flashPdfRow();
                } else {
                    const ok = await openAppLinkTarget(
                        { type: pid === 'main' ? 'main' : 'algorithm', id: pid },
                        { label: fname },
                    );
                    if (ok !== false) flashPdfRow();
                }
                break;
            }
            case 'reminder': {
                if (setActiveTab) await setActiveTab('reminders', false, NAV_FROM_SEARCH);
                try {
                    const { focusReminder } = await import('./context-reminders.js');
                    const ok = await focusReminder(result.id);
                    if (!ok && showNotification) {
                        showNotification(
                            'Напоминание не найдено — возможно, оно удалено.',
                            'warning',
                        );
                    }
                } catch (e) {
                    console.warn('[search] переход к напоминанию не удался:', e);
                }
                break;
            }
            case 'clientAnalyticsRecord': {
                if (setActiveTab) await setActiveTab('clientAnalytics', false, NAV_FROM_SEARCH);
                const rid = parseInt(result.id, 10);
                const rec = await getFromIndexedDB('clientAnalyticsRecords', rid);
                const innKey = rec ? normalizeInnForBlacklistLookup(rec.inn) : '';
                if (innKey) {
                    await tryScrollAndHighlight(
                        'clientAnalytics',
                        `.client-analytics-card[data-inn-key="${innKey}"]`,
                        result.highlightTerm || result.title,
                    );
                    if (typeof showClientAnalyticsInnHistoryModal === 'function') {
                        await showClientAnalyticsInnHistoryModal(innKey);
                    }
                } else {
                    await tryScrollAndHighlight(
                        'clientAnalytics',
                        `.client-analytics-card[data-id="${result.id}"]`,
                        result.highlightTerm || result.title,
                    );
                    if (typeof showClientAnalyticsDetailModal === 'function') {
                        await showClientAnalyticsDetailModal(rid);
                    }
                }
                break;
            }
            case 'preference':
                if (result.section && setActiveTab)
                    await setActiveTab(result.section, false, NAV_FROM_SEARCH);
                break;
            case 'uiSetting':
                if (setActiveTab) await setActiveTab('uiSettingsControl', false, NAV_FROM_SEARCH);
                break;
            case 'section_fallback':
                if (result.section && setActiveTab)
                    await setActiveTab(result.section, false, NAV_FROM_SEARCH);
                if (result.section && result.id) {
                    await tryScrollAndHighlight(
                        result.section,
                        `[data-id="${result.id}"]`,
                        result.highlightTerm || result.title,
                    );
                }
                break;
            default:
                if (result.section) {
                    await tryScrollAndHighlight(
                        result.section,
                        `[data-id="${result.id}"]`,
                        result.highlightTerm || result.title,
                    );
                } else if (showNotification && effectiveType !== 'unknown') {
                    showNotification(
                        `Действие для типа "${effectiveType}" не определено.`,
                        'warning',
                    );
                } else if (showNotification) {
                    showNotification('Переход для этого результата не поддерживается.', 'warning');
                }
        }
    } catch (error) {
        console.error('Ошибка при обработке клика по результату поиска:', error);
        if (showNotification) {
            showNotification('Произошла ошибка при переходе к результату.', 'error');
        }
    }
}

/**
 * Переход по внутренней ссылке приложения (см. features/app-links.js).
 * Алгоритм, закладка и регламент открываются сразу в своём окне — без смены раздела под ним,
 * чтобы не терять контекст. Остальные объекты — тем же путём, что и результат поиска.
 * Если объекта уже нет, пользователь видит понятное сообщение, а не пустое окно.
 *
 * @param {{type:string, section?:string|null, id?:string|null, stepIndex?:number}} ref
 * @param {{label?: string}} [opts]
 * @returns {Promise<boolean>} true — переход выполнен
 */
export async function openAppLinkTarget(ref, opts = {}) {
    if (!ref || typeof ref.type !== 'string') return false;
    const notFound = () => {
        showNotification?.(
            'Объект по ссылке не найден: возможно, его удалили. Отредактируйте ссылку.',
            'warning',
        );
        return false;
    };
    const algos = algorithms || (typeof window !== 'undefined' ? window.algorithms : null);
    try {
        if (ref.type === 'main' || ref.type === 'algorithm') {
            const isMain = ref.type === 'main' || ref.id === 'main';
            const step = Number.isInteger(ref.stepIndex) ? ref.stepIndex : null;
            if (!(isMain && step !== null)) {
                let section = isMain ? 'main' : ref.section;
                let data = isMain
                    ? algos?.main
                    : algos?.[ref.section]?.find?.((a) => String(a?.id) === String(ref.id));
                if (!data && !isMain && algos) {
                    for (const [sec, list] of Object.entries(algos)) {
                        if (!Array.isArray(list)) continue;
                        const found = list.find((a) => String(a?.id) === String(ref.id));
                        if (found) {
                            data = found;
                            section = sec;
                            break;
                        }
                    }
                }
                if (!data) return notFound();
                if (typeof showAlgorithmDetail === 'function') {
                    await showAlgorithmDetail(data, section);
                    if (step !== null) {
                        setTimeout(() => {
                            const stepEl = document.querySelector(
                                `#algorithmSteps [data-step-index="${step}"]`,
                            );
                            if (stepEl) {
                                stepEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                highlightElement?.(stepEl, opts.label || '');
                            }
                        }, 260);
                    }
                    return true;
                }
            }
        } else if (ref.type === 'bookmark' || ref.type === 'bookmark_note') {
            const id = parseInt(ref.id, 10);
            const rec = Number.isFinite(id) ? await getFromIndexedDB('bookmarks', id) : null;
            if (!rec) return notFound();
            if (typeof showBookmarkDetailModal === 'function') {
                await showBookmarkDetailModal(id);
                return true;
            }
        } else if (ref.type === 'reglament') {
            const id = parseInt(ref.id, 10);
            const rec = Number.isFinite(id) ? await getFromIndexedDB('reglaments', id) : null;
            if (!rec) return notFound();
            if (typeof showReglamentDetail === 'function') {
                await showReglamentDetail(id);
                return true;
            }
        } else if (ref.type === 'bookmarkFolder' || ref.type === 'blacklistedClient') {
            const store = ref.type === 'bookmarkFolder' ? 'bookmarkFolders' : 'blacklistedClients';
            const id = parseInt(ref.id, 10);
            const rec = Number.isFinite(id) ? await getFromIndexedDB(store, id) : null;
            if (!rec) return notFound();
        } else if (ref.type === 'extLink' || ref.type === 'link') {
            const store = ref.type === 'extLink' ? 'extLinks' : 'links';
            const id = parseInt(ref.id, 10);
            const rec = Number.isFinite(id) ? await getFromIndexedDB(store, id) : null;
            if (!rec) return notFound();
        }
    } catch (err) {
        console.warn('[openAppLinkTarget] прямое открытие не удалось, переход как из поиска:', err);
    }
    await handleSearchResultClick({
        ...ref,
        id: ref.id ?? undefined,
        title: opts.label || '',
        highlightTerm: opts.label || '',
        fromAppLink: true,
    });
    return true;
}

// ============================================================================
// ИНИЦИАЛИЗАЦИЯ ПОИСКОВОЙ СИСТЕМЫ
// ============================================================================

/**
 * Инициализирует поисковую систему
 */
export function initSearchSystem() {
    window.__copilotSearchStartup?.initialize();
    const searchInput = document.getElementById('searchInput');
    const searchResultsContainer = document.getElementById('searchResults');
    const clearSearchBtn = document.getElementById('clearSearchInputBtn');
    const toggleAdvancedSearchBtn = document.getElementById('toggleAdvancedSearch');
    const advancedSearchOptions = document.getElementById('advancedSearchOptions');
    const searchFieldFilters = document.querySelectorAll('.search-field-filter');

    if (!searchInput) {
        console.error(
            '[initSearchSystem] Search input #searchInput not found. Search system not fully initialized.',
        );
        return;
    }
    if (!searchResultsContainer) {
        console.warn(
            '[initSearchSystem] Search results container #searchResults not found. Results display might be affected.',
        );
    }

    // Пауза после последней клавиши до запуска поиска. Было 300 мс; после того как запрос
    // перестал заново собирать корпус и обходить документ, 200 мс хватает и отклик быстрее.
    const SEARCH_INPUT_DEBOUNCE_MS = 200;
    const debouncedSearchHandler = debounce
        ? debounce(async () => {
              try {
                  if (!searchInput) {
                      return;
                  }

                  const searchQueryValue = sanitizeQuery(searchInput.value);

                  console.log(
                      `[initSearchSystem] Executing search for query: "${searchQueryValue}"`,
                  );

                  if (searchQueryValue.length >= 1) {
                      await performSearch(searchQueryValue);
                  } else if (searchResultsContainer) {
                      searchResultsContainer.innerHTML = '';
                      searchResultsContainer.classList.add('hidden');
                  }
              } catch (error) {
                  console.error('[initSearchSystem] Ошибка при выполнении поиска:', error);
                  if (searchResultsContainer) {
                      searchResultsContainer.innerHTML =
                          '<div class="p-3 text-center text-red-500">Ошибка при поиске.</div>';
                      searchResultsContainer.classList.remove('hidden');
                  }
              }
          }, SEARCH_INPUT_DEBOUNCE_MS)
        : async () => {
              const searchQueryValue = sanitizeQuery(searchInput.value);
              if (searchQueryValue.length >= 1) {
                  await performSearch(searchQueryValue);
              }
          };

    const handleInput = () => {
        debouncedSearchHandler();
        if (clearSearchBtn) {
            clearSearchBtn.classList.toggle('hidden', searchInput.value.length === 0);
        }
    };

    const handleClickOutside = (event) => {
        const target = event.target;
        const isClickOnToggle =
            toggleAdvancedSearchBtn &&
            (target === toggleAdvancedSearchBtn || toggleAdvancedSearchBtn.contains(target));
        const isClickInsideAdvancedPanel =
            advancedSearchOptions && advancedSearchOptions.contains(target);
        const isClickInsideFilters = Array.from(searchFieldFilters).some(
            (filter) => filter.contains(target) || filter.closest?.('label')?.contains(target),
        );

        if (
            searchResultsContainer &&
            !searchResultsContainer.classList.contains('hidden') &&
            searchInput
        ) {
            const isClickInsideSearchInput = searchInput.contains(target);
            const isClickInsideSearchResults = searchResultsContainer.contains(target);
            const keepResultsOpen =
                isClickInsideSearchInput ||
                isClickInsideSearchResults ||
                isClickInsideFilters ||
                isClickOnToggle ||
                isClickInsideAdvancedPanel;
            if (!keepResultsOpen) {
                searchResultsContainer.classList.add('hidden');
            }
        }

        if (
            advancedSearchOptions &&
            toggleAdvancedSearchBtn &&
            !advancedSearchOptions.classList.contains('hidden')
        ) {
            if (!isClickInsideAdvancedPanel && !isClickOnToggle) {
                advancedSearchOptions.classList.add('hidden');
                toggleAdvancedSearchBtn.setAttribute('aria-expanded', 'false');
            }
        }
    };

    const handleClearSearch = () => {
        if (searchInput) {
            searchInput.value = '';
            searchInput.focus();
        }
        if (searchResultsContainer) {
            searchResultsContainer.innerHTML = '';
            searchResultsContainer.classList.add('hidden');
        }
        if (clearSearchBtn) {
            clearSearchBtn.classList.add('hidden');
        }
    };

    // Открытая панель параметров стоит под строкой поиска; выпадающие результаты
    // опускаем под неё, чтобы смена фильтров была видна сразу, а панель не перекрывалась.
    const syncResultsBelowPanel = () => {
        if (!searchResultsContainer || !advancedSearchOptions) return;
        const anchor = searchResultsContainer.parentElement;
        if (advancedSearchOptions.classList.contains('hidden') || !anchor) {
            searchResultsContainer.style.top = '';
            return;
        }
        const offset =
            advancedSearchOptions.getBoundingClientRect().bottom -
            anchor.getBoundingClientRect().top +
            4;
        searchResultsContainer.style.top = `${Math.max(0, Math.round(offset))}px`;
    };
    if (toggleAdvancedSearchBtn && advancedSearchOptions) {
        toggleAdvancedSearchBtn.addEventListener('click', () => {
            const isHidden = advancedSearchOptions.classList.toggle('hidden');
            toggleAdvancedSearchBtn.setAttribute('aria-expanded', String(!isHidden));
            syncResultsBelowPanel();
        });
        new MutationObserver(syncResultsBelowPanel).observe(advancedSearchOptions, {
            attributes: true,
            attributeFilter: ['class'],
        });
        window.addEventListener('resize', syncResultsBelowPanel, { passive: true });
    }

    // ---- Параметры поиска: поля, разделы, точная фраза (запоминаются между сессиями)
    const sourceFilters = document.querySelectorAll('.search-source-filter');
    const exactPhraseBox = document.getElementById('searchExactPhrase');
    const applySettingsToPanel = (settings) => {
        searchFieldFilters.forEach((cb) => {
            cb.checked = !settings.fields || settings.fields.includes(cb.value);
        });
        sourceFilters.forEach((cb) => {
            cb.checked = settings.sources.includes(cb.value);
        });
        if (exactPhraseBox) exactPhraseBox.checked = settings.exactPhrase;
        toggleAdvancedSearchBtn?.classList.toggle(
            'search-scope-customized',
            isSearchScopeCustomized(settings),
        );
    };
    const readSettingsFromPanel = () => {
        const fields = [...searchFieldFilters].filter((cb) => cb.checked).map((cb) => cb.value);
        const sources = [...sourceFilters].filter((cb) => cb.checked).map((cb) => cb.value);
        return {
            fields: fields.length && fields.length < searchFieldFilters.length ? fields : null,
            sources: sources.length ? sources : [...SEARCH_SOURCE_KEYS],
            exactPhrase: !!exactPhraseBox?.checked,
        };
    };
    const rerunSearch = () => {
        if (searchInput && sanitizeQuery(searchInput.value).length >= 1) {
            debouncedSearchHandler();
        }
    };
    const commitSettings = (settings) => {
        searchScopeSettings = settings;
        saveSearchScopeSettings(settings);
        applySettingsToPanel(settings);
        rerunSearch();
    };
    applySettingsToPanel(getSearchScopeSettings());
    onSettingRestored(SEARCH_SCOPE_KEY, () => {
        searchScopeSettings = loadSearchScopeSettings();
        applySettingsToPanel(searchScopeSettings);
    });
    [...searchFieldFilters, ...sourceFilters, exactPhraseBox].filter(Boolean).forEach((cb) => {
        cb.addEventListener('change', () => {
            // Последний флажок в группе снять нельзя: пустой выбор = «ничего не искать».
            const group = cb.classList.contains('search-source-filter')
                ? sourceFilters
                : cb.classList.contains('search-field-filter')
                  ? searchFieldFilters
                  : null;
            if (group && ![...group].some((x) => x.checked)) cb.checked = true;
            commitSettings(readSettingsFromPanel());
        });
    });
    const resetScope = () => commitSettings(defaultSearchScopeSettings());
    document.getElementById('searchScopeReset')?.addEventListener('click', resetScope);
    searchResultsContainer?.addEventListener('click', (event) => {
        if (!event.target?.closest?.('[data-search-scope-reset]')) return;
        event.preventDefault();
        resetScope();
        searchInput?.focus();
    });

    searchInput.addEventListener('input', handleInput);
    attachSearchResultsKeyboard(searchInput, searchResultsContainer);
    // Строка поиска и выдача — одной ширины: строка расширяется, пока выдача открыта.
    attachSearchExpand(searchInput.closest('.header-search-wrap'), searchResultsContainer);
    attachSearchHistory(searchInput, searchResultsContainer);

    searchInput.addEventListener('keydown', async (event) => {
        if (event.key !== 'Enter') return;
        if (event.isComposing || event.keyCode === 229) return;
        const rawInn = searchInput.value.replace(/\D/g, '');
        if (!/^\d{10}$|^\d{12}$/.test(rawInn)) return;
        const notesBlob = getNotesSourceForInnSearch();
        if (!findFirstWholeInnOccurrence(notesBlob, rawInn)) return;
        event.preventDefault();
        if (searchResultsContainer) {
            searchResultsContainer.innerHTML = '';
            searchResultsContainer.classList.add('hidden');
        }
        const panelTa =
            typeof isClientNotesWindowOpen === 'function' &&
            isClientNotesWindowOpen() &&
            typeof getClientNotesPanelTextarea === 'function'
                ? getClientNotesPanelTextarea()
                : null;
        await navigateMainTabToAppealNotesMatch(rawInn, {
            setActiveTab,
            panelTextarea: panelTa,
            isClientNotesPanelOpen:
                typeof isClientNotesWindowOpen === 'function' ? isClientNotesWindowOpen : undefined,
        });
    });

    document.addEventListener('click', handleClickOutside);

    if (clearSearchBtn) {
        clearSearchBtn.addEventListener('click', handleClearSearch);
        if (searchInput) {
            clearSearchBtn.classList.toggle('hidden', searchInput.value.length === 0);
        } else {
            clearSearchBtn.classList.add('hidden');
        }
    }

    // Ctrl/Cmd+K обрабатывает палитра команд (hotkeys-handler.js); фокус в поиск — Alt+F.

    console.log(
        '[initSearchSystem] Search system initialized (v5.2 - query variable fix verified, Esc handler removed).',
    );
}

// ============================================================================
// МЕТРИКИ И АНАЛИТИКА
// ============================================================================

/**
 * Отслеживает метрики поиска
 */
function trackSearchMetrics(query, resultsCount, executionTime, context) {
    const metrics = {
        query: query,
        resultsCount: resultsCount,
        executionTime: Math.round(executionTime),
        context: context,
        timestamp: new Date().toISOString(),
    };

    console.log('[Search Metrics]', metrics);

    const saved = readJsonSetting('searchMetrics');
    const searchHistory = Array.isArray(saved) ? saved : [];
    searchHistory.push(metrics);
    if (searchHistory.length > 1000) searchHistory.splice(0, 100);
    writeJsonSetting('searchMetrics', searchHistory);
}

// ============================================================================
// УТИЛИТЫ
// ============================================================================

/**
 * Синонимы для расширения поиска
 */
const synonyms = {
    сэдо: ['пвсо', 'сфр', 'фсс'],
    элн: ['электронный листок', 'больничный'],
    уведомление: ['извещение', 'сообщение'],
};

/**
 * Расширяет запрос синонимами
 */
export function expandQueryWithSynonyms(query) {
    const words = query.toLowerCase().split(/\s+/);
    const expanded = new Set(words);

    words.forEach((word) => {
        if (synonyms[word]) {
            synonyms[word].forEach((syn) => expanded.add(syn));
        }

        for (const [key, syns] of Object.entries(synonyms)) {
            if (syns.includes(word)) {
                expanded.add(key);
            }
        }
    });
    return Array.from(expanded);
}

/**
 * Поиск с регулярным выражением.
 * regexStr может быть в формате "/pattern/" (тогда используется slice(1,-1)) или сырая строка (экранируется для RegExp).
 */
/*
 * Тексты записей для поиска по шаблону: getTextForItem вычищает HTML каждой записи, и раньше это
 * делалось заново при каждом запросе без результатов (по всем закладкам, регламентам, ссылкам).
 * Кэш по хранилищу живёт, пока не изменилась версия хранилища или индекс поиска.
 * @type {Map<string, {ver: number, rows: Array<{item: any, texts: string[]}>}>}
 */
const regexTextCache = new Map();

function invalidateSearchTextCaches() {
    invalidateGlobalSemanticCorpus();
    regexTextCache.clear();
}

if (typeof document !== 'undefined') {
    document.addEventListener('copilot1co:remote-store-write', () => invalidateSearchTextCaches());
}

async function regexRowsForStore(storeName) {
    const ver = getStoreVersion(storeName);
    const hit = regexTextCache.get(storeName);
    if (hit && hit.ver === ver) return hit.rows;
    const rows = [];
    if (storeName === 'algorithms') {
        const algoContainer = await getFromIndexedDB('algorithms', 'all');
        const data = algoContainer?.data;
        if (data) {
            if (data.main) {
                rows.push({
                    item: data.main,
                    texts: Object.values(getTextForItem('algorithms', data.main)),
                });
            }
            for (const sectionKey of Object.keys(data)) {
                if (sectionKey === 'main' || !Array.isArray(data[sectionKey])) continue;
                for (const algo of data[sectionKey]) {
                    if (!algo || algo.id == null) continue;
                    rows.push({ item: algo, texts: Object.values(getTextForItem('algorithms', algo)) });
                }
            }
        }
    } else {
        const items = (await getAllFromIndexedDB(storeName)) || [];
        for (const item of items) {
            rows.push({ item, texts: Object.values(getTextForItem(storeName, item)) });
        }
    }
    regexTextCache.set(storeName, { ver, rows });
    return rows;
}

export async function searchWithRegex(regexStr) {
    const isWrapped =
        typeof regexStr === 'string' &&
        regexStr.startsWith('/') &&
        regexStr.endsWith('/') &&
        regexStr.length >= 2;
    const pattern = isWrapped
        ? regexStr.slice(1, -1)
        : String(regexStr).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(pattern, 'i');
    const results = [];
    const stores = ['algorithms', 'links', 'bookmarks', 'reglaments', 'extLinks'];

    for (const storeName of stores) {
        const rows = await regexRowsForStore(storeName);
        for (const { item, texts } of rows) {
            if (texts.some((text) => regex.test(text))) {
                results.push({ ...item, originalType: storeName, matchType: 'regex' });
            }
        }
    }
    return results;
}

/**
 * Отладочная функция проверки индекса
 */
export async function debug_checkIndex(token) {
    if (!State.db) {
        console.log('DB not ready');
        return;
    }
    if (!token || typeof token !== 'string') {
        console.log('Please provide a token (string) to check.');
        return;
    }
    const normalizedToken = token.toLowerCase().replace(/ё/g, 'е');
    console.log(`Checking index for token: "${normalizedToken}"`);
    try {
        const transaction = State.db.transaction(['searchIndex'], 'readonly');
        const store = transaction.objectStore('searchIndex');
        const request = store.get(normalizedToken);

        await new Promise((resolve, reject) => {
            request.onerror = (e) => {
                console.error('Error getting token:', e.target.error);
                reject(e.target.error);
            };
            request.onsuccess = (e) => {
                const result = e.target.result;
                if (result) {
                    console.log(
                        `Found entry for token "${normalizedToken}":`,
                        JSON.parse(JSON.stringify(result)),
                    );
                    console.log(
                        `  References (${result.refs?.length || 0}):`,
                        JSON.parse(JSON.stringify(result.refs)),
                    );
                } else {
                    console.log(`Token "${normalizedToken}" NOT found in index.`);
                }
                resolve();
            };
        });
    } catch (error) {
        console.error('Error checking index:', error);
    }
}

console.log('[Search Module] Модуль поисковой системы загружен.');
