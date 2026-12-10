'use strict';

import { REMINDERS_STORE_NAME } from '../constants.js';
import { State } from '../app/state.js';
import {
    saveToIndexedDB,
    getAllFromIndexedDB,
    getFromIndexedDB,
    deleteFromIndexedDB,
} from './indexeddb.js';

/**
 * Напоминания ищутся глобальным поиском: после записи — точечное обновление индекса.
 * Импорт динамический (без цикла зависимостей db → search); сбой индекса не ломает сохранение.
 */
function reindexReminder(id, row, operation, oldRow = null) {
    import('../features/search.js')
        .then(({ updateSearchIndex }) =>
            typeof updateSearchIndex === 'function'
                ? updateSearchIndex(REMINDERS_STORE_NAME, id, row, operation, oldRow)
                : null,
        )
        .catch((e) => console.warn('[reminders] search index update failed', e));
}

/**
 * @typedef {'bookmark'|'client'|'algorithm'|'reglament'|'free'} ReminderContextType
 * @typedef {'pending'|'done'|'dismissed'} ReminderStatus
 * @typedef {'callback'|'followup'|'return_to'|'task'|'other'} ReminderIntent
 */

/**
 * @param {object} row
 * @returns {Promise<number|string|null>}
 */
export async function saveReminderRow(row) {
    if (!State.db) {
        console.error('[reminders] DB not initialized');
        return null;
    }
    const copy = { ...row };
    if (copy.id != null && copy.id !== '') {
        const id = typeof copy.id === 'string' ? parseInt(copy.id, 10) : copy.id;
        if (!Number.isNaN(id)) copy.id = id;
    } else {
        delete copy.id;
    }
    let oldRow = null;
    if (copy.id != null) {
        try {
            oldRow = (await getFromIndexedDB(REMINDERS_STORE_NAME, copy.id)) || null;
        } catch {
            oldRow = null;
        }
    }
    const savedId = await saveToIndexedDB(REMINDERS_STORE_NAME, copy);
    const finalId = copy.id != null ? copy.id : savedId;
    if (finalId != null) {
        reindexReminder(finalId, { ...copy, id: finalId }, oldRow ? 'update' : 'add', oldRow);
    }
    return savedId;
}

/**
 * @returns {Promise<Array<object>>}
 */
export async function getAllRemindersFromDB() {
    if (!State.db) return [];
    try {
        const rows = await getAllFromIndexedDB(REMINDERS_STORE_NAME);
        return Array.isArray(rows) ? rows : [];
    } catch (e) {
        console.error('[reminders] getAll failed', e);
        return [];
    }
}

/**
 * @param {number|string} id
 * @returns {Promise<boolean>}
 */
export async function deleteReminderById(id) {
    if (!State.db) return false;
    try {
        let oldRow = null;
        try {
            oldRow = (await getFromIndexedDB(REMINDERS_STORE_NAME, id)) || null;
        } catch {
            oldRow = null;
        }
        await deleteFromIndexedDB(REMINDERS_STORE_NAME, id);
        reindexReminder(id, null, 'delete', oldRow);
        return true;
    } catch (e) {
        console.error('[reminders] delete failed', e);
        return false;
    }
}
