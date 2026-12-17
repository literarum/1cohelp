'use strict';

/**
 * Обучение с подкреплением: помощник учится на том, что специалист делает с подсказками.
 *
 * Модель — контекстный бандит с бета-распределениями (как в рекомендательных системах,
 * Chapelle & Li, «An Empirical Evaluation of Thompson Sampling»). Для каждой подсказки
 * хранятся «успехи» α и «неудачи» β в двух контекстах: общий (подсказка вообще) и по теме
 * обращения (подсказка именно при этой теме). Оценка темы сжимается к общей (иерархический
 * Байес): пока отзывов по теме мало, работает общий опыт, затем — тематический.
 *
 * Сигналы:
 *  👍 — явная награда (+1 α), 👎 — явный штраф (+1 β; подсказка скрывается в этом звонке);
 *  неявные: скопировал или вставил ответ (+0.6 α), открыл материал (+0.3 α),
 *  принял исправление текста (+0.5 α), отклонил исправление (+0.7 β).
 * Опыт стареет (период полураспада 120 дней): помощник подстраивается под новые правила.
 *
 * Порядок подсказок не случайный (Thompson sampling перемешивал бы список при каждом
 * показе): используется апостериорное среднее с поправкой на неопределённость — новое,
 * ещё не оценённое, не прячется под однажды отмеченным.
 */

export const FEEDBACK_KINDS = Object.freeze({
    material: 'Материалы',
    case: 'Похожие обращения',
    reply: 'Ответы',
    phrase: 'Формулировки',
    route: 'Маршрутизация',
    tip: 'Советы',
    rule: 'Исправления текста',
    question: 'Вопросы клиенту',
});

/** Награды за сигналы: [α, β]. */
export const SIGNALS = Object.freeze({
    up: [1, 0],
    down: [0, 1],
    copy: [0.6, 0],
    insert: [0.6, 0],
    open: [0.3, 0],
    accept: [0.5, 0],
    reject: [0, 0.7],
});

const HALF_LIFE_DAYS = 120;
const DAY = 86400000;
/** Сила априорного «общего» мнения при оценке по теме (в отзывах). */
const SHRINK = 3;
/** Априорное распределение: Beta(1, 1) — ничего не известно. */
const PRIOR_A = 1;
const PRIOR_B = 1;
const MAX_KEYS = 6000;

const keyOf = (kind, ctx, item) => `${kind}|${ctx || '_'}|${item}`;

/** Отзывы с учётом старения: [α, β] на момент now. */
function decayed(row, now) {
    if (!row) return [0, 0];
    const age = Math.max(0, now - (row[2] || now)) / DAY;
    const f = Math.pow(0.5, age / HALF_LIFE_DAYS);
    return [row[0] * f, row[1] * f];
}

/**
 * Записать сигнал в learning.feedback (мутирует learning).
 * @param {{feedback?: Record<string, number[]>}} learning
 * @param {{kind:string, item:string, ctx?:string|null, signal:keyof SIGNALS, now?:number}} ev
 */
export function recordFeedback(learning, { kind, item, ctx = null, signal, now = Date.now() }) {
    const reward = SIGNALS[signal];
    if (!reward || !kind || !item) return learning;
    learning.feedback ||= {};
    const fb = learning.feedback;
    for (const c of ctx && ctx !== '_' ? ['_', ctx] : ['_']) {
        const k = keyOf(kind, c, item);
        const [a, b] = decayed(fb[k], now);
        fb[k] = [round(a + reward[0]), round(b + reward[1]), now];
    }
    prune(fb);
    return learning;
}

const round = (x) => Math.round(x * 1000) / 1000;

function prune(fb) {
    const keys = Object.keys(fb);
    if (keys.length <= MAX_KEYS) return;
    keys.sort((x, y) => (fb[x][2] || 0) - (fb[y][2] || 0));
    for (const k of keys.slice(0, keys.length - MAX_KEYS)) delete fb[k];
}

/**
 * Оценка подсказки: вероятность, что она поможет, и сколько отзывов за ней стоит.
 * @returns {{p:number, n:number, up:number, down:number}}
 */
export function feedbackStats(learning, kind, item, ctx = null, now = Date.now()) {
    const fb = learning?.feedback || {};
    const [ga, gb] = decayed(fb[keyOf(kind, '_', item)], now);
    const pg = (ga + PRIOR_A) / (ga + gb + PRIOR_A + PRIOR_B);
    if (!ctx || ctx === '_') return { p: pg, n: ga + gb, up: ga, down: gb };
    const [ta, tb] = decayed(fb[keyOf(kind, ctx, item)], now);
    const p = (ta + SHRINK * pg) / (ta + tb + SHRINK);
    return { p, n: ta + tb + (ga + gb) * 0.25, up: ta, down: tb };
}

