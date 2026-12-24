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
 *
 * 👎 у подсказок по обращению (материалы, похожие случаи, ответы, памятки, маршруты, вопросы)
 * значит «не подходит к ЭТОМУ обращению», а не «плохая подсказка вообще»: та же статья может
 * быть точным ответом на другой вопрос той же темы. Поэтому отказ не копится в общем и
 * тематическом контексте (иначе после нескольких 👎 тема «пустела» и помощник показывал
 * случайное), а запоминается вместе со словами обращения и действует только на похожие
 * обращения — по сходству слов (relevance feedback, Rocchio 1971; Salton & Buckley, 1990).
 * В текущем звонке отвергнутое скрывается, похожее на него опускается, а на освободившиеся
 * места ищутся другие варианты (novice-knowledge.js, advise).
 */

import { signaturesCompatible } from './novice-applicability.js';
import { assocTerms } from './novice-assoc.js';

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
const MAX_KEYS = 12000;

const keyOf = (kind, ctx, item) => `${kind}|${ctx || '_'}|${item}`;

/**
 * Подсказки по обращению: отказ от них относится к обращению, а не к подсказке вообще.
 * Правила исправления текста (rule) и формулировки (phrase) от обращения не зависят —
 * их отказ по-прежнему общий.
 */
export const CONTEXTUAL_KINDS = Object.freeze(
    new Set(['material', 'case', 'reply', 'tip', 'route', 'question', 'cause']),
);
/** Сколько отказов «по обращению» хранить. */
const MAX_DISLIKES = 2000;
/** Сходство обращений: от него отказ начинает действовать, и с него — то же обращение. */
const DISLIKE_MIN_SIM = 0.4;
const DISLIKE_SAME_SIM = 0.75;
/** Отказ по обращению стареет быстрее общего опыта: правила и база меняются. */
const DISLIKE_HALF_LIFE_DAYS = 90;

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
export function recordFeedback(
    learning,
    { kind, item, ctx = null, signal, query = '', sig = null, now = Date.now() },
) {
    const reward = SIGNALS[signal];
    if (!reward || !kind || !item) return learning;
    if (CONTEXTUAL_KINDS.has(kind) && reward[1] > 0) {
        recordDislike(learning, { kind, item, query, sig, weight: reward[1], now });
        return learning;
    }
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

/**
 * Основы значимых слов обращения — «подпись» обращения для отказа. Порядок запроса
 * (keyQuery: самые редкие и значимые слова первыми) сохраняется: раньше основы сортировались
 * по алфавиту и обрезались до 24 — у длинного обращения терялись слова с конца алфавита.
 */
function signatureOf(query) {
    return [...assocTerms(query).keys()].slice(0, 24);
}

/** Сходство двух обращений: косинус множеств основ слов. */
function overlap(a, b) {
    if (!a.length || !b.length) return 0;
    // Одно слово («токен») ничего не говорит о другом, более подробном обращении.
    if (Math.min(a.length, b.length) === 1 && a.length !== b.length) return 0;
    const set = new Set(a);
    let common = 0;
    for (const x of b) if (set.has(x)) common++;
    return common / Math.sqrt(a.length * b.length);
}

/**
 * 👎 «не подходит к этому обращению»: запомнить подсказку со словами обращения.
 * Без слов (пустые заметки) запоминать нечего — подсказка скрывается только в звонке.
 */
function recordDislike(learning, { kind, item, query, sig, weight, now }) {
    const q = signatureOf(query);
    if (!q.length) return;
    const list = Array.isArray(learning.dislikes) ? learning.dislikes : [];
    const prev = list.find(
        (d) => d.k === kind && d.i === item && overlap(d.q, q) >= DISLIKE_SAME_SIM,
    );
    if (prev) {
        prev.w = round(Math.min(3, prev.w * dislikeDecay(prev.t, now) + weight));
        prev.t = now;
        if (sig) prev.c = sig;
    } else list.push({ k: kind, i: item, q, w: round(weight), t: now, ...(sig ? { c: sig } : {}) });
    if (list.length > MAX_DISLIKES) {
        list.sort((a, b) => b.t - a.t);
        list.length = MAX_DISLIKES;
    }
    learning.dislikes = list;
}

const dislikeDecay = (t, now) =>
    Math.pow(0.5, Math.max(0, now - (t || now)) / DAY / DISLIKE_HALF_LIFE_DAYS);

/**
 * Отказы, относящиеся к обращению query: «вид|ключ» → сила (0…1). Сила — сходство обращений
 * с учётом давности и числа отказов; ≥ 0.75 — по сути то же обращение.
 * @returns {Map<string, number>}
 */
export function appealDislikes(learning, query, now = Date.now(), sig = null) {
    const out = new Map();
    const list = learning?.dislikes;
    if (!Array.isArray(list) || !list.length) return out;
    const q = signatureOf(query);
    if (!q.length) return out;
    for (const d of list) {
        const sim = overlap(d.q || [], q);
        if (sim < DISLIKE_MIN_SIM) continue;
        // Похожие слова, но другое ведомство, документ, код ошибки или направление — отказ
        // относится к другому обращению и сюда не переносится.
        if (!signaturesCompatible(d.c, sig)) continue;
        const v = Math.min(1, sim * dislikeDecay(d.t, now) * Math.min(1.25, 0.75 + 0.25 * d.w));
        const key = `${d.k}|${d.i}`;
        if (v > (out.get(key) || 0)) out.set(key, round(v));
    }
    return out;
}

/** Отказ по обращению: подсказку не показывать (то же обращение) — или только опустить. */
export const dislikedHere = (v) => (v || 0) >= DISLIKE_SAME_SIM;

/** Поправка к логарифму шансов от отказа по похожему обращению (≤ 0). */
export const dislikePenalty = (v) => (v >= DISLIKE_MIN_SIM ? -3 * v : 0);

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
    // Подсказки по обращению: старые общие 👎 (до версии 4.14) не учитываются — отказ
    // относится к обращению (appealDislikes), а не к теме.
    const neg = CONTEXTUAL_KINDS.has(kind) ? 0 : 1;
    const [ga, gb0] = decayed(fb[keyOf(kind, '_', item)], now);
    const gb = gb0 * neg;
    const pg = (ga + PRIOR_A) / (ga + gb + PRIOR_A + PRIOR_B);
    if (!ctx || ctx === '_') return { p: pg, n: ga + gb, up: ga, down: gb };
    const [ta, tb0] = decayed(fb[keyOf(kind, ctx, item)], now);
    const tb = tb0 * neg;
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
 * exclude — «вид|ключ», отвергнутые в текущем звонке; dislikes — отказы по похожим
 * обращениям (appealDislikes).
 */
export function rerank(
    list,
    {
        learning,
        kind,
        ctx = null,
        id,
        score = () => 0,
        weight = 1,
        exclude = null,
        dislikes = null,
    },
) {
    if (!Array.isArray(list)) return list;
    const now = Date.now();
    return list
        .map((x, i) => {
            const d = dislikes?.get(`${kind}|${id(x)}`) || 0;
            return {
                x,
                i,
                d,
                s:
                    score(x, i) +
                    (learning?.feedback
                        ? weight * feedbackBoost(learning, kind, id(x), ctx, now)
                        : 0) +
                    dislikePenalty(d),
            };
        })
        .filter(
            ({ x, d }) =>
                !exclude?.has(`${kind}|${id(x)}`) &&
                !dislikedHere(d) &&
                !(learning?.feedback && isRejected(learning, kind, id(x), ctx, now)),
        )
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
        // Старые общие 👎 подсказок по обращению больше не действуют — и не считаются.
        if (!CONTEXTUAL_KINDS.has(kind)) s.down += b;
        s.items += 1;
        items.push({ kind, item: rest.join('|'), up: a, down: b });
    }
    // Отказы по обращениям: сколько их и какие подсказки чаще не подходят.
    const per = new Map();
    for (const d of Array.isArray(learning?.dislikes) ? learning.dislikes : []) {
        const w = d.w * dislikeDecay(d.t, now);
        const s = (byKind[d.k] ||= { up: 0, down: 0, items: 0 });
        s.down += w;
        const key = `${d.k}|${d.i}`;
        const x = per.get(key) || { kind: d.k, item: d.i, up: 0, down: 0, appeals: 0 };
        x.down += w;
        x.appeals += 1;
        per.set(key, x);
    }
    for (const x of per.values()) {
        const same = items.find((y) => y.kind === x.kind && y.item === x.item);
        if (same) {
            same.down = CONTEXTUAL_KINDS.has(x.kind) ? x.down : same.down + x.down;
            same.appeals = x.appeals;
        } else items.push(x);
    }
    for (const x of items)
        if (CONTEXTUAL_KINDS.has(x.kind) && !per.has(`${x.kind}|${x.item}`)) x.down = 0;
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
