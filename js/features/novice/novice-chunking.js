'use strict';

/**
 * Смысловая структура материала: роли фрагментов.
 *
 * В статье подряд идут описание проблемы, условия, причина, проверки, решение, исключения и
 * источники. Больше всего слов обращения часто во вступлении, а специалисту нужно решение и
 * условия, при которых оно применимо. Здесь каждое предложение (строка) получает роль — по
 * заголовкам («Причина:», «Решение», «Не применяется»), по их продолжению (роль заголовка
 * действует до следующего) и по языковым признакам (повелительное «Переустановите» —
 * решение; «если…», «при…» — условие; «проверьте», «убедитесь» — проверка; «кроме»,
 * «не применяется» — исключение; «из-за», «связано с» — причина).
 */

import { isAction } from './novice-graph.js';
import { sentences } from './novice-text.js';

export const ROLES = Object.freeze({
    problem: 'Описание проблемы',
    conditions: 'Условия',
    cause: 'Причина',
    checks: 'Проверки',
    solution: 'Решение',
    exceptions: 'Исключения',
    notes: 'Важно',
    source: 'Источник',
});

/** Заголовки разделов: «Причина:», «Решение», «Что делать», «Когда возникает». */
const HEADERS = [
    [
        'solution',
        /^(?:решени\p{L}*|способ\p{L}*\s+решени\p{L}*|что\s+делать|как\s+(?:исправить|решить|устранить)|порядок\s+действий|инструкци\p{L}*|алгоритм\p{L}*)\s*[:.—-]?/iu,
    ],
    ['cause', /^(?:причин\p{L}*|почему|с\s+чем\s+(?:это\s+)?связано)\s*[:.—-]?/iu],
    [
        'conditions',
        /^(?:условия|когда\s+(?:возникает|появляется|применяется)|применимо|актуально\s+для|для\s+каких)\s*[:.—-]?/iu,
    ],
    ['checks', /^(?:проверк\p{L}*|диагностик\p{L}*|что\s+проверить)\s*[:.—-]?/iu],
    [
        'exceptions',
        /^(?:исключени\p{L}*|не\s+применя\p{L}*|не\s+распространя\p{L}*|ограничени\p{L}*)\s*[:.—-]?/iu,
    ],
    // «Важно», «Внимание» — замечание, а не граница применимости решения.
    ['notes', /^(?:важно|обратите\s+внимание|внимание)\s*[:.!—-]?/iu],
    [
        'problem',
        /^(?:описание|проблем\p{L}*|симптом\p{L}*|ошибк\p{L}*\s*:|текст\s+ошибки)\s*[:.—-]?/iu,
    ],
    ['source', /^(?:источник\p{L}*|ссылк\p{L}*|подробнее|см\.|документ\p{L}*\s*:)\s*[:.—-]?/iu],
];

const CONDITION_RE =
    /^(?:если|при\s|в\s+случае|когда|для\s+(?:организаций|клиентов|отчётов|отчетов|документов)|только\s+(?:для|если|при))/iu;
const CHECK_RE = /^(?:проверьте|убедитесь|уточните|посмотрите|выясните|запросите)/iu;
/** Явная граница применимости: не «не требуется» и не «кроме того». */
const EXCEPTION_RE =
    /(?:^|\s)(?:кроме\s+(?:случаев|тех|организаций|клиентов|отчётов|отчетов)|за\s+исключением|исключение\s+составля\p{L}*|не\s+применя\p{L}*|не\s+распространя\p{L}*)(?=\s|$|[,.])/iu;
/** Явное ограничение: «только для…», «только если…», «актуально для…». */
const ONLY_RE =
    /^(?:только\s+(?:для|если|при|в)(?=\s)|актуально\s+(?:для|только)|применимо\s+(?:для|только))/iu;
const CAUSE_RE =
    /(?:^|\s)(?:из-за|связан[аоы]?\s+с|вызван[аоы]?|причина\s|возникает\s+(?:из-за|когда|если|при))/iu;
