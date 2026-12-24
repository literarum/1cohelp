'use strict';

/**
 * Время в заметках: что было раньше и что происходит сейчас.
 *
 * «Вчера не подписывал, сегодня подписывает, но не отправляет» — проблема подписания в прошлом
 * и уже ушла, текущая проблема — отправка. Раньше все слова заметок искались одинаково, и
 * помощник подсказывал про подписание. Здесь заметки делятся на части, у каждой части
 * определяется время (прошлое / сейчас) и есть ли в ней сбой; если действие, которое раньше не
 * получалось, сейчас получается, — это решённая предыстория.
 *
 * Части-предыстории не участвуют в поиске (кроме кодов и текстов ошибок: их не теряем), но
 * остаются в заметках специалиста как есть.
 */

import { contentStems } from './novice-graph.js';

const B = '(?<![\\p{L}\\d])';
const E = '(?![\\p{L}\\d])';

/** Маркеры прошлого. */
const PAST_RE = new RegExp(
    `${B}(?:вчера|позавчера|раньше|ранее|до\\s+этого|сначала|изначально|в\\s+прошл\\p{L}*\\s+(?:раз|месяц\\p{L}*|недел\\p{L}*|год\\p{L}*|квартал\\p{L}*)|на\\s+прошл\\p{L}*\\s+неделе|утром|был[аои]?)${E}`,
    'iu',
);
/** Маркеры настоящего. */
const NOW_RE = new RegExp(
    `${B}(?:сегодня|сейчас|теперь|в\\s+данный\\s+момент|на\\s+данный\\s+момент|опять|снова|по-прежнему|вс[её]\\s+ещ[её]|до\\s+сих\\s+пор|уже\\s+(?:нормально|работает|подписыва\\p{L}*|отправля\\p{L}*|проход\\p{L}*))${E}`,
    'iu',
);
/** Сбой в части: «не …», «ошибка», «нет …». */
const FAIL_RE = new RegExp(
    `${B}(?:не\\s+\\p{L}+|нет${E}|ошибк\\p{L}*|сбой\\p{L}*|отказ\\p{L}*|невозможно|завис\\p{L}*|вис(?:ит|ят|нет))`,
    'iu',
);
/** Исправно: «работает», «нормально», «прошло». */
const GOOD_RE = new RegExp(
    `${B}(?:нормально|работает|в\\s+порядке|прош[её]л|прошл[аио]|получилось|получается|ушл[аио]|уш[её]л|принят\\p{L}*|без\\s+ошибок|ошибки\\s+нет|ошибок\\s+нет|ошибка\\s+ушла)${E}`,
    'iu',
);

/** Деление на части: точка, запятая, «а», «но», «однако», «зато», тире. */
const PART_SPLIT_RE = /[.;!?\n]+|,\s*|\s[—–-]\s|\s(?=(?:а|но|однако|зато|теперь|сейчас|сегодня)\s)/iu;

const STOP = new Set(contentStems('клиент клиента вчера сегодня сейчас теперь раньше ранее утром был была было были'));

/** Одно действие в разных формах: «подписывал» и «подписывает» (общее начало от 5 знаков). */
function sameRoot(a, b) {
    let p = 0;
    while (p < a.length && p < b.length && a[p] === b[p]) p++;
    return p >= 5 || (p >= 4 && p >= Math.min(a.length, b.length) - 1);
}

/**
 * Части заметок со временем и исходом.
 * @param {string} notes
 * @returns {Array<{text:string, time:'past'|'now'|null, failed:boolean, good:boolean, stems:string[]}>}
 */
export function readTimeline(notes) {
    const parts = String(notes ?? '')
        .split(PART_SPLIT_RE)
        .map((x) => (x || '').trim())
        .filter(Boolean);
    let time = null;
    return parts.map((text) => {
        // Время сохраняется до следующего маркера: «вчера не подписывал и не отправлял».
        if (NOW_RE.test(text)) time = 'now';
        else if (PAST_RE.test(text)) time = 'past';
        const good = GOOD_RE.test(text) || (!FAIL_RE.test(text) && time === 'now');
        const failed = FAIL_RE.test(text) && !GOOD_RE.test(text);
        return {
            text,
            time,
            failed,
            good,
            stems: contentStems(text).filter((s) => !STOP.has(s)),
        };
    });
}

/**
 * Решённая предыстория: сбой в прошлом, который сейчас (в следующих частях) не повторяется —
 * то же действие получается.
 * @param {ReturnType<typeof readTimeline>} tl
 * @returns {Set<number>} номера частей-предыстории
 */
