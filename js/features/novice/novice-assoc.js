'use strict';

/**
 * Ассоциации «вопрос → материал»: помощник запоминает, какой материал помог при какой
 * формулировке, и предлагает его, когда похожий вопрос встречается снова.
 *
 * Идея — «query association» (Scholer, Williams: прошлые запросы, приведшие к документу,
 * хорошо его описывают; Billerbeck и др., CIKM 2003) и обучение по неявным отзывам
 * (Joachims, KDD 2002: открытия и выбор подсказок — сигнал полезности). Слова инструкции
 * и слова, которыми о проблеме говорят коллеги и клиенты, часто разные («перенести подпись
 * на флешку» — «Создание копии контейнера закрытого ключа»); ассоциации перекидывают мост.
 *
 * Источники:
 *  • ответы наставника в рабочих чатах со ссылкой на статью базы знаний или закладку;
 *  • действия специалиста: открыл материал, 👍, вставил ответ (👎 — отрицательная связь).
 *
 * Сходство — косинус по основам слов (Snowball) с весом редкости слова в базе; голос
 * материала — сумма сходств похожих вопросов с учётом знака и давности.
 */

import { ruStem } from './novice-stem.js';

/** Сколько выученных из действий ассоциаций хранить. */
export const MAX_LEARNED = 1500;
/** Период полураспада выученной ассоциации (дни): правила и статьи меняются. */
const HALF_LIFE_DAYS = 180;
const DAY = 86400000;
/** Порог сходства вопросов: ниже — случайное совпадение пары слов. */
const MIN_SIM = 0.22;

/** Вес действия специалиста для ассоциации. */
export const ASSOC_SIGNALS = Object.freeze({
    up: 1,
    insert: 0.6,
    copy: 0.6,
    open: 0.35,
    down: -1,
});

/** Служебные и разговорные слова — не описывают проблему. */
const STOP = new Set(
    `и в во на по с со к ко для при из у о об от до за как что это или а но же бы ли то там уже
ни не нет да вот так тут где когда если чтобы чем кто его ее её их они мы вы он она оно я мне
меня нам вам вас нас был была было были будет есть ещё еще уже очень просто можно нужно надо
подскажите пожалуйста коллеги добрый день утро вечер здравствуйте спасибо клиент клиента
клиенту клиентка говорит пишет вопрос`.split(/\s+/),
);

/** Основы значимых слов текста (без чисел, коротких и служебных слов). */
export function assocTerms(text) {
    const out = new Map();
    for (const m of String(text ?? '')
        .toLowerCase()
        .replace(/ё/g, 'е')
        .matchAll(/[\p{L}][\p{L}\d-]*/gu)) {
        const w = m[0];
        if (w.length < 3 || STOP.has(w)) continue;
        const s = ruStem(w);
        if (s.length >= 3 && !out.has(s)) out.set(s, w);
    }
    return out;
}

const decay = (t, now) => (t ? Math.pow(0.5, Math.max(0, now - t) / DAY / HALF_LIFE_DAYS) : 1);

/**
 * Записать действие специалиста как ассоциацию (мутирует learning).
 * @param {{assoc?: Array<{q:string,item:string,w:number,t:number}>}} learning
 * @param {{item:string, query:string, signal:string, now?:number}} ev
 *   query — ключевые слова текущего обращения (не весь текст заметок)
 */
export function recordAssoc(learning, { item, query, signal, now = Date.now() }) {
    const w = ASSOC_SIGNALS[signal];
    const q = String(query ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200);
    if (!w || !item || assocTerms(q).size < 2) return learning;
    const list = Array.isArray(learning.assoc) ? learning.assoc : [];
    const key = q.toLowerCase();
    const prev = list.find((x) => x.item === item && x.q.toLowerCase() === key);
    if (prev) {
        // Повторное действие усиливает связь (с учётом старения), но не бесконечно.
        prev.w = Math.max(-3, Math.min(3, prev.w * decay(prev.t, now) + w));
        prev.t = now;
    } else list.push({ q, item, w, t: now });
    // Лишнее — самые слабые с учётом давности.
    if (list.length > MAX_LEARNED) {
        list.sort((a, b) => Math.abs(b.w) * decay(b.t, now) - Math.abs(a.w) * decay(a.t, now));
        list.length = MAX_LEARNED;
    }
    learning.assoc = list;
    return learning;
}

/**
 * Подготовка ассоциаций к поиску.
 * @param {Array<{q:string,item:string,w?:number,t?:number}>} entries
 * @param {(word:string)=>number} [weightOf] вес слова (редкость в базе), по умолчанию 1
 */
export function buildAssoc(entries, weightOf = () => 1) {
    const list = [];
    /** основа → номера записей */
    const post = new Map();
    for (const e of Array.isArray(entries) ? entries : []) {
        if (!e?.item || !e.q) continue;
        const terms = assocTerms(e.q);
        if (terms.size < 2) continue;
        const weights = new Map();
        let norm = 0;
        for (const [s, w] of terms) {
            const v = Math.max(0.05, weightOf(w));
            weights.set(s, v);
            norm += v * v;
        }
        const i = list.length;
        list.push({ item: e.item, w: e.w ?? 1, t: e.t || 0, weights, norm: Math.sqrt(norm) });
        for (const s of weights.keys()) {
            if (!post.has(s)) post.set(s, []);
            post.get(s).push(i);
        }
    }
    return { list, post, weightOf };
}

/**
 * Голоса материалов по похожим прошлым вопросам.
 * @returns {Map<string, number>} ключ материала → голос (отрицательный — специалист отверг)
 */
export function assocVotes(assoc, text, now = Date.now()) {
    const votes = new Map();
    if (!assoc?.list?.length) return votes;
    const terms = assocTerms(text);
    if (!terms.size) return votes;
    const qw = new Map();
    let qnorm = 0;
    for (const [s, w] of terms) {
        const v = Math.max(0.05, assoc.weightOf(w));
        qw.set(s, v);
        qnorm += v * v;
    }
    qnorm = Math.sqrt(qnorm);
    const dot = new Map();
    for (const [s, v] of qw)
        for (const i of assoc.post.get(s) || [])
            dot.set(i, (dot.get(i) || 0) + v * assoc.list[i].weights.get(s));
    for (const [i, d] of dot) {
        const e = assoc.list[i];
        const sim = d / (qnorm * e.norm || 1);
        if (sim < MIN_SIM) continue;
        const v = sim * e.w * decay(e.t, now);
        votes.set(e.item, (votes.get(e.item) || 0) + v);
    }
    return votes;
}

/**
 * Адрес → ключ для сравнения ссылок: страница Confluence по номеру, остальное — без
 * протокола, «www.» и завершающей косой черты.
 */
export function urlKey(raw) {
    const s = String(raw ?? '').trim();
    if (!/^https?:\/\//i.test(s)) return '';
    const page = /\/pages\/(\d+)|[?&]pageId=(\d+)/i.exec(s);
    if (page) return `page:${page[1] || page[2]}`;
    let u = s.replace(/^https?:\/\//i, '').replace(/^www\./i, '');
    try {
        u = decodeURI(u);
    } catch {
        /* оставим как есть */
    }
    return u
        .replace(/[#?].*$/, '')
        .replace(/\/+$/, '')
        .toLowerCase();
}
