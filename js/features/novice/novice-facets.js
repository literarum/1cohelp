'use strict';

/**
 * Многомерная классификация обращений и материалов.
 *
 * Раньше обращение получало одну общую тему из распределения (TopicModel), где ведомства,
 * процессы и категории ошибок конкурировали друг с другом. Обращение «ЕФС-1 подписывается, но
 * при отправке ошибка 401» одновременно относится к СФР, к документу ЕФС-1, к операции
 * отправки, к ошибке с кодом — это независимые измерения. Здесь каждое измерение определяется
 * отдельно (несколько значений сразу — нормально), и по всей комбинации проверяется, подходит
 * ли материал к обращению (novice-applicability.js).
 *
 * Измерения: ведомство, документ, операция (этап работы клиента), компонент, продукт,
 * симптом, коды ошибок. Признаки — словари предметной области (те же, что в карточке случая,
 * novice-case.js) и коды ошибок из текста. Ничего не берётся извне: только текст заметок или
 * материала.
 */

import {
    AGENCY_RE,
    DOCS,
    STAGES,
    clausesOf,
    RESOLVED_RE,
    NOT_RESOLVED_RE,
    readCase,
} from './novice-case.js';
import { productVersions } from './novice-validity.js';
import { errorCodes } from './novice-graph.js';

const W = (src) => new RegExp(`(?<![\\p{L}\\d])(?:${src})(?![\\p{L}])`, 'iu');
const L = '\\p{L}*';

/** Компоненты, в которых бывает причина: криптопровайдер, сертификат, носитель, МЧД… */
const COMPONENTS = [
    [
        'crypto',
        W(
            `криптопро${L}|крипто\\s*про|крипт[ауеы]|крипт[оу]й|csp|vipnet|випнет${L}|криптопровайдер${L}|скзи|сигнал-ком${L}`,
        ),
    ],
    ['cert', W(`сертификат${L}|серт|кэп|эцп|квалифицированн${L}\\s+подпис${L}`)],
    ['token', W(`рутокен${L}|токен${L}|носител${L}|флешк${L}|jacarta|джакарт${L}|етокен${L}`)],
    ['mchd', W(`мчд|машиночитаем${L}\\s+доверенност${L}|доверенност${L}`)],
    ['plugin', W(`плагин${L}|браузер${L}|расширени${L}\\s+(?:для\\s+)?браузер${L}`)],
    [
        'config',
        W(`конфигурац${L}|релиз${L}|платформ${L}\\s+1с|обновлени${L}\\s+1с|бп\\s*3|зуп|унф`),
    ],
    [
        'network',
        W(
            `интернет${L}|прокси|антивирус${L}|брандмауэр${L}|фаервол${L}|соединени${L}|ssl|tls|порт${L}`,
        ),
    ],
    ['license', W(`лиценз${L}|тариф${L}|оплат${L}\\s+(?:сервис|услуг|тариф)${L}`)],
    ['subscription', W(`подписк${L}\\s+на\\s+оператор${L}|подписан${L}\\s+на\\s+оператор${L}`)],
];

/** Продукты и среды. */
const PRODUCTS = [
    ['1co', W(`1с[-\\s]?отч[её]тност${L}|1со|1c-отч${L}|1с-отч${L}`)],
    ['fresh', W(`фреш|fresh|1с:фреш|облак${L}\\s+1с`)],
    [
        'web',
        W(
            `веб[-\\s]?(?:верси|отч|кабинет)${L}|онлайн[-\\s]?верси${L}|личн${L}\\s+кабинет${L}|лк(?![\\p{L}])`,
        ),
    ],
    ['edo', W(`эдо|документооборот${L}\\s+с\\s+контрагент${L}|контрагент${L}|роуминг${L}`)],
];

/** Характер неисправности. */
const SYMPTOMS = [
    ['error', W(`ошибк${L}|сбой${L}|крит${L}|исключени${L}`)],
    ['hang', W(`висит|висят|завис${L}|не\\s+меня${L}|долго\\s+(?:нет|не)|в\\s+обработке`)],
    [
        'noresponse',
        W(
            `нет\\s+(?:ответ|квитанц|протокол|извещ|подтвержд)${L}|не\\s+(?:приход|приш|поступа|доход|дош)${L}`,
        ),
    ],
    [
        'reject',
        W(`отказ${L}|отклон${L}|не\\s+принят${L}|не\\s+прош${L}|отрицательн${L}\\s+протокол${L}`),
    ],
    ['invisible', W(`не\\s+(?:вид|определя|отобража)${L}|пропал${L}`)],
];

