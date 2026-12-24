'use strict';

/**
 * Параметры глобального поиска поверх индекса: где искать (разделы), точная фраза,
 * исключение слов. Чистые функции + чтение/сохранение настроек панели «Параметры поиска».
 *
 * Синтаксис в строке поиска:
 *   "договор аренды"  — точная фраза (слова подряд);
 *   -архив            — исключить результаты, где есть слово «архив».
 */

import { localStore } from '../services/settings-store.js';

/** Группы источников (разделов) и типы результатов, которые в них входят. */
export const SEARCH_SOURCE_GROUPS = Object.freeze({
    algorithms: ['main', 'algorithm'],
    bookmarks: ['bookmark', 'bookmark_note', 'bookmarkFolder'],
    reglaments: ['reglament'],
    links: ['link', 'extLink', 'extLinkCategory'],
    files: ['pdfAttachment'],
    reminders: ['reminder'],
});

export const SEARCH_SOURCE_KEYS = Object.freeze([...Object.keys(SEARCH_SOURCE_GROUPS), 'other']);

const TYPE_TO_GROUP = new Map(
    Object.entries(SEARCH_SOURCE_GROUPS).flatMap(([g, types]) => types.map((t) => [t, g])),
);

/** Группа результата: известный тип → его раздел; всё остальное (шаблоны, справочники) — «other». */
export function sourceGroupOf(result) {
    return TYPE_TO_GROUP.get(result?.type) || 'other';
}

const norm = (s) =>
    String(s || '')
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/[\s ]+/g, ' ')
        .trim();

/**
 * Разбирает операторы запроса.
 * @param {string} query
 * @returns {{ text: string, phrases: string[], exclude: string[] }}
 *   text — запрос без операторов (кавычки сняты, слова фраз сохранены для поиска по индексу).
 */
export function parseSearchOperators(query) {
    const raw = typeof query === 'string' ? query : '';
    const phrases = [];
    const exclude = [];
    let rest = raw.replace(/["«“„]([^"»”]{2,})["»”]/g, (_, p) => {
        const phrase = norm(p);
        if (phrase) phrases.push(phrase);
        return ` ${p} `;
    });
    // «-слово» только в начале слова и перед буквой: коды вида 1-2, ПВСО-12 не трогаем.
    rest = rest.replace(/(^|\s)-([\p{L}][\p{L}\p{N}_-]*)/gu, (_, sp, w) => {
        const word = norm(w);
        if (word.length >= 2) exclude.push(word);
        return sp;
    });
    const text = rest
        .replace(/["«»“”„]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return { text, phrases, exclude };
}

/** Текст результата, по которому проверяются фразы и исключения. */
export function resultHaystack(result) {
    if (!result || typeof result !== 'object') return '';
    const parts = [];
    for (const [k, v] of Object.entries(result)) {
        if (typeof v === 'string' && v && !/^(id|type|section|key|highlightTerm)$/.test(k))
            parts.push(v);
    }
    return norm(parts.join(' '));
}

/** Есть ли слово в тексте как начало слова (исключение «архив» убирает и «архивный»). */
function hasWordPrefix(hay, word) {
    let i = hay.indexOf(word);
    while (i !== -1) {
        if (i === 0 || !/[\p{L}\p{N}]/u.test(hay[i - 1])) return true;
        i = hay.indexOf(word, i + 1);
    }
    return false;
}

/**
 * Применяет параметры к уже ранжированным результатам (порядок сохраняется).
 * Ссылки на разделы приложения (section_link) не отфильтровываются по разделам —
 * это навигация, а не содержимое.
 * @param {object[]} results
 * @param {{ sources?: Set<string>|null, phrases?: string[], exclude?: string[] }} scope
 */
export function applySearchScope(results, scope = {}) {
    if (!Array.isArray(results)) return [];
    const { sources = null, phrases = [], exclude = [] } = scope;
    const limitSources = sources instanceof Set && sources.size < SEARCH_SOURCE_KEYS.length;
    if (!limitSources && !phrases.length && !exclude.length) return results;
    return results.filter((r) => {
        if (r?.type === 'section_link') return !phrases.length && !exclude.length;
        if (limitSources && !sources.has(sourceGroupOf(r))) return false;
        if (!phrases.length && !exclude.length) return true;
        const hay = resultHaystack(r);
        if (phrases.some((p) => !hay.includes(p))) return false;
        if (exclude.some((w) => hasWordPrefix(hay, w))) return false;
        return true;
    });
}

// ---------------------------------------------------------------- настройки панели

export const SEARCH_SCOPE_KEY = 'copilotSearchScopeV1';

/** Настройки по умолчанию: все разделы, без точной фразы. */
export function defaultSearchScopeSettings() {
    return { sources: [...SEARCH_SOURCE_KEYS], exactPhrase: false, fields: null };
}

export function loadSearchScopeSettings(storage = localStore()) {
    try {
        const parsed = JSON.parse(storage?.getItem(SEARCH_SCOPE_KEY) || 'null');
        if (!parsed || typeof parsed !== 'object') return defaultSearchScopeSettings();
        const sources = Array.isArray(parsed.sources)
            ? parsed.sources.filter((s) => SEARCH_SOURCE_KEYS.includes(s))
            : [...SEARCH_SOURCE_KEYS];
        return {
            sources: sources.length ? sources : [...SEARCH_SOURCE_KEYS],
            exactPhrase: parsed.exactPhrase === true,
            fields: Array.isArray(parsed.fields) ? parsed.fields.map(String) : null,
        };
    } catch {
        return defaultSearchScopeSettings();
    }
}

export function saveSearchScopeSettings(settings, storage = localStore()) {
    try {
        storage?.setItem(SEARCH_SCOPE_KEY, JSON.stringify(settings));
    } catch {
        /* приватный режим / квота — настройки просто не запомнятся */
    }
}

/** Отличаются ли настройки от стандартных (для индикатора на кнопке «Параметры»). */
export function isSearchScopeCustomized(settings) {
    if (!settings) return false;
    const allSources = settings.sources?.length === SEARCH_SOURCE_KEYS.length;
    return !allSources || settings.exactPhrase === true || Array.isArray(settings.fields);
}

/**
 * Собирает итоговые параметры для запроса: настройки панели + операторы в строке.
 * В режиме «Точная фраза» весь запрос (без операторов) считается фразой.
 */
export function resolveSearchScope(query, settings = defaultSearchScopeSettings()) {
    const ops = parseSearchOperators(query);
    const phrases = [...ops.phrases];
    if (settings.exactPhrase && ops.text && /\s/.test(ops.text) && !phrases.length)
        phrases.push(norm(ops.text));
    return {
        text: ops.text,
        phrases,
        exclude: ops.exclude,
        sources: new Set(settings.sources || SEARCH_SOURCE_KEYS),
    };
}
