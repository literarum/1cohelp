'use strict';

/**
 * Граф знаний «ошибка → причина → что делать».
 *
 * Помощник ищет подсказки по словам и по смыслу, но связи «при такой ошибке причина вот эта,
 * делать вот это» в базе разбросаны: в статьях («Причина 1: … Решение: …»), в условиях
 * алгоритмов и регламентов («Если …, то …»), в разборах наставника и ответах коллег в
 * переписках. Здесь они собираются в одну структуру:
 *
 *   симптом (текст ошибки, отказ, «не отправляется …») ─► причина ─► действия
 *
 * У каждой связи — источники (статья, алгоритм, разбор, переписка) и подтверждения: одна и та
 * же причина из нескольких независимых источников весомее. По заметкам обращения находятся
 * подходящие симптомы (код ошибки, цитата текста ошибки, слова симптома, смысловая близость —
 * когда загружена модель смысла предложений), а выдаются причины с действиями по убыванию
 * уверенности.
 *
 * Всё считается локально, обезличенно: в граф попадает только текст о работе.
 */

import { prepareText } from '../search-text-utils.js';
import { clip, maskPersonal, sentences } from './novice-text.js';
import { runSliced, runSync } from './novice-slice.js';
import { fold } from '../../utils/text.js';

export const GRAPH_VERSION = 3;

// ---------------------------------------------------------------------------
// Роли предложений
// ---------------------------------------------------------------------------

const B = '(?<![\\p{L}\\d])';
const rx = (src) => new RegExp(src, 'iu');

/** Признаки проблемы: ошибка, отказ, «не отправляется», «не видит» … */
export const SYMPTOM_RE = rx(
    `${B}(?:ошибк\\p{L}*|не\\s+удает|не\\s+удаёт|не\\s+удал(?:ось|ся|ась)|не\\s+получа\\p{L}*|не\\s+(?:может|могут|можем|могу)${B}|не\\s+(?:отправл|отправит|уход|приход|прош|проход|открыв|откро|запуск|работа|вид(?:ит|ят|но|ны|ен)|подпис|отобража|загруж|грузит|принима|приня|находит|найд|активир|устанавл|ставит|обновл|сформир|формиру|расшифр|шифру|подтвержд)\\p{L}*|отказ\\p{L}*|отклон\\p{L}*|недоступ\\p{L}*|не\\s+найден\\p{L}*|отсутству\\p{L}*|невалид\\p{L}*|недействит\\p{L}*|истек\\p{L}*|истёк\\p{L}*|зависа\\p{L}*|завис(?:ла|ло|ли|ает)?${B}|вылета\\p{L}*|пропал\\p{L}*|исчез\\p{L}*|сбо[йияе]\\p{L}*|не\\s+соответству\\p{L}*|не\\s+совпада\\p{L}*|не\\s+указан\\p{L}*|не\\s+заполнен\\p{L}*|неверн\\p{L}*|некорректн\\p{L}*|запрещ\\p{L}*|нарушен\\p{L}*|превыш\\p{L}*|заблокир\\p{L}*|зашифрован\\p{L}*\\s+(?:для|на)\\s+друг\\p{L}*|invalid|error|exception|failed|denied|not\\s+found)`,
);

/** Признаки причины. */
export const CAUSE_RE = rx(
    `${B}(?:причин\\p{L}*|связан\\p{L}*\\s+с|из-за|потому\\s+что|так\\s+как|вызван\\p{L}*|дело\\s+в\\s+том|возника\\p{L}*\\s+(?:из-за|когда|если|при)|означа\\p{L}*,?\\s+что|говорит\\s+о\\s+том|значит,?\\s+что)`,
);

/** Явные признаки действия: «необходимо», «нужно», «рекомендуется», «решение:». */
const ACTION_MARK_RE = rx(
    `${B}(?:необходимо|нужно|надо|следует|требуется|рекоменду\\p{L}*|решени[ея]\\s*[:—-]|автонастро\\p{L}*)`,
);

/** Корни рабочих действий (повелительное наклонение: «проверьте», «почисти», «удали»). */
const ACTION_ROOT_RE =
    /^(?:про|пере|по|у|до|за|вы|от|под|на|с|о|раз|пере(?:за|у))?(?:провер|установ|обнов|очист|чист|удал|запрос|запуст|отправ|сдела|дела|выполн|откро|откр|нажм|нажим|выбер|выбир|указ|добав|созда|выпуст|скача|скачив|настро|сохран|подключ|загруз|направ|перезагруз|подпиш|подпис|зайд|войд|перейд|смен|измен|исправ|заполн|прикреп|отключ|включ|убер|сним|постав|пропиш|переда|сформир|формир|обратит|позвон|перезвон|напиш|сообщ|уточн|попрос|предлож|переустанов|перевыпуст|переотправ)/u;