/**
 * Срок действия сертификата или доверенности: «просрочен», «истёк» — просроченный;
 * «действующий», «не просрочен», «срок ещё полгода» — действующий. Отрицание меняет значение
 * на противоположное, поэтому «не просрочен» не считается «просрочен».
 */
const EXPIRED_RE =
    /(?<![\p{L}])(?<!не\s{1,3})(?:просроч\p{L}*|истёк\p{L}*|истек(?:ла|ло|ли|ший|шего|шим)?|закончил\p{L}*\s+срок\p{L}*|срок\p{L}*\s+(?:действия\s+)?(?:истёк|истек\p{L}*|закончил\p{L}*|вышел))(?![\p{L}])/iu;
const VALID_RE =
    /(?<![\p{L}])(?:действующ\p{L}*|действител\p{L}*|ещё\s+действ\p{L}*|еще\s+действ\p{L}*|не\s{1,3}(?:просроч\p{L}*|истёк\p{L}*|истек\p{L}*)|срок\p{L}*\s+(?:действия\s+)?ещё|срок\p{L}*\s+(?:действия\s+)?еще)(?![\p{L}])/iu;

function validityOf(t) {
    const expired = EXPIRED_RE.test(t);
    const valid = VALID_RE.test(t);
    if (expired === valid) return new Set();
    return new Set([expired ? 'expired' : 'valid']);
}

/** Измерения в порядке важности (для объяснения и обучения). */
export const DIMENSIONS = Object.freeze([
    'agency',
    'doc',
    'stage',
    'component',
    'product',
    'symptom',
    'validity',
    'codes',
]);

export const DIMENSION_LABELS = Object.freeze({
    agency: 'ведомство',
    doc: 'документ',
    stage: 'операция',
    component: 'компонент',
    product: 'продукт',
    symptom: 'симптом',
    validity: 'срок действия',
    codes: 'код ошибки',
});

/** «Ошибка 401», «код 403»: трёхзначный номер сразу после слова «ошибка» (годы — четыре цифры). */
const SHORT_CODE_RE = /(?<![\p{L}])(?:ошибк\p{L}*|код\p{L}*)\s*№?\s*(\d{3})(?!\d|[.,]\d)/giu;

/** Коды ошибок: длинные и шестнадцатеричные (novice-graph.js) и трёхзначные после «ошибка». */
export function codesOf(text) {
    // Номера страниц в адресах (…/pages/134122164) — не коды ошибок.
    const t = String(text ?? '').replace(/https?:\/\/\S+|www\.\S+/giu, ' ');
    const out = new Set(errorCodes(t));
    SHORT_CODE_RE.lastIndex = 0;
    let m;
    while ((m = SHORT_CODE_RE.exec(t))) out.add(m[1]);
    return out;
}

const matchAll = (list, t, within) => {
    const out = new Set();
    if (within && !within.size) return out;
    for (const [id, re] of list) if ((!within || within.has(id)) && re.test(t)) out.add(id);
    return out;
};

/**
 * Все измерения текста (материала или заметок). Значений в измерении может быть несколько.
 * @param {string} text
 * @param {ReturnType<typeof facetsOf>} [within] измерения текста, частью которого этот является:
 *   чего нет в целом, того нет и в части
 * @returns {{agency:Set<string>, doc:Set<string>, stage:Set<string>, component:Set<string>,
 *   product:Set<string>, symptom:Set<string>, validity:Set<string>, codes:Set<string>}}
 */
