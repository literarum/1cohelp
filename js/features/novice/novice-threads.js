'use strict';

/**
 * Роли сообщений рабочего чата и восстановление обсуждений.
 *
 * В рабочем чате разговоры перемешаны: пока наставник отвечает одному коллеге, другой задаёт
 * свой вопрос. Сообщение с «Ответить» привязано явно; без него раньше ответом считалось
 * следующее сообщение другого участника — и при переплетении в пару попадал ответ на чужой
 * вопрос. Здесь у каждого сообщения — роль (вопрос, уточнение, ответ, инструкция,
 * подтверждение, опровержение, объявление, болтовня), а для ответа без «Ответить» — к какому
 * из открытых вопросов он ближе по сути: общие коды ошибок, документы, кавычки, редкие слова.
 */

import { outcomeOf } from './novice-outcome.js';
import { isAction, errorCodes } from './novice-graph.js';
import { stems } from './novice-text.js';

export const ROLES = Object.freeze({
    question: 'Вопрос',
    guess: 'Предположение',
    fix: 'Исправление чужого ответа',
    clarify: 'Уточнение',
    answer: 'Ответ',
    instruction: 'Инструкция',
    confirm: 'Подтверждение («помогло»)',
    refute: 'Опровержение («не помогло»)',
    announcement: 'Объявление',
    chatter: 'Болтовня',
});

const QUESTION_END_RE = /\?\s*\)?\s*$/u;
/** Встречный короткий вопрос отвечающего: «Ты про заяву?», «А что пишет?», «Какая ошибка?». */
const CLARIFY_RE =
    /^(?:а\s+)?(?:ты\s+про|вы\s+про|это\s+про|какая\s+(?:ошибка|версия|конфигурация)|какой\s+(?:код|текст|статус)|что\s+(?:пишет|именно|за\s+ошибка)|а\s+(?:скрин|текст)|скрин\s+(?:есть|можно)|в\s+какой|на\s+каком)/iu;
const ANNOUNCE_RE =
    /(?:^|\s)#(?:важное|горячее|объявление|сфр|фнс|пфр|фсс)|^(?:коллеги|всем\s+привет)[,!]/iu;
const CHATTER_RE =
    /^(?:\)+|\(+|ок|окей|ага|угу|ясно|понял\p{L}*|спасибо\p{L}*|спс|пасиб\p{L}*|хорошо|да|нет|лол|ахах\p{L}*|\p{Emoji_Presentation}+)[\s!.)]*$/iu;

/** «Возможно, нужно обновить», «может, дело в сертификате» — догадка, а не проверенный совет. */
const GUESS_RE =
    /^(?:а\s+|ну\s+)?(?:возможно|может(?:\s+быть)?(?!\s+(?:кто|ли))|наверн(?:ое|о|яка)|скорее\s+всего|вероятно|видимо|похоже|думаю|кажется|вроде(?:\s+бы)?|по\s+идее|предполагаю|попробу[йе]\p{L}*\s+может|я\s+бы\s+попробовал\p{L}*)(?![\p{L}])/iu;
const GUESS_TAIL_RE =
    /(?<![\p{L}])(?:но\s+)?(?:не\s+увер\p{L}*|могу\s+ошиб\p{L}*|но\s+это\s+не\s+точно|точно\s+не\s+знаю)(?![\p{L}])/iu;
/** Поправка: «нет, это не так», «неверно, тут нужно…», «не надо обновлять, проверьте…». */
const FIX_RE =
    /^(?:нет[,.\s]+)?(?:это\s+не\s*(?:верно|так|правильно)|не\s*(?:верно|правильно)(?=\s*(?:[,.!—-]|$))|не\s+(?:надо|нужно|стоит)\s+так|вы\s+ошибаетесь|ошибаешься|ошибаетесь|вы\s+не\s+правы|ты\s+не\s+прав\p{L}*)(?=[\s,.!—-]|$)/iu;

/** Догадка ли это («возможно, …», «… но не уверен»). */
export const isGuess = (text) => {
    const s = String(text ?? '').trim();
    return GUESS_RE.test(s) || GUESS_TAIL_RE.test(s);
};
/** Поправка ли это к чужому ответу. */
export const isCorrection = (text) => FIX_RE.test(String(text ?? '').trim());

/**
 * Роль сообщения.
 * @param {string} text
 * @returns {keyof typeof ROLES}
 */
export function messageRole(text) {
    const s = String(text ?? '').trim();
    if (!s || CHATTER_RE.test(s)) return 'chatter';
    if (ANNOUNCE_RE.test(s)) return 'announcement';
    const out = outcomeOf(s);
    if (out > 0) return 'confirm';
    if (out < 0) return 'refute';
    if (QUESTION_END_RE.test(s))
        return s.length <= 60 && CLARIFY_RE.test(s) ? 'clarify' : 'question';
    if (isCorrection(s)) return 'fix';
    if (isGuess(s)) return 'guess';
    if (isAction(s)) return 'instruction';
    return 'answer';
}

/** Сущности сообщения для связи по сути: коды ошибок, текст в кавычках, основы слов. */
export function messageEntities(text) {
    const s = String(text ?? '');
    const quotes = (s.match(/[«"„“]([^»"”]{3,80})[»"”]/gu) || []).map((q) =>
        q.slice(1, -1).toLowerCase(),
    );
    return {
        codes: new Set(errorCodes(s)),
        quotes,
        stems: new Set(stems(s).filter((x) => x.length > 3)),
    };
}

/**
 * Насколько ответ подходит к вопросу по сути: общий код ошибки — сильная связь, общая цитата —
 * тоже, затем доля общих содержательных основ.
 */
export function affinity(answer, question) {
    const a = messageEntities(answer);
    const q = messageEntities(question);
    let score = 0;
    for (const c of a.codes) if (q.codes.has(c)) score += 2;
    for (const x of a.quotes)
        if (q.quotes.some((y) => y.includes(x) || x.includes(y))) score += 1.5;
    let common = 0;
    for (const st of a.stems) if (q.stems.has(st)) common += 1;
    const denom = Math.min(a.stems.size, q.stems.size) || 1;
    return score + common / denom;
}

/**
 * Ответ без «Ответить» при переплетённых разговорах: между вопросом и кандидатом другой
 * участник задал свой вопрос — чей это ответ? Кандидат остаётся за нашим вопросом, только
 * если по сути он ближе к нему. Не близок ни к одному — непонятно, чей: пары нет (неверная
 * пара хуже, чем пропущенная).
 * @param {string} answer
 * @param {string} question наш вопрос
 * @param {string[]} others вопросы других участников, заданные между нашим вопросом и ответом
 */
export function belongsTo(answer, question, others) {
    if (!others.length) return true;
    const mine = affinity(answer, question);
    const best = Math.max(...others.map((o) => affinity(answer, o)));
    if (best <= 0.15 && mine <= 0.15) return false;
    return mine > best;
}
