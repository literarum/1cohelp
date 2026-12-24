'use strict';

/**
 * Отрицания и «уже сделано» в заметках специалиста.
 *
 * «Переустановили КриптоПро — не помогло», «перезагрузку уже делали», «сертификат действующий»:
 * раньше такие слова просто искались как слова обращения, и помощник советовал ровно то, что
 * уже не помогло, или причину, которую клиент уже исключил. Здесь заметки разбираются по
 * предложениям:
 * - попытки — действие и исход «не помогло» (или «уже …» без исхода: раз клиент звонит, не
 *   помогло);
 * - исправное — «сертификат действующий», «лицензия оплачена», «носитель видит»
 *   (без «не» перед признаком).
 * Подсказки графа знаний (причины и действия) учитывают это: уже испробованные действия
 * уходят в «Уже пробовали», а причина, противоречащая исправному, опускается ниже.
 */

import { contentStems, errorCodes, quotedPhrases } from './novice-graph.js';

const B = '(?<![\\p{L}\\d])';

/** Действия, которые обычно пробуют сами: переустановка, перезагрузка, обновление… */
const ACTION_RE = new RegExp(
    `${B}(?:пере(?:устан|стави|ставл|загру|запус|подключ|настр|выпус|подпис|отправ|сохран|регистр|сформир|созда|пробова|выбра|провер)\\p{L}*|замен(?!а\\s+не)\\p{L}*|смени\\p{L}*|продли\\p{L}*|продлева\\p{L}*|откати\\p{L}*|скача\\p{L}*|обнов\\p{L}*|очист\\p{L}*|почист\\p{L}*|удал\\p{L}*|установ\\p{L}*|сброс\\p{L}*|переключ\\p{L}*|отключ\\p{L}*|включ\\p{L}*|добав\\p{L}*|провер\\p{L}*|пробовал\\p{L}*|делал\\p{L}*|сделал\\p{L}*|запуска\\p{L}*|запустил\\p{L}*|чистил\\p{L}*|меня\\p{L}*|поменял\\p{L}*)`,
    'iu',
);

/** Исход «не помогло». */
const FAIL_RE = new RegExp(
    `${B}(?:не\\s+помогл\\p{L}*|не\\s+помога\\p{L}*|без\\s+(?:изменений|результата|толку)|безрезультатно|вс[её]\\s+(?:равно|так\\s+же|также|то\\s+же)|та\\s+же\\s+ошибк\\p{L}*|ошибк\\p{L}*\\s+(?:осталась|остались|остается|остаётся|не\\s+ушла|повтор\\p{L}*)|не\\s+исправил\\p{L}*|не\\s+решил\\p{L}*|ничего\\s+не\\s+(?:дал\\p{L}*|измен\\p{L}*|поменял\\p{L}*)|не\\s+сработал\\p{L}*|проблема\\s+(?:осталась|остается|остаётся|сохран\\p{L}*)|(?:помогло\\s+)?ненадолго|результата\\s+нет)`,
    'iu',
);

/** «Уже» — сделано до звонка (исход неизвестен, но проблема осталась). */
const ALREADY_RE =
    /(?<![\p{L}\d])(?:уже|ранее|до\s+звонка|сам[аи]?\s+(?:пробовал|делал))(?![\p{L}\d])/iu;

/** Условие, вопрос, план: «если не поможет», «попробуйте переустановить». */
const NOT_DONE_RE =
    /(?<![\p{L}\d])(?:если|вдруг|может|попробуйте|попробуем|нужно|надо|необходимо|следует|сейчас\s+(?:сделаем|попробуем)|предложил\p{L}*|посоветовал\p{L}*|рекомендовал\p{L}*)(?![\p{L}\d])/iu;

/** Признак исправности после названия компонента. */
const END = '(?=\\s*(?:$|[,.;!)]|нормально|корректно|исправно|без\\s+ошиб))';
const OK_RE = new RegExp(
    `(?<![\\p{L}\\d])((?:не\\s+)?)(в\\s+(?:порядке|норме)|норм(?:ально|альный|альная|а)?(?![\\p{L}])|действующ\\p{L}*|действует|действителен|действительн\\p{L}*|исправ(?:ен|на|но|ный)|оплачен[аоы]?|актуальн\\p{L}*|подключ[её]н[аоы]?|установлен[аоы]?|не\\s+(?:ист[её]к|просроч|отозван)\\p{L}*|(?:работает|виден|видна|видно|видит(?:ся)?)${END})(?![\\p{L}\\d])`,
    'giu',
);
/** Вопрос, план, условие или отрицание в части — исправность не утверждается. */
const NOT_OK_RE =
    /(?<![\p{L}\d])(?:не(?!\s+(?:ист[её]к|просроч|отозван))|нет|ли|как|ранее|раньше|какой|какая|какие|какую|нужно|надо|должн\p{L}*|требует\p{L}*|если|заявлени\p{L}*|при)(?![\p{L}\d])/iu;