export function facetsOf(text, within) {
    const t = String(text ?? '').replace(/\s+/g, ' ');
    const doc = new Set();
    const agency = new Set();
    // Ведомства, названные прямо, — главнее ведомства документа: «Требования СФР» — не
    // требование ФНС.
    const named = new Set();
    for (const [id, re] of AGENCY_RE) if (re.test(t)) named.add(id);
    const fits = (ag) =>
        !named.size ||
        named.has(ag) ||
        (named.has('sfr') && (ag === 'pfr' || ag === 'fss')) ||
        (ag === 'pfr' && named.has('pfr')) ||
        ![...named].some((n) => n !== 'other');
    for (const [id, , ag, , re] of DOCS)
        if (re.test(t) && fits(ag)) {
            doc.add(id);
            agency.add(ag);
        }
    // «НДФЛ» в «6-НДФЛ» — один документ.
    if (doc.has('ndfl6')) doc.delete('ndfl');
    for (const id of named) agency.add(id);
    return {
        agency,
        doc,
        versions: productVersions(t),
        stage: matchAll(STAGES, t, within?.stage),
        component: matchAll(COMPONENTS, t, within?.component),
        product: matchAll(PRODUCTS, t, within?.product),
        symptom: matchAll(SYMPTOMS, t, within?.symptom),
        validity: validityOf(t),
        codes: codesOf(t),
    };
}

/**
 * Подготовка словарей измерений частями. Первое применение каждого из сотни регулярных выражений
 * — их компиляция (на реальной базе ~0,2 с подряд на первом материале); здесь они компилируются
 * по одному с отдачей управления (yieldFn) между частями, и интерфейс не замирает.
 */
export async function warmFacets(yieldFn, sliceMs = 8) {
    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const sample = 'ошибка 123 при отправке';
    const regexes = [];
    for (const list of [AGENCY_RE, DOCS, STAGES, COMPONENTS, PRODUCTS, SYMPTOMS])
        for (const row of list)
            for (const x of Array.isArray(row) ? row : [row])
                if (x instanceof RegExp) regexes.push(x);
    regexes.push(EXPIRED_RE, VALID_RE);
    let t = now();
    for (const re of regexes) {
        re.lastIndex = 0;
        re.test(sample);
        re.lastIndex = 0;
        if (yieldFn && now() - t > sliceMs) {
            await yieldFn();
            t = now();
        }
    }
    codesOf(sample);
    if (yieldFn) await yieldFn();
    readCase(sample);
}

/**
 * Измерения материала: название весомее текста. Длинная статья упоминает «всё сразу», поэтому
 * для применимости берутся название и начало текста (там, где описано, о чём статья).
 * @param {{title?:string, text?:string}} m
 */
export function materialFacets(m) {
    const title = String(m?.title || '');
    const head = String(m?.text || '').slice(0, 900);
    const all = facetsOf(`${title}\n${head}`);
    const inTitle = facetsOf(title, all);
    return { ...all, title: inTitle };
}

/**
 * Измерения обращения: части «с этим всё в порядке» («ЕФС-1 уже принят») и решённое в
 * прошлом не определяют текущую проблему.
 * @param {string} notes
 */
export function caseFacets(notes) {
    const t = String(notes ?? '').replace(/\s+/g, ' ');
    const live = clausesOf(t)
        .filter((c) => !(RESOLVED_RE.test(c) && !NOT_RESOLVED_RE.test(c)))
        .join(', ');
    const f = facetsOf(live || t);
    // Ведомство, документы и направление — как в карточке случая: там учтены принятые
    // документы, частные формы и «ФСС утверждают, что отправили» (обращение — о получении).
    // Номер версии — из целого текста: деление на части разрывает «3.0» по точке.
    f.versions = productVersions(t);
    const c = readCase(t);
    if (c.agency) f.agency = new Set([c.agency]);
    else if (f.agency.has('sfr') && (f.agency.has('pfr') || f.agency.has('fss')))
        f.agency.delete('sfr');
    if (c.docs.length) f.doc = new Set(c.docs.map((d) => d.id));
    // Направление: прямо названное действие главнее вида документа («отправляла ответ на
    // входящий запрос» — отправка).
    f.direction =
        c.stage === 'send' || c.stage === 'sent'
            ? 'out'
            : c.stage === 'receive'
              ? 'in'
              : c.direction;
    return f;
}

/** Краткая подпись измерений для объяснения («СФР · ЕФС-1 · отправка · код 401»). */
export function facetSummary(f) {
    if (!f) return [];
    const out = [];
    for (const d of DIMENSIONS) {
        const v = f[d];
        if (v && v.size) out.push(`${DIMENSION_LABELS[d]}: ${[...v].join(', ')}`);
    }
    return out;
}