export function resolvedParts(tl) {
    const out = new Set();
    for (let i = 0; i < tl.length; i++) {
        const p = tl[i];
        if (!p.failed || p.time !== 'past') continue;
        for (let j = i + 1; j < tl.length; j++) {
            const q = tl[j];
            if (q.time !== 'now' || !q.good || q.failed) continue;
            if (p.stems.some((a) => q.stems.some((b) => sameRoot(a, b)))) {
                out.add(i);
                out.add(j);
                break;
            }
        }
    }
    return out;
}

/** Проблема проявляется не всегда. */
const FLOATING_RE = new RegExp(
    `${B}(?:не\\s+воспроизвод\\p{L}*|то\\s+(?:работает|есть|уходит|видит)[^.;]{0,40}то\\s+(?:не|нет)|иногда|через\\s+раз|периодически|время\\s+от\\s+времени|плавающ\\p{L}*)${E}`,
    'iu',
);
/** Клиент прямо сказал, что всё получилось (в последней части, без сбоя после неё). */
const DONE_RE = new RegExp(
    `${B}(?:вопрос\\s+решён|вопрос\\s+решен|проблема\\s+(?:решена|решилась|ушла|устранена)|ошибка\\s+(?:ушла|пропала|устранена|исчезла)|вс[её]\\s+(?:заработало|получилось|отправилось|ушло|решилось)|(?<!не\\s)(?:помогло|заработало)|восстановил(?:ось|ась|ся|ись))${E}`,
    'iu',
);

/**
 * То же действие, что не получалось, теперь получается: «не подписывал» → «подписывает».
 * Для подписи состояния нужна точная пара: «не предоставили сведения … сейчас сведения…» — не
 * решённый вопрос, хотя слова общие.
 */
function sameActionWorks(tl) {
    for (let i = 0; i < tl.length; i++) {
        const verb = tl[i].time === 'past' && /(?<![\p{L}])не\s+(\p{L}{5,})/iu.exec(tl[i].text)?.[1];
        if (!verb) continue;
        for (const q of tl.slice(i + 1)) {
            if (q.time !== 'now' || q.failed || PLAN_RE.test(q.text)) continue;
            const words = q.text.toLowerCase().match(/\p{L}+/gu) || [];
            if (words.some((w) => w.length >= 5 && sameRoot(w, verb.toLowerCase()))) return true;
        }
    }
    return false;
}
const PLAN_RE = /(?<![\p{L}])(?:нужно|надо|необходимо|хо(?:чет|тят|тим)|планиру\p{L}*|пыта\p{L}*|прос\p{L}*)(?![\p{L}])/iu;

/**
 * Состояние обращения: 'solved' — по заметкам уже решено, 'partial' — часть решена, часть нет,
 * 'floating' — проявляется не всегда, 'open' — не решено, null — о состоянии ничего не сказано.
 * @param {string} notes
 * @returns {'solved'|'partial'|'floating'|'open'|null}
 */
export function caseState(notes) {
    const text = String(notes ?? '');
    const tl = readTimeline(text);
    if (!tl.length) return null;
    if (FLOATING_RE.test(text)) return 'floating';
    const gone = resolvedParts(tl);
    // Последняя часть, где сказано «решено», и сбой после неё.
    let done = -1;
    tl.forEach((p, i) => {
        if (DONE_RE.test(p.text)) done = i;
    });
    const failedAfter = tl.some((p, i) => p.failed && !gone.has(i) && (done < 0 || i > done));
    if (done >= 0 || sameActionWorks(tl)) return failedAfter ? 'partial' : 'solved';
    return tl.some((p) => p.failed) ? 'open' : null;
}

export const STATE_LABELS = Object.freeze({
    solved: 'по заметкам — уже решено',
    partial: 'решено частично',
    floating: 'проявляется не всегда',
});

/**
 * Текущая проблема: заметки без решённой предыстории. Если всё — предыстория, заметки не
 * меняются (лучше искать по всему, чем ни по чему).
 * @param {string} notes
 * @returns {{text:string, resolved:string[]}}
 */
export function currentProblem(notes) {
    const tl = readTimeline(notes);
    const gone = resolvedParts(tl);
    if (!gone.size || gone.size >= tl.length) return { text: String(notes ?? ''), resolved: [] };
    return {
        text: tl
            .filter((_, i) => !gone.has(i))
            .map((p) => p.text)
            .join('. '),
        resolved: tl.filter((_, i) => gone.has(i)).map((p) => p.text),
    };
}