const NORM_RE = /(?<![\p{L}])норм\p{L}*/iu;
const PAST_BE_RE = /(?<![\p{L}])(?:был[аои]?|до\s+этого|уходил\p{L}*|работал\p{L}*)(?![\p{L}])/iu;
/** «Статусы не меняются», «программа не обновляется» — симптом, а не сделанное действие. */
function didAction(part) {
    return ACTION_RE.test(
        part.replace(/(?<![\p{L}])не\s+\p{L}+/giu, (m) => (FAIL_RE.test(m) ? m : ' ')),
    );
}

/** Основы, которые есть в любом описании исхода: по ним попытки не сравниваются. */
const NOISE = new Set(
    contentStems(
        'помогло помогает результат результата изменений ошибка ошибки осталась уже ранее пробовали делали сделали клиент клиента сам сама всё равно так же опять снова',
    ),
);

/** Компоненты, исправность которых часто называют. */
const COMPONENT_RE =
    /(?<![\p{L}\d])(сертификат\p{L}*|серт(?![\p{L}])|эцп|эп(?![\p{L}])|подпис\p{L}*|носител\p{L}*|токен\p{L}*|рутокен\p{L}*|флешк\p{L}*|лицензи\p{L}*|тариф\p{L}*|криптопро\p{L}*|крипто\s*про|крипт[аоуыой]+(?![\p{L}])|интернет\p{L}*|связь|мчд|доверенност\p{L}*|программ\p{L}*|1с|модул\p{L}*|плагин\p{L}*|браузер\p{L}*)/iu;

const splitSentences = (text) =>
    String(text ?? '')
        .split(/(?<=[.!?;])\s+|\n+/u)
        .map((s) => s.trim())
        .filter(Boolean);

/**
 * Часть предложения о самой попытке: от действия до исхода. «Клиент не может отправить,
 * сертификат норм, крипту уже переставлял — не помогло»: пробовали переустановку, а не
 * отправку и не сертификат.
 */
function attemptPart(s) {
    const parts = s.split(/(,\s*)/u);
    const from = parts.findIndex(didAction);
    if (from < 0) return s;
    let to = from;
    for (let i = from; i < parts.length; i++)
        if (didAction(parts[i]) || FAIL_RE.test(parts[i])) to = i;
    return parts
        .slice(from, to + 1)
        .join('')
        .trim();
}

/**
 * Разбор заметок: попытки и исправное.
 * @param {string} notes
 * @returns {{ tried: Array<{text:string, stems:string[], failed:boolean}>,
 *   ok: Array<{text:string, stems:string[]}> }}
 */
export function readAttempts(notes) {
    const tried = [];
    const ok = [];
    for (const s of splitSentences(notes)) {
        if (/\?\s*\)?$/.test(s)) continue;
        const failed = FAIL_RE.test(s);
        const already = ALREADY_RE.test(s);
        if (didAction(s) && (failed || already) && !(NOT_DONE_RE.test(s) && !failed)) {
            const text = attemptPart(s);
            const stems = contentStems(text).filter((x) => !NOISE.has(x));
            if (stems.length) tried.push({ text, stems, failed });
        }
        // «Сертификат действующий, носитель видит» — по частям через запятую и «и»; «проверили
        // сертификат, срок не истёк» — признак без названия относится к предыдущему компоненту.
        let last = null;
        for (const part of s.split(/,|\s+и\s+|\s+но\s+|\s+—\s+/u)) {
            const c = COMPONENT_RE.exec(part) || last;
            if (!c) continue;
            last = c;
            if (NOT_OK_RE.test(part)) continue;
            // «Всё норм», «у одной норм», «раньше было нормально» — не об этом компоненте сейчас.
            if (NORM_RE.test(part) && (!COMPONENT_RE.test(part) || PAST_BE_RE.test(part))) continue;
            OK_RE.lastIndex = 0;
            const good = OK_RE.test(part);
            // «не работает», «нет», «истёк» в той же части — не исправно.
            if (
                good &&
                !/(?<![\p{L}])(?:нет|истек\p{L}*|истёк\p{L}*|просроч\p{L}*|отозван\p{L}*|ошибк\p{L}*)(?![\p{L}])/iu.test(
                    part.replace(/не\s+(?:ист[её]к|просроч|отозван)\p{L}*/giu, ''),
                )
            )
                ok.push({ text: part.trim(), stems: contentStems(c[1]) });
        }
    }
    return { tried, ok };
}