const SOURCE_RE = /^(?:https?:\/\/|www\.|источник|см\.\s)/iu;

/**
 * Роли фрагментов материала.
 * @param {string} text
 * @returns {Array<{text:string, role:keyof typeof ROLES, explicit?:boolean}>}
 */
export function segmentRoles(text) {
    const lines = String(text ?? '')
        .split(/\n+/)
        .map((s) => s.trim())
        .filter(Boolean);
    const out = [];
    let section = null;
    for (const line of lines) {
        const head = HEADERS.find(([, re]) => re.test(line));
        let body = line;
        let local = section;
        if (head) {
            const label = line.match(head[1])[0];
            const rest = line.slice(label.length).trim();
            // Заголовок без текста — начинает раздел до следующего заголовка.
            if (rest.length < 3) {
                section = head[0];
                continue;
            }
            // Строка «Метка: текст» — роль только этой строки. «Причина: …» — метка
            // отделяется; «Не применяется для …» — уже само предложение, оно целиком.
            // Без двоеточия («Ограничений по количеству нет») — не заголовок, а обычное
            // предложение: его роль определяется по нему самому.
            if (/[:!—-]\s*$/u.test(label)) {
                local = head[0];
                body = rest;
            }
        }
        for (const s of sentences(body)) {
            const role = roleOf(s, local);
            // explicit — роль задана заголовком раздела или явной оговоркой, а не догадкой по
            // «если…»: в статьях «если…» чаще ветвь решения, чем условие его применимости.
            const explicit =
                (role === local && (role === 'conditions' || role === 'exceptions')) ||
                (role === 'exceptions' && EXCEPTION_RE.test(s)) ||
                ONLY_RE.test(s);
            out.push({ text: s, role, ...(explicit ? { explicit: true } : {}) });
        }
    }
    return out;
}

/** «При отправке появляется сообщение…» — симптом, а не условие применения. */
const SYMPTOM_RE =
    /^(?:при|когда|если)(?=\s)[^:]{0,90}?(?:появля\p{L}*|возника\p{L}*|выда[её]т\p{L}*|выходит|выскакива\p{L}*|зависа\p{L}*|вылета\p{L}*|не\s+(?:отправля|уход|открыва|загружа|вид|проход|приход)\p{L}*)(?![\p{L}])/iu;

function roleOf(s, section) {
    if (SOURCE_RE.test(s)) return 'source';
    if (EXCEPTION_RE.test(s)) return 'exceptions';
    if (ONLY_RE.test(s)) return 'conditions';
    if (CHECK_RE.test(s)) return 'checks';
    // Внутри раздела «Решение» условия «если…» — условия применения этого решения.
    if (!section && SYMPTOM_RE.test(s) && !isAction(s)) return 'problem';
    if (CONDITION_RE.test(s))
        return section === 'solution' && isAction(s) ? 'solution' : 'conditions';
    if (section) return section;
    if (isAction(s)) return 'solution';
    if (CAUSE_RE.test(s)) return 'cause';
    return 'problem';
}

/**
 * Решение с условиями и исключениями — для подсказки: что сделать и когда это применимо.
 * @param {string} text
 * @param {{max?:number}} [opts]
 * @returns {{solution:string, conditions:string, exceptions:string}|null}
 */
export function solutionOf(text, opts = {}) {
    const max = opts.max ?? 200;
    const seg = segmentRoles(text);
    const pick = (role, explicitOnly) => {
        const parts = seg
            .filter((x) => x.role === role && (!explicitOnly || x.explicit))
            .map((x) => x.text);
        let out = '';
        for (const p of parts) {
            const next = out ? `${out} ${p}` : p;
            if (next.length > max) break;
            out = next;
        }
        return out || (parts[0] ? `${parts[0].slice(0, max - 1)}…` : '');
    };
    const solution = pick('solution');
    if (!solution) return null;
    // Для подсказки — только явные условия и исключения (заголовок раздела или оговорка).
    return {
        solution,
        conditions: pick('conditions', true),
        exceptions: pick('exceptions', true),
    };
}
