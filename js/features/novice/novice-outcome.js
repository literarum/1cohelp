'use strict';

/**
 * Исход совета в рабочем чате: коллега после ответа пишет «помогло», «ушло», «заработало» —
 * или «не помогло», «всё равно та же ошибка». Отдельный модуль: им пользуются и разбор пар
 * (novice-chat-mining.js), и смысловая обработка переписок (novice-chat-meaning.js).
 */

const B = '(?<![\\p{L}\\d])';
const E = '(?![\\p{L}\\d])';

/** «Не помогло», «всё равно», «та же ошибка», «не ушло». */
const NEG_RE = new RegExp(
    `${B}(?:не\\s+помогл\\p{L}*|не\\s+получил\\p{L}*|не\\s+заработал\\p{L}*|не\\s+ушл[оа]|не\\s+уш[её]л|не\\s+уходит|не\\s+прошл[оа]|вс[её]\\s+(?:равно|также|так\\s+же)|та\\s+же\\s+ошибк\\p{L}*|опять\\s+(?:та\\s+же|ошибк|не)|снова\\s+(?:ошибк|не)|безрезультатно|ничего\\s+не\\s+(?:измен|помог))`,
    'iu',
);
/** «Помогло», «заработало», «ушло», «получилось», «отправилось», «всё ок». */
const POS_RE = new RegExp(
    `${B}(?:помогл[оаи]|заработал\\p{L}*|получил[оа]сь|ушл[оа]${E}|уш[её]л${E}|отправил(?:ось|ся|ась|ись)|прошл[оа]${E}|прош[её]л${E}|решил(?:ось|ась|ся|ись)|вс[её]\\s+(?:ок|окей|норм|хорошо|работает|получилось)|теперь\\s+(?:работает|видит|уходит|отправляется))`,
    'iu',
);

/**
 * Исход по реплике: 1 — помогло, −1 — не помогло, 0 — непонятно.
 * Вопрос («помогло?», «а если не поможет?») исходом не считается.
 */
export function outcomeOf(text) {
    const s = String(text ?? '').trim();
    if (!s || s.length > 280 || /\?\s*\)?\s*$/.test(s)) return 0;
    if (/(?:если|вдруг|может)\s+не\s+помож/iu.test(s)) return 0;
    if (NEG_RE.test(s)) return -1;
    if (POS_RE.test(s)) return 1;
    return 0;
}

/** Сколько ждать отклика коллеги после ответа. */
export const OUTCOME_WINDOW_MS = 3 * 60 * 60 * 1000;

/**
 * Исход совета: первые реплики спросившего после ответа (до трёх, в пределах трёх часов,
 * до его следующего вопроса). Ответ через «Ответить» на сообщение наставника весомее.
 * @param {Array<{text:string, fromId?:string, date?:number, id?:any, replyTo?:any}>} msgs
 * @param {string} asker
 * @param {number} after индекс последнего сообщения ответа
 * @param {Set<string>} [answerIds] id сообщений ответа
 * @returns {-1|0|1}
 */
export function outcomeAfter(msgs, asker, after, answerIds = new Set()) {
    const start = msgs[after]?.date || 0;
    let seen = 0;
    for (let k = after + 1; k < msgs.length && seen < 3; k++) {
        const m = msgs[k];
        if (start && m.date && m.date - start > OUTCOME_WINDOW_MS) break;
        if (m.fromId !== asker) continue;
        // Ответ на другое сообщение — уже о другом.
        if (m.replyTo != null && answerIds.size && !answerIds.has(String(m.replyTo))) continue;
        seen++;
        const o = outcomeOf(m.text);
        if (o) return o;
        // Новый рабочий вопрос — разговор ушёл дальше.
        if (/\?\s*$/.test(String(m.text || '').trim()) && seen >= 1) break;
    }
    return 0;
}

