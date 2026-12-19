'use strict';

/**
 * Смысл рабочих переписок целиком, а не только пары «вопрос → ответ».
 *
 * 1. Исход совета. Коллега спросил, наставник ответил, коллега через полчаса пишет «помогло»,
 *    «ушло», «заработало» — или «не помогло», «всё равно та же ошибка». Такой исход —
 *    самая надёжная разметка, какая есть в переписке: подтверждённый ответ поднимается выше,
 *    не помогший больше не подсказывается как решение (outcomeOf, outcomeAfter).
 * 2. Знание в одиночных сообщениях. «Если клиент получает отказ X — запросите рег. файл»,
 *    «ошибка Y из-за двух криптопровайдеров», «клиенту помогло заново создать отчёт» —
 *    в чате это пишут без вопроса, и раньше такие сообщения терялись (messageFacts).
 * 3. Частые проблемы. Одинаковые по сути вопросы из разных дней и чатов собираются в темы:
 *    сколько раз спрашивали, что отвечали, что подтвердилось (recurringProblems).
 *
 * Обезличивание: имена, личные данные и ругательства в выученное не попадают, даты и авторы
 * не сохраняются.
 */

import { clip, factKey, maskPersonal, sentences } from './novice-text.js';
import {
    contentStems,
    errorCodes,
    extractFromArticle,
    isAction,
    quotedPhrases,
    SYMPTOM_RE,
} from './novice-graph.js';
import { isProfane, lineKind, maskNames } from './novice-chat-mining.js';
import { prepareText } from '../search-text-utils.js';
import { runSliced, runSync } from './novice-slice.js';

export { outcomeOf, outcomeAfter, OUTCOME_WINDOW_MS } from './novice-outcome.js';
export { factKey };

const cleanText = (t) => maskNames(maskPersonal(String(t ?? ''), { inn: true }));

/** «Клиенту помогло заново создать отчёт», «помогла переустановка плагина». */
const HELPED_RE =
    /(?:^|[\s,.;:—-])(?:(?:клиенту|им|ей|ему|нам|мне|у\s+(?:клиента|них|неё|него))\s+)?помогл[оаи]\s*[:—-]?\s*(.{6,220}?)(?:[.!]\s|$)/iu;

/**
 * Знание из одиночного сообщения: «Если …, то …», «Причина: …/Решение: …», «ошибка связана
 * с …», «клиенту помогло …» вместе с симптомом из того же сообщения.
 * @returns {Array<{symptom:string, cause:string, actions:string[]}>}
 */
