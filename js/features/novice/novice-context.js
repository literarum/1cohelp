'use strict';

/**
 * Единое понимание заметок по частям.
 *
 * Заметки — не один «мешок слов». Из них отдельно складываются:
 * - текущая проблема — что не работает сейчас (без решённой предыстории, novice-temporal.js);
 * - технические идентификаторы — коды ошибок и тексты ошибок в кавычках (из любой части
 *   заметок, даже из самого начала длинных);
 * - выполненные действия и их исход («переустановили — не помогло», novice-negation.js);
 * - исправное и исключённое («сертификат действующий»);
 * - последние уточнения — новая информация в конце заметок.
 * Поисковый запрос строится из текущей проблемы и идентификаторов: части «всё в порядке» и
 * решённая предыстория не тянут подсказки о том, что уже исправно.
 */

import { errorCodes, quotedPhrases } from './novice-graph.js';
import { readAttempts } from './novice-negation.js';
import { caseState, STATE_LABELS, currentProblem, readTimeline } from './novice-temporal.js';

/** Действие, которое получается: «подписывает», «СЭДО работает» (без «не» перед ним). */
const OP_OK_RE =
    /(?<![\p{L}\d])(?<!не\s)(?:подписыва\p{L}*|подписал\p{L}*|отправля\p{L}*|уходит|уход\p{L}*|проход\p{L}*|работает|работают|видит|видно|загружа\p{L}*|открыва\p{L}*|принима\p{L}*)(?![\p{L}\d])/iu;

/** Сравнение с другим местом: «в другой базе всё отправляется», «на другом компьютере видит». */
const ELSEWHERE_RE =
    /(?<![\p{L}\d])(?:в|на|у|из|с)\s+(?:друг\p{L}*|сосед\p{L}*|втор\p{L}*)\s+(?:баз\p{L}*|компьютер\p{L}*|пк|машин\p{L}*|организаци\p{L}*|рабоч\p{L}*\s+мест\p{L}*|пользовател\p{L}*|сертификат\p{L}*|сервер\p{L}*|браузер\p{L}*)/iu;

/**
 * Строки «Что понял из заметок» о ходе обращения: решено ли, что уже сделали, что исправно, с
 * чем сравнили. Только то, что прямо сказано в заметках.
 * @param {ReturnType<typeof readContext>} cx
 * @returns {Array<[string, string]>}
 */
export function contextSummary(cx) {
    const out = [];
    const add = (label, list) => {
        const v = [...new Set(list.map((x) => x.replace(/[\s.,;]+$/u, '')))].slice(0, 3).join('; ');
        if (v) out.push([label, v.length > 160 ? `${v.slice(0, 159)}…` : v]);
    };
    if (STATE_LABELS[cx.state]) out.push(['Состояние', STATE_LABELS[cx.state]]);
    add(
        'Уже сделали',
        cx.tried.map((t) => t.text),
    );
    add(
        'Исправно',
        cx.ok.map((t) => t.text),
    );
    add('Для сравнения', cx.compared);
    return out;
}

const sentencesOf = (t) =>
    String(t ?? '')
        .split(/(?<=[.!?;])\s+|\n+/u)
        .map((s) => s.trim())
        .filter(Boolean);

/**
 * @param {string} notes
 * @returns {{current:string, resolved:string[], ids:string[], tried:Array<object>,
 *   ok:Array<{text:string}>, compared:string[], state:string|null, latest:string,
 *   query:string}}
 */
export function readContext(notes) {
    const raw = String(notes ?? '');
    const { text: current, resolved } = currentProblem(raw);
    const attempts = readAttempts(raw);
    const codes = errorCodes(raw);
    const quotes = quotedPhrases(raw);
    // Части «исправно» убираются из запроса: «сертификат действующий» не должен приводить к
    // статьям об истёкшем сертификате.
    let query = current;
    for (const o of attempts.ok) {
        const t = o.text.trim();
        if (t.length >= 6 && query.includes(t) && query.replace(t, '').trim().length >= 12)
            query = query.replace(t, ' ');
    }
    // «Отчёт подписывает, но не отправляет», «СЭДО работает, ЕФС-1 не уходит»: исправная часть
    // — сравнительное наблюдение, а не проблема; ищем по части со сбоем.
    const tl = readTimeline(query);
    // «В другой базе всё отправляется» — сравнение: клиент так сужает причину, искать по этой
    // части нечего.
    const compared = tl.filter((p) => !p.failed && ELSEWHERE_RE.test(p.text));
    const state = caseState(raw);
    if (tl.some((p) => p.failed) && state !== 'solved') {
        for (const p of tl) {
            if (compared.includes(p)) {
                if (query.replace(p.text, '').trim().length >= 8) query = query.replace(p.text, '');
                continue;
            }
            if (p.failed || !OP_OK_RE.test(p.text)) continue;
            // «СЭДО работает» — исправная система целиком; «отчёт подписывает» — объект
            // остаётся в запросе, уходит только исправное действие.
            const cut = /(?<![\p{L}])работа(?:ет|ют)(?![\p{L}])/iu.test(p.text)
                ? ''
                : p.text.replace(OP_OK_RE, ' ');
            if (query.replace(p.text, cut).trim().length >= 8) query = query.replace(p.text, cut);
        }
    }
    query = query
        .replace(/^[\s,.;:—–-]+/u, '')
        .replace(/(^|[,.;]\s*)(?:но|а|однако|зато)\s+/giu, '$1')
        .replace(/\s+([,.;])/g, '$1')
        .replace(/([,;])(?:\s*[,;])+/g, '$1')
        .replace(/^[\s,.;:—–-]+/u, '');
    const lower = query.toLowerCase();
    const lost = [
        ...codes.filter((c) => !lower.includes(c)),
        ...quotes.filter((q) => !query.includes(q)).map((q) => `«${q}»`),
    ];
    if (lost.length) query = `${lost.join('. ')}\n${query}`;
    const sents = sentencesOf(raw);
    return {
        current,
        resolved,
        ids: [...codes, ...quotes],
        tried: attempts.tried,
        ok: attempts.ok,
        attempts,
        compared: compared.map((p) => p.text),
        state,
        latest: sents.slice(-2).join(' '),
        query: query.replace(/[ \t]{2,}/g, ' ').trim(),
    };
}
