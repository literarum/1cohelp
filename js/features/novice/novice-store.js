'use strict';

/**
 * Данные режима новичка в хранилище preferences (без новой схемы БД; попадают в резервную копию):
 *  • «noviceDialogs» — выученные переписки: пары «клиент → оператор» и ответы оператора
 *    (уже без личных данных), список загруженных источников;
 *  • «noviceLearning» — обратная связь: какие материалы помогли по теме, какие темы
 *    подтвердились (априорные частоты диагностики).
 */

import { getFromIndexedDB, saveToIndexedDB } from '../../db/indexeddb.js';

export const DIALOGS_ID = 'noviceDialogs';
export const LEARNING_ID = 'noviceLearning';
const MAX_PAIRS = 20000;
const MAX_REPLIES = 30000;

export function emptyDialogs() {
    return { id: DIALOGS_ID, version: 1, sources: [], pairs: [], replies: [] };
}

export function emptyLearning() {
    return { id: LEARNING_ID, version: 1, topics: {}, helpful: {}, updatedAt: null };
}

export async function loadDialogs() {
    try {
        const row = await getFromIndexedDB('preferences', DIALOGS_ID);
        if (row && Array.isArray(row.pairs)) return { ...emptyDialogs(), ...row };
    } catch {
        /* нет данных */
    }
    return emptyDialogs();
}

/**
 * Добавить выученный корпус (новые пары — в начало, общий объём ограничен).
 * @param {{pairs:Array, replies:string[], stats:object}} corpus
 * @param {{name:string, operator:string}} source
 */
export async function appendDialogs(corpus, source) {
    const cur = await loadDialogs();
    const seenPairs = new Set(cur.pairs.map((p) => `${p.q}\u0001${p.a}`));
    const pairs = corpus.pairs.filter((p) => {
        const key = `${p.q}\u0001${p.a}`;
        if (seenPairs.has(key)) return false;
        seenPairs.add(key);
        return true;
    });
    const seenReplies = new Set(cur.replies);
    const replies = corpus.replies.filter((r) => {
        if (seenReplies.has(r)) return false;
        seenReplies.add(r);
        return true;
    });
    const next = {
        ...cur,
        pairs: [...pairs, ...cur.pairs].slice(0, MAX_PAIRS),
        replies: [...replies, ...cur.replies].slice(0, MAX_REPLIES),
        sources: [
            {
                name: String(source.name || 'Переписка').slice(0, 120),
                importedAt: new Date().toISOString(),
                chats: corpus.stats.chats,
                pairs: pairs.length,
                replies: replies.length,
            },
            ...cur.sources,
        ].slice(0, 200),
        updatedAt: new Date().toISOString(),
    };
    await saveToIndexedDB('preferences', next);
    return next;
}

export async function clearDialogs() {
    await saveToIndexedDB('preferences', {
        ...emptyDialogs(),
        updatedAt: new Date().toISOString(),
    });
}

export async function loadLearning() {
    try {
        const row = await getFromIndexedDB('preferences', LEARNING_ID);
        if (row && typeof row === 'object') return { ...emptyLearning(), ...row };
    } catch {
        /* нет данных */
    }
    return emptyLearning();
}

let pending = null;
let learningCache = null;

/** Изменение обучения с отложенной записью (частые клики не пишут в БД каждый раз). */
export async function updateLearning(mutate) {
    learningCache ||= await loadLearning();
    mutate(learningCache);
    learningCache.updatedAt = new Date().toISOString();
    clearTimeout(pending);
    pending = setTimeout(() => {
        saveToIndexedDB('preferences', learningCache).catch((e) =>
            console.warn('[novice] не удалось сохранить обучение:', e),
        );
    }, 600);
    return learningCache;
}

/** Материал помог (или нет) по теме: влияет на порядок подсказок. */
export function markHelpful(topicId, docKey, delta = 1) {
    return updateLearning((l) => {
        const k = `${topicId || '_'}|${docKey}`;
        l.helpful[k] = Math.max(-5, Math.min(50, (l.helpful[k] || 0) + delta));
    });
}

/** Тема подтвердилась по итогам обращения: учитывается как априорная частота. */
export function confirmTopic(topicId) {
    return updateLearning((l) => {
        l.topics[topicId] = (l.topics[topicId] || 0) + 1;
    });
}
