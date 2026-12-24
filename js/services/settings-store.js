'use strict';

/**
 * Движок настроек: единственный вход к памяти браузера (localStorage и sessionStorage).
 *
 * Что он берёт на себя:
 *   - чтение и запись никогда не бросают исключений: запись возвращает true или false;
 *   - если место закончилось, сначала удаляются копии, которые можно скачать заново, и запись
 *     повторяется — настройка или черновик не теряются из-за кэша;
 *   - настройки попадают в резервную копию, восстанавливаются из неё и сразу применяются;
 *   - полная очистка знает все свои записи и не трогает чужие.
 *
 * Что именно хранится и какого вида каждая запись — в settings-registry.js.
 * Большие данные и записи базы по-прежнему идут через js/db/indexeddb.js.
 */

import {
    LOCAL_ENTRIES,
    SESSION_ENTRIES,
    describeLocalKey,
    isOwnLocalKey,
} from './settings-registry.js';

export const SETTINGS_SNAPSHOT_VERSION = 1;
/** Настройка — это выбор пользователя, а не данные: больше этого размера она быть не может. */
const MAX_SETTING_CHARS = 200_000;

/** @returns {Storage|null} */
function area(name) {
    try {
        return globalThis[name] ?? null;
    } catch {
        return null; // доступ к хранилищу запрещён в настройках браузера
    }
}
/** Само хранилище или null — для функций, которым его передают параметром. */
export const localStore = () => area('localStorage');
const sessionStore = () => area('sessionStorage');

function read(storage, key) {
    try {
        return storage?.getItem(key) ?? null;
    } catch {
        return null;
    }
}

function write(storage, key, value) {
    if (!storage) return false;
    try {
        if (value === null || value === undefined) storage.removeItem(key);
        else storage.setItem(key, String(value));
        return true;
    } catch {
        return false;
    }
}

/** Все ключи хранилища на этот момент (список не меняется во время удаления). */
function keysOf(storage) {
    try {
        return Array.from({ length: storage?.length ?? 0 }, (_, i) => storage.key(i)).filter(
            (k) => k !== null,
        );
    } catch {
        return [];
    }
}

function parse(raw, fallback) {
    if (raw === null || raw === '') return fallback;
    try {
        return JSON.parse(raw) ?? fallback;
    } catch {
        return fallback;
    }
}

const warned = new Set();
function warnOnce(key, text) {
    if (warned.has(key)) return;
    warned.add(key);
    console.warn(`[settings] ${text}: ${key}`);
}

// ------------------------------------------------------------------ localStorage

/** @returns {string|null} */
export function readSetting(key) {
    return read(localStore(), key);
}

/**
 * Записать значение; null или undefined удаляет запись.
 * @returns {boolean} удалось ли
 */
export function writeSetting(key, value) {
    const storage = localStore();
    if (write(storage, key, value)) return true;
    if (storage && describeLocalKey(key)?.kind !== 'cache') {
        const cached = keysOf(storage).filter((k) => describeLocalKey(k)?.kind === 'cache');
        cached.forEach((k) => write(storage, k, null));
        if (cached.length && write(storage, key, value)) return true;
    }
    warnOnce(key, 'Не удалось сохранить, хранилище недоступно или заполнено');
    return false;
}

export function removeSetting(key) {
    return writeSetting(key, null);
}

/** Значение JSON; fallback — если записи нет или она повреждена. */
export function readJsonSetting(key, fallback = null) {
    return parse(readSetting(key), fallback);
}

export function writeJsonSetting(key, value) {
    return writeSetting(key, JSON.stringify(value));
}