/**
 * Одно слово в разных формах: «переустановите» и «переустановили», «переустановка» — основы
 * совпадают, кроме окончания глагола (общее начало от 5 знаков, расхождение не больше 3).
 */
function sameRoot(a, b) {
    if (a === b) return true;
    let p = 0;
    while (p < a.length && p < b.length && a[p] === b[p]) p++;
    return p >= 5 && p >= Math.min(a.length, b.length) - 3;
}

/** Сколько значимых основ действия названо в попытке, и какая это доля. */
function covered(actionStems, attempt) {
    const a = actionStems.filter((x) => !NOISE.has(x));
    let n = 0;
    for (const x of a) if (attempt.stems.some((y) => sameRoot(x, y))) n++;
    return { n, share: a.length ? n / a.length : 0, of: a.length };
}

/**
 * То же ли действие названо в попытке: большая часть значимых основ (и не меньше двух, если их
 * столько есть).
 */
export function actionCovered(action, attempt) {
    const c = covered(contentStems(action), attempt);
    return c.share >= 0.6 && c.n >= Math.min(2, c.of);
}

/** Причина говорит о неисправности компонента, который в заметках назван исправным. */
const BROKEN_RE =
    /(?<![\p{L}])(?:не\s+\p{L}+|нет|истек\p{L}*|истёк\p{L}*|просроч\p{L}*|отсутств\p{L}*|отозван\p{L}*|не\s+виден|неисправ\p{L}*|недействит\p{L}*|не\s+оплачен\p{L}*)(?![\p{L}])/iu;

/**
 * Учесть попытки и исправное в причинах и действиях графа: испробованные действия — отдельно
 * (`tried`), причина без новых действий и причина, противоречащая исправному, — ниже.
 * @param {Array<{cause?:string, actions:string[], score:number, why:string[]}>} causes
 * @param {ReturnType<typeof readAttempts>} att
 */
export function applyAttempts(causes, att) {
    if (!att || (!att.tried.length && !att.ok.length)) return causes;
    const out = causes.map((c) => {
        const fresh = [];
        const tried = [];
        for (const a of c.actions || []) {
            const hit = att.tried.some((t) => actionCovered(a, t));
            (hit ? tried : fresh).push(a);
        }
        let score = c.score;
        const why = [...(c.why || [])];
        if (tried.length) {
            why.push('уже пробовали');
            // Всё, что советует эта связь, уже сделано — новой пользы мало.
            if (!fresh.length) score *= c.cause ? 0.6 : 0.35;
        }
        const causeStems = new Set(contentStems(c.cause || ''));
        if (
            c.cause &&
            BROKEN_RE.test(c.cause) &&
            att.ok.some((o) => o.stems.some((x) => causeStems.has(x)))
        ) {
            score *= 0.4;
            why.push('противоречит заметкам');
        }
        return tried.length || score !== c.score
            ? { ...c, actions: fresh, tried, score: Math.round(score * 100) / 100, why }
            : c;
    });
    return out.sort((a, b) => b.score - a.score);
}

/**
 * Текст заметок для смысловой модели: последние max знаков, а коды ошибок и тексты ошибок в
 * кавычках из начала длинных заметок добавляются в начало — иначе они терялись при обрезке.
 */
export function focusText(notes, max) {
    const s = String(notes ?? '');
    if (s.length <= max) return s.trim();
    const tail = s.slice(-max);
    const codes = errorCodes(s);
    const lost = [
        // «0x80090016» и «80090016» — один код.
        ...codes.filter(
            (c) => !tail.toLowerCase().includes(c) && !codes.some((o) => o !== c && o.includes(c)),
        ),
        ...quotedPhrases(s)
            .filter((q) => !tail.includes(q))
            .map((q) => `«${q}»`),
    ];
    if (!lost.length) return tail.trim();
    // Целыми кодами и цитатами, не больше трети окна.
    let head = '';
    for (const x of lost) {
        const next = head ? `${head}. ${x}` : x;
        if (next.length > max / 3) break;
        head = next;
    }
    if (!head) return tail.trim();
    return `${head}\n${tail.slice(head.length + 1)}`.trim();
}