export function messageFacts(text) {
    const s = String(text ?? '').trim();
    if (s.length < 30 || s.length > 3000 || isProfane(s)) return [];
    // Каждое предложение — с новой строки: «…, а если X, то Y» разбирается как условие.
    const lines = sentences(s)
        .map((x) => x.replace(/^(?:а|но|ну|и|вот|короче|кстати|просто|тогда)\s*,?\s+/iu, ''))
        .join('\n');
    const out = extractFromArticle('', lines);
    const helped = HELPED_RE.exec(s);
    if (
        helped &&
        !/не\s+помогл/iu.test(s.slice(Math.max(0, helped.index - 4), helped.index + 12))
    ) {
        const action = helped[1].trim();
        const symptom = sentences(s).find(
            (x) => SYMPTOM_RE.test(x) && !x.includes(action) && !/помогл/iu.test(x),
        );
        if (symptom && action.split(/\s+/).length >= 2 && !/^ли(?![\p{L}])/iu.test(action))
            out.push({ symptom: clip(symptom, 300), cause: '', actions: [clip(action, 300)] });
    }
    // Симптом конкретный: код, текст ошибки в кавычках или не меньше трёх значимых слов
    // («снова отказ», «в заявлении ошибка» — не симптом).
    return out
        .map((f) => ({
            ...f,
            actions: f.actions.filter(
                (a) =>
                    /^[\p{L}\d«"]/u.test(a) &&
                    a.split(/\s+/).length >= 2 &&
                    isAction(a) &&
                    !/^(?:что|как|где|почему|зачем|мы\s+ничем)(?![\p{L}])/iu.test(a),
            ),
        }))
        .filter(
            (f) =>
                (f.cause || f.actions.length) &&
                (errorCodes(f.symptom).length ||
                    quotedPhrases(f.symptom).length ||
                    contentStems(f.symptom).filter((x) => !VAGUE.has(x)).length >= 3),
        );
}

/** Слова, которые не делают симптом конкретным: «снова будет такой же отказ». */
const VAGUE = new Set(
    (
        'снова опять такой такая такие такое же будет будут там тут все всё уже летят приходит ' +
        'пришел пришёл пришла пишет пишут отказ отказы отказа ошибка ошибки ошибок ошибку ' +
        'появляется появляются возникает возникают клиенту клиента клиент они им его её ничего ' +
        'никак работает работают никто нигде больше сейчас потом какая какой какие именно данная ' +
        'данный чем связана связано почему скрин скрина текст цикл цикле каком действии делать ' +
        'вопрос подскажите сталкивался сталкивались кто нибудь такой видел видели у них них'
    )
        .split(' ')
        .map((w) => prepareText(w).stems[0])
        .filter(Boolean),
);

/** Предел фактов из одной загрузки переписок. */
export const MAX_CHAT_FACTS = 6000;

/**
 * Знания из всех рабочих сообщений переписок (не только из вопросов с ответами).
 * Одинаковые факты складываются: n — сколько раз это написали.
 * @param {Array<{messages:Array<{text:string}>}>} chats
 * @returns {Array<{symptom:string, cause:string, actions:string[], n:number}>}
 */
export function chatFacts(chats) {
    const byKey = new Map();
    for (const chat of chats || []) {
        for (const m of chat.messages || []) {
            const text = String(m?.text || '');
            if (text.length < 30) continue;
            const kind = lineKind(text);
            if (kind !== 'work' && kind !== 'client') continue;
            for (const f of messageFacts(text)) {
                const fact = {
                    symptom: clip(cleanText(f.symptom), 300),
                    cause: clip(cleanText(f.cause), 400),
                    actions: f.actions.map((a) => clip(cleanText(a), 400)),
                };
                if (/\{имя\}/.test(fact.symptom))
                    fact.symptom = fact.symptom.replace(/\{имя\},?\s*/g, '');
                const key = factKey(fact);
                const prev = byKey.get(key);
                if (prev) prev.n++;
                else byKey.set(key, { ...fact, n: 1 });
            }
        }
    }
    return [...byKey.values()].sort((a, b) => b.n - a.n).slice(0, MAX_CHAT_FACTS);
}

// ---------------------------------------------------------------------------
// Частые проблемы
// ---------------------------------------------------------------------------

const STOP_STEMS = new Set(
    (
        'клиент клиента клиенту пишет пишут выходит выдает выдаёт появляется возникает что делать ' +
        'подскажите подскажи кто нибудь сталкивался может можно такое такая это при у'
    )
        .split(' ')
        .map((w) => prepareText(w).stems[0])
        .filter(Boolean),
);

const problemStems = (text, expand) =>
    [...new Set(prepareText(expand(String(text || ''))).stems)].filter(
        (s) => s && s.length > 2 && !STOP_STEMS.has(s),
    );

/** Начало реплики, а не совета: «Привет», «Ну…», «Да, …». */
const CHATTY_START_RE =
    /^\s*(?:привет|здравствуй\p{L}*|добрый|ну|да|нет|а|хм|кстати)(?![\p{L}\d])/iu;

function dice(a, b) {
    if (!a.length || !b.length) return 0;
    const sb = new Set(b);
    let c = 0;
    for (const x of a) if (sb.has(x)) c++;
    return (2 * c) / (a.length + b.length);
}

/**
 * Частые проблемы из переписок: похожие по сути вопросы о проблеме (симптом) — одна тема.
 * Для темы: сколько раз спрашивали, лучший ответ (подтверждённый «помогло» → наставника →
 * самый частый), сколько ответов подтвердилось и сколько не помогло.
 * @param {Array<{key:string, kind:string, text:string, answer?:string, mentor?:boolean,
 *   ok?:boolean}>} cases случаи из переписок (colleague, dialog)
 * @param {{ expand?: (t:string)=>string, similar?: (a:object, b:object)=>number,
 *   limit?: number, min?: number }} [opts] similar — смысловая близость (0…1), если есть
 */
export function recurringProblems(cases, opts = {}) {
    return runSync(problemSteps(cases, opts));
}

/** То же частями, с отдачей управления браузеру (сборка знаний в приложении). */
export function recurringProblemsAsync(cases, opts = {}, yieldFn) {
    return runSliced(problemSteps(cases, opts), yieldFn);
}

function* problemSteps(cases, opts = {}) {
    const expand = opts.expand || ((t) => t);
    const items = [];
    for (const c of cases || []) {
        if (c.kind !== 'colleague' && c.kind !== 'dialog') continue;
        yield;
        // Объявления (#Горячее) — не вопрос коллеги; ссылки в подпись темы не попадают.
        if (/^\s*#\p{L}/u.test(c.text)) continue;
        const sym = sentences(String(c.text).replace(/(?:https?:\/\/|www\.)\S+/gi, ' ')).filter(
            (s) => SYMPTOM_RE.test(s) || errorCodes(s).length,
        );
        if (!sym.length) continue;
        const stems = problemStems(sym.join(' '), expand).filter((x) => !VAGUE.has(x));
        const codes = errorCodes(sym.join(' '));
        // Тема — конкретная проблема: «а какая именно ошибка?» и ссылки без текста — не темы.
        if (stems.length < 3 && !codes.length) continue;
        items.push({ c, sym: clip(sym.join(' '), 200), stems, codes });
    }
    // Слова, которые есть в каждом пятидесятом вопросе («ошибка», «отправка», «заявление»),
    // тему не определяют: нужно хотя бы два редких слова или код ошибки («Есть информация по
    // этой ошибке?», «У него ошибка при отправке заявления?» — не темы).
    const df = new Map();
    for (const it of items) for (const x of it.stems) df.set(x, (df.get(x) || 0) + 1);
    const common = Math.max(30, items.length * 0.02);
    for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i];
        if (it.codes.length) continue;
        if (it.stems.filter((x) => (df.get(x) || 0) <= common).length < 2) items.splice(i, 1);
    }
    // Жадная кластеризация: по убыванию «содержательности», порог похожести 0,5 по словам
    // (или по смыслу, если есть модель), общий код ошибки — та же тема.
    items.sort((a, b) => b.stems.length - a.stems.length);
    const clusters = [];
    // Кандидаты — только темы с общим словом или кодом (иначе квадратичный перебор).
    const byStem = new Map();
    const index = (cl, it) => {
        for (const x of [...it.stems, ...it.codes.map((c) => `#${c}`)]) {
            let list = byStem.get(x);
            if (!list) byStem.set(x, (list = []));
            if (list[list.length - 1] !== cl) list.push(cl);
        }
    };
    for (const it of items) {
        yield;
        let best = null;
        let bestSim = 0;
        const cand = new Set();
        for (const x of [...it.stems, ...it.codes.map((c) => `#${c}`)])
            for (const cl of byStem.get(x) || []) cand.add(cl);
        for (const cl of cand) {
            const head = cl.items[0];
            let sim = dice(it.stems, head.stems);
            if (it.codes.length && it.codes.some((x) => head.codes.includes(x))) sim = 1;
            if (opts.similar && sim >= 0.25) sim = Math.max(sim, opts.similar(it.c, head.c));
            if (sim > bestSim) {
                bestSim = sim;
                best = cl;
            }
        }
        if (best && bestSim >= 0.5) best.items.push(it);
        else {
            const cl = { items: [it] };
            clusters.push(cl);
            index(cl, it);
        }
    }
    const min = opts.min ?? 2;
    return clusters
        .filter((cl) => cl.items.length >= min)
        .map((cl) => {
            // Ответ-объявление (#Горячее) или встречный вопрос — не решение темы.
            const withAnswer = cl.items.filter(
                (x) =>
                    x.c.answer && !/#\p{L}/u.test(x.c.answer) && !/\?\s*$/.test(x.c.answer.trim()),
            );
            const ok = withAnswer.filter((x) => x.c.ok === true).length;
            const failed = withAnswer.filter((x) => x.c.ok === false).length;
            // Ответ о той же проблеме: общие значимые слова с вопросами темы («Привет. А мы
            // можем предоставить акт…» на вопрос об ЭЛН — не ответ темы).
            const topic = new Set(cl.items.flatMap((x) => x.stems));
            const relevance = (x) =>
                Math.min(
                    1,
                    problemStems(x.c.answer, expand).filter((y) => topic.has(y)).length / 2,
                );
            const rank = (x) =>
                2 * relevance(x) -
                (CHATTY_START_RE.test(x.c.answer) ? 1 : 0) +
                (x.c.ok === true ? 4 : x.c.ok === false ? -4 : 0) +
                (x.c.mentor ? 2 : 0) +
                (isAction(x.c.answer) ? 1 : 0) +
                Math.min(1, String(x.c.answer).length / 300);
            const best = [...withAnswer].sort((a, b) => rank(b) - rank(a))[0];
            // Подпись темы — самый короткий из типичных симптомов.
            const label =
                [...cl.items]
                    .sort((a, b) => a.sym.length - b.sym.length)
                    .find((x) => x.sym.length >= 20)?.sym || cl.items[0].sym;
            return {
                label: clip(label, 140),
                count: cl.items.length,
                answer: best && best.c.ok !== false ? clip(best.c.answer, 400) : '',
                answerKey: best?.c.key || null,
                confirmed: ok,
                failed,
                keys: cl.items.slice(0, 50).map((x) => x.c.key),
            };
        })
        .sort((a, b) => b.count - a.count || b.confirmed - a.confirmed)
        .slice(0, opts.limit ?? 12);
}
