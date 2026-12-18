'use strict';

/**
 * Данные режима новичка в хранилище preferences (без новой схемы БД; попадают в резервную копию):
 *  • «noviceDialogs» — выученные переписки: пары «клиент → оператор» и ответы оператора
 *    (уже без личных данных), список загруженных источников;
 *  • «noviceLearning» — обратная связь: какие материалы помогли по теме, какие темы
 *    подтвердились (априорные частоты диагностики).
 */

import { getFromIndexedDB, saveToIndexedDB } from '../../db/indexeddb.js';
import { migrateHelpful, recordFeedback } from './novice-feedback.js';
import { recordAssoc } from './novice-assoc.js';

export const DIALOGS_ID = 'noviceDialogs';
export const LEARNING_ID = 'noviceLearning';
const MAX_PAIRS = 20000;
const MAX_REPLIES = 30000;
const MAX_TIPS = 3000;
const MAX_RULES = 300;
const MAX_BANNED = 300;

export function emptyDialogs() {
    return {
        id: DIALOGS_ID,
        version: 2,
        sources: [],
        pairs: [],
        replies: [],
        tips: [],
        rules: [],
        banned: [],
    };
}

export function emptyLearning() {
    return {
        id: LEARNING_ID,
        version: 2,
        topics: {},
        helpful: {},
        feedback: {},
        feedbackMigrated: true,
        updatedAt: null,
    };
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
 * @param {{pairs:Array, replies:string[], tips?:Array, rules?:string[], banned?:Array, stats:object}} corpus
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
    const curTips = Array.isArray(cur.tips) ? cur.tips : [];
    const seenTips = new Set(curTips.map((t) => String(t.text).slice(0, 160).toLowerCase()));
    const tips = (corpus.tips || []).filter((t) => {
        const key = String(t.text).slice(0, 160).toLowerCase();
        if (seenTips.has(key)) return false;
        seenTips.add(key);
        return true;
    });
    const curRules = Array.isArray(cur.rules) ? cur.rules : [];
    const seenRules = new Set(curRules.map((r) => r.toLowerCase()));
    const rules = (corpus.rules || []).filter((r) => {
        if (seenRules.has(r.toLowerCase())) return false;
        seenRules.add(r.toLowerCase());
        return true;
    });
    // Отметки наставника: одинаковые слова складываются.
    const banned = new Map();
    for (const b of [...(Array.isArray(cur.banned) ? cur.banned : []), ...(corpus.banned || [])]) {
        const key = String(b.phrase || '')
            .toLowerCase()
            .replace(/ё/g, 'е');
        if (!key) continue;
        const prev = banned.get(key);
        if (prev) prev.count += b.count || 1;
        else banned.set(key, { ...b, count: b.count || 1 });
    }
    const next = {
        ...cur,
        version: 2,
        pairs: [...pairs, ...cur.pairs].slice(0, MAX_PAIRS),
        replies: [...replies, ...cur.replies].slice(0, MAX_REPLIES),
        tips: [...tips, ...curTips].slice(0, MAX_TIPS),
        rules: [...rules, ...curRules].slice(0, MAX_RULES),
        banned: [...banned.values()].sort((a, b) => b.count - a.count).slice(0, MAX_BANNED),
        phones: mergePhones(cur.phones, corpus.phones),
        sources: [
            {
                name: String(source.name || 'Переписка').slice(0, 120),
                importedAt: new Date().toISOString(),
                chats: corpus.stats.chats,
                kind: corpus.stats.kind || 'clients',
                pairs: pairs.length,
                replies: replies.length,
                tips: tips.length,
                rules: rules.length,
            },
            ...cur.sources,
        ].slice(0, 200),
        updatedAt: new Date().toISOString(),
    };
    await saveToIndexedDB('preferences', next);
    return next;
}

/** Номера поддержек по маршрутам: одинаковые пары складываются, не больше 100. */
function mergePhones(a, b) {
    const m = new Map();
    for (const x of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
        if (!x?.route || !x?.phone) continue;
        const k = `${x.route}|${x.phone}`;
        const prev = m.get(k);
        if (prev) prev.n += x.n || 1;
        else m.set(k, { route: x.route, phone: x.phone, n: x.n || 1 });
    }
    return [...m.values()].sort((x, y) => y.n - x.n).slice(0, 100);
}

export async function clearDialogs() {
    await saveToIndexedDB('preferences', {
        ...emptyDialogs(),
        updatedAt: new Date().toISOString(),
    });
}

let pending = null;
let learningCache = null;

export async function loadLearning() {
    // Пока есть несохранённые изменения, источник правды — кэш (запись отложена на 600 мс).
    if (learningCache) return learningCache;
    try {
        const row = await getFromIndexedDB('preferences', LEARNING_ID);
        if (row && typeof row === 'object')
            return migrateHelpful({ ...emptyLearning(), feedbackMigrated: false, ...row });
    } catch {
        /* нет данных */
    }
    return emptyLearning();
}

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

/**
 * Материал помог (или нет) по теме: влияет на порядок подсказок (через модель отзывов).
 * query — ключевые слова обращения: материал запомнится для похожих вопросов.
 */
export function markHelpful(topicId, docKey, delta = 1, query = '') {
    const signal = delta >= 1 ? 'up' : delta > 0 ? 'open' : 'down';
    return giveFeedback({ kind: 'material', item: docKey, ctx: topicId, signal, query });
}

/**
 * Отзыв о подсказке (👍/👎 или неявный сигнал): см. novice-feedback.js.
 * @param {{kind:string, item:string, ctx?:string|null, signal:string}} ev
 */
export function giveFeedback(ev) {
    const list = Array.isArray(ev) ? ev : [ev];
    return updateLearning((l) => {
        for (const e of list) {
            recordFeedback(l, e);
            // Материал и слова обращения — ассоциация для похожих вопросов (novice-assoc.js).
            if (e.kind === 'material' && e.query) recordAssoc(l, e);
        }
    });
}

/** Забыть все отзывы (кнопка во вкладке «Обучение»). */
export function resetFeedback() {
    return updateLearning((l) => {
        l.feedback = {};
        l.helpful = {};
        l.assoc = [];
        l.dislikes = [];
        l.feedbackMigrated = true;
    });
}

/** Тема подтвердилась по итогам обращения: учитывается как априорная частота. */
export function confirmTopic(topicId) {
    return updateLearning((l) => {
        l.topics[topicId] = (l.topics[topicId] || 0) + 1;
    });
}