/** Число или null. */
export function readNumberSetting(key) {
    const raw = readSetting(key);
    if (raw === null || raw.trim() === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
}

/** Включён ли подробный журнал (localStorage.copilotDebug = '1'). */
export function isDebugEnabled() {
    return readSetting('copilotDebug') === '1';
}

// ------------------------------------------------------------------ sessionStorage

/** @returns {string|null} */
export function readSession(key) {
    return read(sessionStore(), key);
}

/** null или undefined удаляет запись. @returns {boolean} */
export function writeSession(key, value) {
    return write(sessionStore(), key, value);
}

// ------------------------------------------------------------------ резервная копия

const listeners = new Map();

/**
 * Узнать, что настройка восстановлена из копии, и применить её без перезагрузки.
 * @returns {() => void} отписка
 */
export function onSettingRestored(key, fn) {
    if (!listeners.has(key)) listeners.set(key, new Set());
    listeners.get(key).add(fn);
    return () => listeners.get(key)?.delete(fn);
}

const backupKeys = () => Object.keys(LOCAL_ENTRIES).filter((k) => LOCAL_ENTRIES[k].kind === 'setting');

function toBackup(key) {
    const raw = readSetting(key);
    if (raw === null) return null;
    try {
        return LOCAL_ENTRIES[key].toBackup ? LOCAL_ENTRIES[key].toBackup(raw) : raw;
    } catch {
        return null; // повреждённую запись в копию не кладём
    }
}

/**
 * Настройки для резервной копии. null у ключа — «оставлено по умолчанию»: при восстановлении
 * настройка тоже вернётся к обычному значению.
 * @returns {{ version: number, items: Record<string, string|null> }}
 */
export function takeSettingsSnapshot() {
    return {
        version: SETTINGS_SNAPSHOT_VERSION,
        items: Object.fromEntries(backupKeys().map((k) => [k, toBackup(k)])),
    };
}

function isAcceptable(key, value) {
    if (value === null) return true;
    if (typeof value !== 'string' || value.length > MAX_SETTING_CHARS) return false;
    return LOCAL_ENTRIES[key].format !== 'json' || parse(value, null) !== null;
}

/**
 * Восстановить настройки из копии. Копии прежних версий блока не содержат — тогда ничего не
 * меняется. Файл мог быть исправлен вручную: незнакомые ключи и неподходящие значения
 * пропускаются, а сами значения ещё раз проверяет тот, кто их читает.
 * @param {unknown} snapshot
 * @returns {string[]} ключи, которые изменились
 */
export function restoreSettingsSnapshot(snapshot) {
    const items = snapshot?.items;
    if (!items || typeof items !== 'object' || Array.isArray(items)) return [];
    const changed = [];
    for (const key of backupKeys()) {
        if (!Object.hasOwn(items, key) || !isAcceptable(key, items[key])) continue;
        const current = readSetting(key);
        const { fromBackup } = LOCAL_ENTRIES[key];
        let next = items[key];
        if (fromBackup) {
            if (next === null) continue;
            try {
                next = fromBackup(next, current);
            } catch {
                continue;
            }
        }
        if (next !== current && writeSetting(key, next)) changed.push(key);
    }
    for (const key of changed) {
        for (const fn of listeners.get(key) || []) {
            try {
                fn();
            } catch (e) {
                console.warn(`[settings] Настройка восстановлена, но не применена: ${key}`, e);
            }
        }
    }
    return changed;
}

// ------------------------------------------------------------------ очистка

/** Удалить записи, ключ которых начинается с prefix. @returns {number} сколько удалено */
export function removeSettingsByPrefix(prefix) {
    const storage = localStore();
    return keysOf(storage).filter((k) => k.startsWith(prefix) && write(storage, k, null)).length;
}

/**
 * Удалить всё, что приложение запомнило в браузере. Записи других страниц того же адреса остаются.
 * @returns {number} сколько удалено
 */
export function clearOwnStorage() {
    const storage = localStore();
    const session = sessionStore();
    const local = keysOf(storage).filter((k) => isOwnLocalKey(k) && write(storage, k, null));
    const tab = keysOf(session).filter(
        (k) => Object.hasOwn(SESSION_ENTRIES, k) && write(session, k, null),
    );
    return local.length + tab.length;
}