/**
 * Предложение — действие: явный признак или глагол в повелительном наклонении. Существительные
 * «проверки», «установки», «отправки» (на -ки) действием не считаются.
 */
export function isAction(text) {
    const s = String(text ?? '');
    if (ACTION_MARK_RE.test(s)) return true;
    for (const w of fold(s).match(/\p{L}+/gu) || []) {
        if (w.length < 4 || !ACTION_ROOT_RE.test(w)) continue;
        if (/(?:ите|йте|ьте|те)$/.test(w)) return true;
        // «удали», «проверь», «настрой»; не «отправили», «сделали» (прошедшее время).
        if (
            /(?:[^к]и|ь|й)$/.test(w) &&
            !/(?:ии|ый|ий|ой|ей|ай|или|ели|ыли|яли|ули)$/.test(w) &&
            !(/али$/.test(w) && w.length > 5) &&
            // «подпись», «запись», «подписи» — существительные (повелительное — «подпиши»).
            !/пис[ьи]$/.test(w)
        )
            return true;
    }
    return false;
}

/** Вопрос, а не утверждение. */
const QUESTION_END_RE = /\?\s*[)»"]*\s*$/;

/** Подпись раздела посреди строки, после конца предложения. */
const INLINE_LABEL_RE =
    /([.!?»"])[ \t]+(?=(?:причин[аы]?|возможн\p{L}* причин\p{L}*|решени[ея]|способ\p{L}* решени\p{L}*|что\s+делать|текст\s+ошибки|ошибка)(?:\s*(?:№\s*)?\d+)?\s*:)/giu;

/** Нумерованный шаг посреди строки: «Решение: 1. Переустановите… 2. Скопируйте…». */
const INLINE_STEP_RE = /([.!?:;»"])[ \t]+(\d{1,2}[.)])[ \t]+(?=\p{Lu})/gu;

/** Подписи разделов статьи. */
const CAUSE_LABEL_RE =
    /^[\s#*>•\-–—\d.)]*(?:причин[аы]?|прична|возможн\p{L}* причин\p{L}*)(?:\s*(?:№\s*)?\d+)?\s*[:—–-]\s*(.*)$/iu;
const SOLUTION_LABEL_RE =
    /^[\s#*>•\-–—\d.)]*(?:решени[ея]|способ\p{L}* решени\p{L}*|что\s+делать|как\s+исправить|как\s+решить)(?:\s*(?:№\s*)?\d+)?\s*(?:[:—–-]\s*(.*)|[.:]?\s*)$/iu;
const ERROR_LABEL_RE =
    /^[\s#*>•\-–—]*(?:полный\s+текст\s+ошибки|текст\s+ошибки|текст\s+отказа[^:]{0,30}|сообщение\s+об\s+ошибке|(?:возникает|появляется|выходит|выдаёт|выдает)\s+ошибка|ошибка|отказ|симптом\p{L}*|проблема|описание\s+проблемы)\s*[:—–-]\s*(.+)$/iu;
const CAUSE_SENT_RE =
    /(?:^|\s)(?:(?:ошибка|отказ|проблема|это|данная\s+ошибка|причина\s+ошибки)\s+(?:в\s+большинстве\s+случаев\s+|обычно\s+|чаще\s+всего\s+|может\s+быть\s+)?(?:связан\p{L}*\s+с|возника\p{L}*|вызван\p{L}*|означа\p{L}*)|причина\s+(?:ошибки\s+)?в\s+том)/iu;
const STEPS_INTRO_RE =
    /(?:необходимо|нужно|следует|рекомендуется)\s+(?:выполнить|сделать|проделать)\s+(?:следующ|такие|эти)\p{L}*\s+(?:действи|шаг)\p{L}*/iu;
/** Служебные строки статей: пометка об устаревшей статье, «Внимание!», ссылки. */
const BOILERPLATE_RE =
    /^(?:информация в данной статье|решение ошибки было актуально|если предложенная информация|внимание!|важно!|примечание|подробнее (?:в|см)|https?:\/\/|так ?же ошибка может быть с другой формулировкой)/iu;
/** «При возникновении (данной) ошибки необходимо …» — действие по ошибке статьи, не условие. */
const ON_ERROR_RE =
    /^при\s+(?:возникновении|появлении)\s+(?:данной\s+|этой\s+|такой\s+)?ошибк\p{L}*\s*,?\s*(.+)$/iu;
/** «Ошибка возникает при обмене» — обстоятельство, а не причина. */
const WEAK_CAUSE_RE = /возника\p{L}*\s+(?:при|по|у|в|во)\s/iu;
const STRONG_CAUSE_RE =
    /из-за|если|когда|в\s+случае|связан|означа|причин|потому|так\s+как|вызван/iu;
const LIST_ITEM_RE = /^\s*(?:\d{1,2}[.)]|[•\-–—*])\s+(.+)$/u;
const IF_RE =
    /^(?:если|при\s+(?:возникновении|появлении|ошибке|отказе))\s+(.{6,220}?)(?:,\s*(?:то\s+)?|\s+[—–-]\s+|:\s*|\s+то\s+)(.{8,})$/iu;

// ---------------------------------------------------------------------------
// Коды и цитаты ошибок
// ---------------------------------------------------------------------------

const CODE_RES = [
    /0x[0-9a-f]{6,8}\b/gi,
    /\[\d{1,2}\.\d{2}\.\d{2}\]/g,
    /(?:код(?:ом)?\s+(?:ошибки|отказа)|error\s+code|код)\s*[:№#]?\s*([0-9a-z][0-9a-z.\-]{2,14})/giu,
    /(?<![\d.])\d{7,12}(?![\d.])/g,
];

/**
 * Коды ошибок в тексте: 0x80090016, [4.08.00], «код ошибки 0000000002», «код 0400300003».
 * Числа из 10 и 12 цифр (ИНН) кодами не считаются.
 * @returns {string[]}
 */
export function errorCodes(text) {
    const s = String(text ?? '');
    const out = new Set();
    for (const re of CODE_RES) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(s))) {
            const raw = (m[1] || m[0]).toLowerCase().replace(/[.\-]+$/, '');
            if (!/\d/.test(raw)) continue;
            if (/^\d{10}$|^\d{12}$/.test(raw) && !/0{4,}/.test(raw)) continue;
            out.add(raw);
        }
    }
    return [...out];
}

/** Фразы в кавычках длиной от 12 знаков — обычно текст ошибки. */
/**
 * Цитата годится как «текст ошибки», если в ней не меньше трёх слов и это не статус документа
 * («отправлено в СФР», «принят оператором») — такие фразы есть в половине обращений.
 */
const STATUS_QUOTE_RE =
    /^(?:отправлен|принят|доставлен|получен|ожида|на\s+рассмотр|в\s+обработк|в\s+работе|сдан|загружен|подписан|исполнен|выполнен)/iu;
export function quoteSpecific(q) {
    const t = String(q || '').trim();
    if (t.length < 12 || STATUS_QUOTE_RE.test(t)) return false;
    return (t.match(/[\p{L}\d]{3,}/gu) || []).length >= 3;
}

export function quotedPhrases(text) {
    const out = [];
    const re = /[«"“„]([^«»"“”„]{12,300})[»"”]/gu;
    let m;
    while ((m = re.exec(String(text ?? '')))) out.push(m[1].trim());
    return out;
}

// ---------------------------------------------------------------------------
// Извлечение связей
// ---------------------------------------------------------------------------

const cleanLine = (s) =>
    String(s ?? '')
        .replace(/^[\s#*>•\-–—]+/, '')
        .replace(/\s+/g, ' ')
        .trim();

const cleanTitle = (t) =>
    String(t ?? '')
        .replace(/\s+\((?:\d+\/\d+|ч\. \d+)\)\s*$/u, '')
        .replace(/^OLD\s+/u, '')
        .trim();

/**
 * Симптом из названия «Раздел — Подраздел»: обобщающий раздел («Ошибки и их решение»,
 * «Ошибки ФНС») отбрасывается, если подраздел сам описывает проблему.
 */
function titleSymptom(t) {
    const base = cleanTitle(t);
    const parts = base
        .split(' — ')
        .filter((x) => !/^(?:решени|причин|что делать)/iu.test(x.trim()));
    if (!parts.length) return '';
    if (parts.length < 2) return isGenericSymptom(parts[0]) ? '' : parts[0];
    const last = parts[parts.length - 1];
    if (last.length >= 12 && !isGenericSymptom(last)) return last;
    const specific = parts.filter((x) => !isGenericSymptom(x));
    return specific.join(' — ');
}

/** Название раздела, а не ошибка: «Ошибки ФНС», «Ошибки СФР (бывш. ФСС)», «Ошибки CryptS». */
export function isGenericSymptom(text) {
    const s = String(text ?? '').trim();
    return /^ошибки(?:\s+и\s+их\s+решени\p{L}*)?(?:\s+(?:в|при|по|с|на))?(?:\s+[^\s]+){0,3}$/iu.test(
        s,
    );
}

const isQuestion = (s) => QUESTION_END_RE.test(s);

/** Действие пригодно: не вопрос, не ссылка-пустышка, разумной длины. */
const goodAction = (s) => s.length >= 8 && s.length <= 600 && !isQuestion(s);

/**
 * Связи из статьи (база знаний, регламент, закладка, PDF).
 * Подписи «Причина N:», «Решение:», «Текст ошибки:», нумерованные шаги после «необходимо
 * выполнить следующие действия», фразы «ошибка связана с …» и условия «Если …, то …».
 * @param {string} title
 * @param {string} text
 * @returns {Array<{symptom:string, cause:string, actions:string[]}>}
 */
export function extractFromArticle(title, text) {
    const lines = String(text ?? '')
        .replace(/\r/g, '')
        // Текст закладок и регламентов склеен в строку: подписи «Причина:», «Решение:»,
        // «Ошибка:» после конца предложения начинают свою строку.
        .replace(INLINE_LABEL_RE, '$1\n')
        // …и нумерованные шаги — каждый со своей строки (иначе три шага — одно действие).
        .replace(INLINE_STEP_RE, '$1\n$2 ')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
    const titleSym = titleSymptom(title);
    const out = [];
    let symptom = '';
    /** @type {{cause:string, actions:string[]}|null} */
    let cur = null;
    let collecting = 0;
    const flush = () => {
        if (cur && (cur.cause || cur.actions.length)) {
            out.push({
                symptom: symptom || titleSym,
                cause: cur.cause,
                actions: cur.actions.slice(0, 6),
                explicit: Boolean(cur.explicit || symptom),
            });
        }
        cur = null;
        collecting = 0;
    };
    for (const raw of lines) {
        const line = raw.replace(/\s+/g, ' ');
        if (BOILERPLATE_RE.test(cleanLine(line))) continue;
        let m;
        const onErr = ON_ERROR_RE.exec(cleanLine(line));
        if (onErr) {
            flush();
            cur = { cause: '', actions: [], explicit: true };
            const rest = cleanLine(onErr[1]);
            // «… необходимо выполнить следующие действия:» — дальше список шагов.
            if (STEPS_INTRO_RE.test(rest) && rest.length < 90) collecting = 8;
            else {
                if (goodAction(rest)) cur.actions.push(clip(rest, 500));
                collecting = 4;
            }
            continue;
        }
        if ((m = ERROR_LABEL_RE.exec(line)) && !CAUSE_LABEL_RE.test(line)) {
            // Новый текст ошибки — новая группа причин.
            flush();
            symptom = clip(cleanLine(m[1]), 300);
            continue;
        }
        if ((m = CAUSE_LABEL_RE.exec(line))) {
            flush();
            cur = { cause: clip(cleanLine(m[1]), 400), actions: [], explicit: true };
            continue;
        }
        if ((m = SOLUTION_LABEL_RE.exec(line))) {
            if (!cur) cur = { cause: '', actions: [], explicit: true };
            cur.explicit = true;
            const rest = cleanLine(m[1]);
            if (rest && goodAction(rest)) cur.actions.push(clip(rest, 500));
            collecting = 8;
            continue;
        }
        if (STEPS_INTRO_RE.test(line)) {
            if (!cur) cur = { cause: '', actions: [], explicit: false };
            collecting = 8;
            continue;
        }
        const item = LIST_ITEM_RE.exec(line);
        if (collecting && cur && !CAUSE_SENT_RE.test(line)) {
            const t = cleanLine(item ? item[1] : line);
            if ((item && t.length < 400) || (isAction(t) && t.length < 500)) {
                if (goodAction(t)) cur.actions.push(clip(t, 500));
                collecting--;
                continue;
            }
            collecting = 0;
        }
        // «Ошибка связана с …», «Причина ошибки в том, что …».
        if (CAUSE_SENT_RE.test(line) && !isQuestion(line)) {
            flush();
            const [cause, ...after] = sentences(line);
            // «Ошибка возникает при обмене» — обстоятельство: к симптому, а не в причины.
            if (
                WEAK_CAUSE_RE.test(cause) &&
                !STRONG_CAUSE_RE.test(cause.replace(WEAK_CAUSE_RE, ' '))
            ) {
                if (!symptom && titleSym) symptom = clip(`${titleSym} — ${cause}`, 300);
                continue;
            }
            cur = { cause: clip(cause, 400), actions: [], explicit: false };
            for (const s of after) if (isAction(s) && goodAction(s)) cur.actions.push(s);
            collecting = 6;
            continue;
        }
        // «Если …, то …»: условие — симптом (если похоже на проблему), остальное — действие.
        const cond = IF_RE.exec(cleanLine(line));
        if (cond && SYMPTOM_RE.test(cond[1]) && isAction(cond[2]) && !isQuestion(cond[2])) {
            // «Если при отправке в ФСС возникает данная ошибка, …» — ошибка статьи в этом месте.
            const own = /(?:данн|эт|так)\p{L}*\s+ошибк/iu.test(cond[1]);
            const base = symptom || titleSym;
            if (own && !base) continue;
            out.push({
                symptom: clip(own ? `${base} (${cond[1]})` : cond[1], 300),
                cause: '',
                actions: [clip(cond[2], 500)],
                explicit: true,
            });
        }
    }
    flush();
    // Без подписей ошибка в статье угадывается по названию, только если в ней есть и причина,
    // и действие — иначе это обычная инструкция, а не «ошибка → решение».
    return out
        .filter(
            (f) =>
                f.symptom &&
                (f.cause || f.actions.length) &&
                (f.explicit ||
                    SYMPTOM_RE.test(f.symptom) ||
                    errorCodes(f.symptom).length ||
                    quotedPhrases(f.symptom).length),
        )
        .map(({ symptom, cause, actions }) => ({ symptom, cause, actions }));
}

/**
 * Связи из пары «вопрос коллеги / клиента → ответ наставника / оператора».
 * Симптом — предложения вопроса о проблеме, причина и действия — из ответа.
 * @returns {Array<{symptom:string, cause:string, actions:string[]}>}
 */
export function extractFromPair(q, a) {
    const qs = sentences(q).map(cleanLine);
    const symptomParts = qs.filter((s) => SYMPTOM_RE.test(s) || quotedPhrases(s).length);
    if (!symptomParts.length) return [];
    const symptom = clip(symptomParts.slice(0, 2).join(' '), 300);
    // Симптом конкретный: код или текст ошибки либо не меньше четырёх значимых слов
    // («Это ошибка сертов фсс?» — не симптом, а вопрос).
    if (
        !errorCodes(symptom).length &&
        !quotedPhrases(symptom).length &&
        contentStems(symptom, (t) => t).length < 4
    )
        return [];
    const as = sentences(a)
        .map(cleanLine)
        .filter((s) => s.length >= 12 && !isQuestion(s) && !CHATTY_RE.test(s) && !/#/.test(s));
    // Причина в ответе говорит о том же, что вопрос: хотя бы одно общее значимое слово
    // («Потому что раньше мы строго следили за адресом» на вопрос о шаблоне — не причина).
    const qStems = new Set(contentStems(q));
    const causes = as.filter(
        (s) => CAUSE_RE.test(s) && s.length >= 24 && contentStems(s).some((x) => qStems.has(x)),
    );
    const actions = as.filter(
        (s) => !CAUSE_RE.test(s) && isAction(s) && goodAction(s) && s.split(/\s+/).length >= 3,
    );
    if (!causes.length && !actions.length) return [];
    return [
        {
            symptom,
            cause: clip(causes[0] || '', 400),
            actions: actions.slice(0, 4).map((s) => clip(s, 400)),
        },
    ];
}

/** Реплика, а не совет: «да, так и советуем», «ну так если…», «а отправь …». */
const CHATTY_RE = /^(?:да|нет|ну|а|но|так|ага|угу|ок|окей|хм|вот|кстати|блин)(?![\p{L}\d])/iu;

// ---------------------------------------------------------------------------
// Граф
// ---------------------------------------------------------------------------

/** Короткие служебные слова — не признак симптома. */
const STOP = new Set(
    (
        'и в во на не по с со к ко у о об от до за из для при что как это то так же ли бы или но а ' +
        'если когда где уже еще ещё все всё весь его ее её их им они она он мы вы ты я мне меня нас ' +
        'был была было были быть есть нет да может можно нужно надо необходимо следует ошибка ' +
        'клиент клиента клиенту пишет пишут выходит выдает выдаёт появляется возникает данной данная'
    )
        .split(' ')
        .map((w) => prepareText(w).stems[0])
        .filter(Boolean),
);

export const contentStems = (text, expand = (t) => t) =>
    [...new Set(prepareText(expand(String(text ?? ''))).stems)].filter(
        (s) => s && s.length > 2 && !STOP.has(s),
    );

/** Подпись текста для склейки одинаковых причин и действий из разных источников. */
function signature(stemsList) {
    // Самые длинные (обычно самые содержательные) основы, а не первые по алфавиту.
    return [...new Set(stemsList)]
        .sort((a, b) => b.length - a.length || (a < b ? -1 : 1))
        .slice(0, 12)
        .sort()
        .join(' ');
}

/** Короткий хеш строки (FNV-1a, base36). */
function hashText(t) {
    let h = 0x811c9dc5;
    for (let i = 0; i < t.length; i++) {
        h ^= t.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36);
}

/** Похожесть множеств основ (коэффициент Дайса). */
function dice(a, b) {
    if (!a.length || !b.length) return 0;
    const sb = new Set(b);
    let c = 0;
    for (const x of a) if (sb.has(x)) c++;
    return (2 * c) / (a.length + b.length);
}

/**
 * Собрать граф из фактов.
 * @param {Array<{symptom:string, cause:string, actions:string[],
 *   src:{kind:string, key:string, title?:string, href?:string, url?:string, w?:number}}>} facts
 * @param {{ expand?: (t:string)=>string }} [opts]
 */
export function buildGraph(facts, opts = {}) {
    return runSync(graphSteps(facts, opts));
}

/** То же частями, с отдачей управления браузеру (сборка знаний в приложении). */
export function buildGraphAsync(facts, opts = {}, yieldFn) {
    return runSliced(graphSteps(facts, opts), yieldFn);
}

/** Разбор одного факта: зависит только от его текста и словаря сокращений. */
function factParts(f, expand) {
    const symptom = maskPersonal(f.symptom, { inn: true });
    const cause = maskPersonal(f.cause || '', { inn: true });
    const actions = (f.actions || []).map((a) => maskPersonal(a, { inn: true }));
    const sstems = contentStems(`${symptom} ${quotedPhrases(symptom).join(' ')}`, expand);
    const codes = errorCodes(symptom);
    if (!codes.length && sstems.length < 2) return null;
    return {
        symptom,
        cause,
        actions,
        sstems,
        rstems: contentStems(symptom),
        cstems: contentStems(cause || actions.join(' '), expand),
        codes,
        quotes: quotedPhrases(symptom).map((q) => prepareText(expand(q)).norm),
    };
}

/** Без памяти между сборками: каждый раз заново. */
const noMemo = (_, make) => make();

/** opts.memo(ключ, make) — результат по элементу из прошлой сборки, если он не изменился. */
function* graphSteps(facts, opts = {}) {
    const expand = opts.expand || ((t) => t);
    const memo = opts.memo || noMemo;
    const nodes = [];
    const byStem = new Map();
    const byCode = new Map();
    const df = new Map();
    const seen = new Map();
    for (const f of facts || []) {
        yield;
        if (!f?.symptom || !(f.cause || f.actions?.length)) continue;
        const parts = memo(`f|${f.symptom}|${f.cause || ''}|${(f.actions || []).join('|')}`, () =>
            factParts(f, expand),
        );
        if (!parts) continue;
        const { symptom, cause, actions, sstems, rstems, cstems, codes, quotes } = parts;
        // Тот же симптом, та же причина из того же источника — один факт.
        const dupKey = `${f.src?.key || ''}|${signature(sstems)}|${signature(cstems)}`;
        if (seen.has(dupKey)) continue;
        seen.set(dupKey, true);
        const id = nodes.length;
        nodes.push({
            id,
            symptom,
            cause,
            actions,
            sstems,
            // Основы самого текста симптома, без раскрытия сокращений: «ЭП отсутствует» —
            // два слова, а не «электронная подпись отсутствует» (иначе совпадёт с любой «ЭП»).
            rstems,
            cstems,
            codes,
            quotes,
            src: { ...f.src, w: f.src?.w ?? 1 },
        });
        for (const s of sstems) {
            df.set(s, (df.get(s) || 0) + 1);
            if (!byStem.has(s)) byStem.set(s, []);
            byStem.get(s).push(id);
        }
        for (const c of codes) {
            if (!byCode.has(c)) byCode.set(c, []);
            byCode.get(c).push(id);
        }
    }
    return { version: GRAPH_VERSION, nodes, byStem, byCode, df, N: nodes.length, expand };
}

/** Редкость основы среди симптомов графа. */
function idfOf(g, s, external) {
    const e = external ? external(s) : 0;
    if (e > 0) return e;
    const n = g.df.get(s) || 0;
    return Math.log(1 + (g.N - n + 0.5) / (n + 0.5));
}

const CHAT_KINDS = new Set(['colleague', 'dialog', 'chat']);

const KIND_TRUST = {
    kb: 1,
    pdf: 0.95,
    reglament: 1,
    algorithm: 1,
    step: 1,
    bookmark: 0.9,
    tip: 0.85,
    notice: 0.85,
    thread: 0.95,
    mentor: 0.95,
    colleague: 0.75,
    dialog: 0.7,
    chat: 0.65,
};

/**
 * Причины и действия для обращения.
 * @param {ReturnType<typeof buildGraph>} g
 * @param {string} notes
 * @param {{ idf?: (stem:string)=>number, limit?: number,
 *   semantic?: (i:number)=>number, semCut?: {alone?:number, support?:number} }} [opts]
 *   semantic — смысловая близость заметок к симптому узла (косинус векторов). semCut — пороги
 *   модели: alone — близость, при которой узел подходит и без общих слов (точная модель смысла
 *   предложений; Infinity — не доверять одной близости), support — близость, подтверждающая
 *   частичное совпадение слов симптома.
 * @returns {Array<{symptom:string, cause:string, actions:string[], score:number, support:number,
 *   sources:Array<{kind:string, key:string, title?:string, href?:string, url?:string}>,
 *   why:string[]}>}
 */
export function queryGraph(g, notes, opts = {}) {
    if (!g?.nodes?.length) return [];
    const text = String(notes ?? '');
    if (text.trim().length < 6) return [];
    const expand = g.expand || ((t) => t);
    const qstems = new Set(contentStems(text, expand));
    const qraw = new Set(contentStems(text));
    const qcodes = errorCodes(text);
    const qnorm = prepareText(expand(text)).norm;
    const cand = new Set();
    for (const c of qcodes) for (const id of g.byCode.get(c) || []) cand.add(id);
    for (const s of qstems) {
        const list = g.byStem.get(s);
        // Слишком частая основа (в трети симптомов) сама по себе не даёт кандидатов.
        if (list && list.length <= Math.max(40, g.N / 3)) for (const id of list) cand.add(id);
    }
    const alone = opts.semCut?.alone ?? 0.62;
    const support = opts.semCut?.support ?? Math.min(alone, 0.5);
    if (opts.semantic && Number.isFinite(alone)) {
        for (let i = 0; i < g.nodes.length; i++) if (opts.semantic(i) >= alone) cand.add(i);
    }
    const scored = [];
    for (const id of cand) {
        const n = g.nodes[id];
        let all = 0;
        let hit = 0;
        let hits = 0;
        for (const s of n.sstems) {
            const w = idfOf(g, s, opts.idf);
            all += w;
            if (qstems.has(s)) {
                hit += w;
                hits++;
            }
        }
        const cov = all ? hit / all : 0;
        let raw = 0;
        for (const s of n.rstems) if (qstems.has(s) || qraw.has(s)) raw++;
        const code = n.codes.some((c) => qcodes.includes(c));
        const quote = n.quotes.some((q) => quoteSpecific(q) && qnorm.includes(q));
        const sem = opts.semantic ? opts.semantic(id) : 0;
        const why = [];
        let score = 0;
        if (code) {
            score += 2;
            why.push('код ошибки');
        }
        if (quote) {
            score += 1.5;
            why.push('текст ошибки');
        }
        // Связи из переписок короче и шумнее статей — для них совпадение слов строже.
        const chatty = CHAT_KINDS.has(n.src.kind);
        const lexical =
            raw >= Math.min(2, n.rstems.length) &&
            (chatty
                ? (cov >= 0.6 && hits >= 3) || (cov >= 0.45 && hits >= 4)
                : (cov >= 0.5 && hits >= 2) || (cov >= 0.34 && hits >= 3));
        if (lexical) {
            score += cov;
            why.push('слова симптома');
        } else if (
            sem >= support &&
            (chatty ? cov >= 0.4 && hits >= 3 : cov >= 0.25 && hits >= 2)
        ) {
            // Часть слов симптома совпала, и по смыслу заметки о том же — тоже совпадение.
            score += cov + (sem - support);
            why.push('слова симптома', 'по смыслу');
        }
        if (sem >= alone) {
            score += (sem - 0.5) * 2;
            if (!why.includes('по смыслу')) why.push('по смыслу');
        }
        if (!score) continue;
        score *= (KIND_TRUST[n.src.kind] ?? 0.8) * Math.min(1.2, n.src.w || 1);
        scored.push({ n, score, why });
    }
    scored.sort((a, b) => b.score - a.score);
    // Одна и та же причина (или то же действие без причины) из разных источников — одна строка
    // с подтверждениями.
    const groups = [];
    for (const s of scored.slice(0, 80)) {
        const g0 = groups.find((x) => dice(x.cstems, s.n.cstems) >= 0.6);
        if (g0) {
            if (!g0.keys.has(s.n.src.key)) {
                g0.keys.add(s.n.src.key);
                g0.sources.push(s.n.src);
            }
            g0.score += 0.15 * s.score;
            for (const a of s.n.actions)
                if (
                    !g0.actions.some(
                        (x) => dice(contentStems(x, expand), contentStems(a, expand)) >= 0.7,
                    )
                )
                    g0.actions.push(a);
            for (const w of s.why) if (!g0.why.includes(w)) g0.why.push(w);
            continue;
        }
        groups.push({
            symptom: s.n.symptom,
            cause: s.n.cause,
            actions: [...s.n.actions],
            cstems: s.n.cstems,
            score: s.score,
            keys: new Set([s.n.src.key]),
            sources: [s.n.src],
            why: [...s.why],
        });
    }
    groups.sort((a, b) => b.score - a.score);
    const limit = opts.limit ?? 4;
    // Слабые совпадения рядом с сильным не показываются.
    const best = groups[0]?.score || 0;
    return groups
        .filter((x) => x.score >= best * 0.35)
        .slice(0, limit)
        .map((x) => {
            // Сначала самые надёжные источники (статья базы раньше переписки).
            x.sources.sort(
                (a, b) =>
                    (KIND_TRUST[b.kind] ?? 0.8) - (KIND_TRUST[a.kind] ?? 0.8) ||
                    String(a.key).localeCompare(String(b.key)),
            );
            return x;
        })
        .map((x) => ({
            // Устойчивый ключ для 👍/👎: надёжнейший источник и суть причины (или действий).
            id: `${x.sources[0].key}#${hashText(signature(x.cstems))}`,
            symptom: x.symptom,
            cause: x.cause,
            actions: x.actions.slice(0, 4),
            score: Math.round(x.score * 100) / 100,
            support: x.sources.length,
            confirmed: x.sources.some((src) => src.ok),
            sources: x.sources.slice(0, 4).map(({ kind, key, title, href, url }) => ({
                kind,
                key,
                ...(title ? { title } : {}),
                ...(href ? { href } : {}),
                ...(url ? { url } : {}),
            })),
            why: x.why,
        }));
}

/**
 * Факты из материалов и случаев знаний помощника.
 * Статьи базы знаний, разбитые на фрагменты, склеиваются обратно: причина и решение часто
 * в разных фрагментах.
 * @param {{materials:Array, cases:Array}} src
 */
export function collectFacts(src) {
    return runSync(factSteps(src));
}

/** То же частями, с отдачей управления браузеру (сборка знаний в приложении). */
export function collectFactsAsync(src, yieldFn, memo) {
    return runSliced(factSteps(src, memo), yieldFn);
}

function* factSteps(src, memo = noMemo) {
    const facts = [];
    const articles = new Map();
    for (const m of src.materials || []) {
        if (!m?.text || m.kind === 'quiz' || m.kind === 'link' || m.kind === 'extLink') continue;
        const key = String(m.key);
        const doc = m.kind === 'kb' || m.kind === 'pdf' ? `${m.kind}:${key.split(':')[1]}` : key;
        if (!articles.has(doc)) articles.set(doc, { m, parts: [] });
        articles.get(doc).parts.push(m.text);
    }
    for (const { m, parts } of articles.values()) {
        yield;
        const src0 = {
            kind: m.kind,
            key: m.key,
            title: cleanTitle(m.title),
            ...(m.href ? { href: m.href } : {}),
            ...(m.url ? { url: m.url } : {}),
            w: /^OLD\b/.test(m.title || '') ? 0.6 : 1,
        };
        const text = parts.join('\n');
        for (const f of memo(`a|${m.title}|${text}`, () => extractFromArticle(m.title, text)))
            facts.push({ ...f, src: src0 });
    }
    for (const c of src.cases || []) {
        // Совет, после которого написали «не помогло», решением не считается.
        if (!c?.answer || !c.text || c.ok === false) continue;
        yield;
        const kind = c.mentor ? 'mentor' : c.kind === 'colleague' ? 'colleague' : 'dialog';
        for (const f of memo(`p|${c.text}|${c.answer}`, () => extractFromPair(c.text, c.answer)))
            facts.push({
                ...f,
                src: {
                    kind,
                    key: c.key,
                    title: clip(c.title || c.text, 120),
                    w: c.ok === true ? 1.3 : 1,
                    ...(c.ok === true ? { ok: true } : {}),
                },
            });
    }
    (src.chatFacts || []).forEach((f, i) => {
        if (!f?.symptom) return;
        facts.push({
            symptom: f.symptom,
            cause: f.cause || '',
            actions: f.actions || [],
            // Одно и то же писали несколько раз — весомее.
            src: {
                kind: 'chat',
                key: `cf:${i}`,
                title: 'Переписки',
                w: Math.min(1.3, 0.9 + 0.1 * Math.log2(f.n || 1)),
            },
        });
    });
    return facts;
}