/**
 * Поправка к баллу ранжирования (логарифм шансов, ограничен): 0 — отзывов нет.
 * Нижняя граница по неопределённости: одна случайная отметка не переворачивает порядок.
 */
export function feedbackBoost(learning, kind, item, ctx = null, now = Date.now()) {
    const { p, n } = feedbackStats(learning, kind, item, ctx, now);
    if (n < 0.05) return 0;
    const conf = n / (n + 2);
    const logit = Math.log(p / (1 - p));
    return Math.max(-2.5, Math.min(2.5, logit * conf));
}

/**
 * Подсказку специалист отверг уверенно (👎 заметно больше, чем 👍): не показывать.
 */
export function isRejected(learning, kind, item, ctx = null, now = Date.now()) {
    const { p, n } = feedbackStats(learning, kind, item, ctx, now);
    return n >= 1.5 && p < 0.3;
}

/**
 * Все уверенно отвергнутые подсказки вида kind (по общему опыту) — например, правки текста,
 * которые специалист раз за разом отменяет: «Обработать» перестаёт их делать.
 * @returns {Set<string>}
 */
export function rejectedItems(learning, kind, now = Date.now()) {
    const out = new Set();
    const prefix = `${kind}|_|`;
    for (const k of Object.keys(learning?.feedback || {}))
        if (k.startsWith(prefix)) {
            const item = k.slice(prefix.length);
            if (isRejected(learning, kind, item, null, now)) out.add(item);
        }
    return out;
}

/**
 * Подсказки, которые специалист уверенно принимает (p ≥ 0.8 при n ≥ 1.5): например, исправление
 * «возможной опечатки», которое он выбирал несколько раз, — дальше делается автоматически.
 * @returns {Set<string>}
 */
export function trustedItems(learning, kind, now = Date.now()) {
    const out = new Set();
    const prefix = `${kind}|_|`;
    for (const k of Object.keys(learning?.feedback || {}))
        if (k.startsWith(prefix)) {
            const item = k.slice(prefix.length);
            const { p, n } = feedbackStats(learning, kind, item, null, now);
            if (n >= 1.5 && p >= 0.8) out.add(item);
        }
    return out;
}

/**
 * Переранжировать список по отзывам. score(x) — исходный балл, id(x) — ключ подсказки.
 * Уверенно отвергнутые убираются; weight — насколько сильно отзывы двигают порядок.
 */
export function rerank(list, { learning, kind, ctx = null, id, score = () => 0, weight = 1 }) {
    if (!learning?.feedback || !Array.isArray(list)) return list;
    const now = Date.now();
    return list
        .map((x, i) => ({
            x,
            i,
            s: score(x, i) + weight * feedbackBoost(learning, kind, id(x), ctx, now),
        }))
        .filter(({ x }) => !isRejected(learning, kind, id(x), ctx, now))
        .sort((a, b) => b.s - a.s || a.i - b.i)
        .map(({ x }) => x);
}

/** Сводка для вкладки «Обучение»: сколько отзывов по видам, что помогает и что нет. */
export function feedbackSummary(learning, now = Date.now()) {
    const fb = learning?.feedback || {};
    const byKind = {};
    const items = [];
    for (const [k, row] of Object.entries(fb)) {
        const [kind, ctx, ...rest] = k.split('|');
        if (ctx !== '_') continue;
        const [a, b] = decayed(row, now);
        const s = (byKind[kind] ||= { up: 0, down: 0, items: 0 });
        s.up += a;
        s.down += b;
        s.items += 1;
        items.push({ kind, item: rest.join('|'), up: a, down: b });
    }
    const best = items.filter((x) => x.up >= 1).sort((x, y) => y.up - y.down - (x.up - x.down));
    const worst = items.filter((x) => x.down >= 1).sort((x, y) => y.down - y.up - (x.down - x.up));
    return { byKind, best: best.slice(0, 5), worst: worst.slice(0, 5), total: items.length };
}

/** Старые отметки «Помогло» (learning.helpful) переносятся в модель отзывов один раз. */
export function migrateHelpful(learning, now = Date.now()) {
    if (!learning || learning.feedbackMigrated) return learning;
    learning.feedback ||= {};
    for (const [k, v] of Object.entries(learning.helpful || {})) {
        const [topic, ...rest] = k.split('|');
        const item = rest.join('|');
        if (!item || !v) continue;
        const ctx = topic === '_' ? null : topic;
        for (const c of ctx ? ['_', ctx] : ['_']) {
            const key = keyOf('material', c, item);
            const [a, b] = decayed(learning.feedback[key], now);
            learning.feedback[key] = [round(a + Math.max(0, v)), round(b + Math.max(0, -v)), now];
        }
    }
    learning.feedbackMigrated = true;
    return learning;
}
