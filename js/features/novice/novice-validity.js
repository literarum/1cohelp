'use strict';

/**
 * Действует ли материал: только то, что сказано в нём самом (архитектура, 17.1).
 *
 * Возраст статьи ничего не доказывает: старая инструкция может работать, а вчерашняя памятка —
 * относиться к уже закончившемуся сбою. Поэтому статус берётся из текста и названия:
 * «OLD …», «статья не актуальна», «инструкция действует до 01.09.2024», «заменена статьёй «…»».
 * Если ничего не сказано — статус «неизвестно», и материал не считается ни действующим,
 * ни устаревшим. Отдельно извлекаются версии программ, для которых материал написан.
 */

const MONTHS = 'янв фев мар апр ма[йя] июн июл авг сен окт ноя дек'
    .split(' ')
    .map((x) => new RegExp(`^${x}`, 'iu'));

const DATE = String.raw`(\d{1,2}\.\d{1,2}\.(?:\d{4}|\d{2})(?!\d)|\d{1,2}\s+(?:янв|фев|мар|апр|ма[йя]|июн|июл|авг|сен|окт|ноя|дек)\p{L}*\s+\d{4})`;
/** О самой статье, а не о сертификате или тарифе. */
const SUBJECT = String.raw`(?:стать\p{L}*|инструкци\p{L}*|информаци\p{L}*|памятк\p{L}*|объявлени\p{L}*|материал\p{L}*|раздел\p{L}*|страниц\p{L}*|порядок)`;

const OLD_TITLE_RE = /^\s*(?:\[?old\]?(?![\p{L}])|\(?(?:устарел\p{L}*|архив)\)?\s*[:.—-])/iu;
const OLD_TEXT_RE = new RegExp(
    String.raw`(?<![\p{L}])${SUBJECT}[^.\n]{0,50}?(?:не\s?актуальн\p{L}*|устарел\p{L}*|утратил\p{L}*\s+силу|больше\s+не\s+(?:действует|применяется|используется)|перенесен\p{L}*\s+в\s+архив)`,
    'iu',
);
const SPAN_RE = new RegExp(
    String.raw`(?:(?<![\p{L}])${SUBJECT}[^.\n]{0,30}?|(?:^|\n|\()\s*)(?:актуальн\p{L}*|действу\p{L}*|действительн\p{L}*|применя\p{L}*)\s+(с|до|по|на)\s+${DATE}(?:\s*(?:г\.?|года)?\s*(до|по)\s+${DATE})?`,
    'iu',
);
const REPLACED_RE = new RegExp(
    String.raw`(?:(?<![\p{L}])(?:заменен\p{L}*|заменён\p{L}*)\s+(?:на\s+)?(?:(?:нов\p{L}*|актуальн\p{L}*)\s+)?${SUBJECT}|(?<![\p{L}])(?:актуальн\p{L}*|нов\p{L}*)\s+(?:верси\p{L}*\s+)?${SUBJECT}(?:\s+(?:находится|доступна|размещена|тут|здесь))?|(?<![\p{L}])(?:смотрите|см\.?)\s+(?:актуальн\p{L}*|нов\p{L}*)\s+${SUBJECT})\s*[:—-]?\s*(?:[«"“]([^»"”\n]{6,200})[»"”]|\[([^\]\n]{6,200})\])`,
    'iu',
);

/** Программы, у которых версия меняет порядок действий. */
const PRODUCTS = [
    ['bp', 'БП', String.raw`бп|бухгалтери\p{L}*(?:\s+предприяти\p{L}*)?`],
    ['zup', 'ЗУП', String.raw`зуп|зарплат\p{L}*\s+и\s+управлени\p{L}*\s+персонал\p{L}*`],
    ['bgu', 'БГУ', String.raw`бгу`],
    ['unf', 'УНФ', String.raw`унф`],
    ['erp', 'ERP', String.raw`erp`],
    ['csp', 'КриптоПро CSP', String.raw`(?:крипто\s?про\s+)?csp`],
    ['plat', 'Платформа', String.raw`платформ\p{L}*(?:\s+1[сc])?`],
].map(([id, label, src]) => [
    id,
    label,
    new RegExp(
        String.raw`(?<![\p{L}\d])(?:${src})(?![\p{L}])[»"”\s,(]*(?:(?:ред(?:акци\p{L}*|\.)?|верси\p{L}*|релиз\p{L}*|r\d+)\s*)*(\d{1,2}(?:\.\d{1,5})${id === 'csp' ? '*' : '+'})(?![\d])`,
        'giu',
    ),
]);

/**
 * Версии программ в тексте: «БП 3.0», «ЗУП, редакция 3.1», «CSP 5», «платформа 8.3.9».
 * @returns {Array<{id:string, label:string, version:string}>}
 */
export function productVersions(text) {
    const t = String(text ?? '');
    const out = [];
    for (const [id, label, re] of PRODUCTS) {
        for (const m of t.matchAll(re)) {
            if (!out.some((x) => x.id === id && x.version === m[1]))
                out.push({ id, label, version: m[1] });
        }
    }
    return out;
}

/** Поколение программы: у платформы важны две цифры (8.2 ↔ 8.3), у остальных — первая. */
const generation = (v) =>
    v.version
        .split('.')
        .slice(0, v.id === 'plat' ? 2 : 1)
        .join('.');

/**
 * Материал написан для другого поколения той же программы.
 * @returns {null | {label:string, material:string, client:string}}
 */
export function versionMismatch(client = [], material = []) {
    for (const id of new Set(client.map((v) => v.id))) {
        const c = client.filter((v) => v.id === id);
        const m = material.filter((v) => v.id === id);
        if (!m.length || c.some((x) => m.some((y) => generation(x) === generation(y)))) continue;
        return { label: c[0].label, material: m[0].version, client: c[0].version };
    }
    return null;
}

/** «01.09.2024», «27.05.26», «1 октября 2019» → миллисекунды начала дня (UTC). */
function parseDate(s) {
    const n = /^(\d{1,2})\.(\d{1,2})\.(\d{2,4})$/.exec(s);
    let d;
    let m;
    let y;
    if (n) {
        d = +n[1];
        m = +n[2] - 1;
        y = +n[3] < 100 ? 2000 + +n[3] : +n[3];
    } else {
        const w = /^(\d{1,2})\s+(\p{L}+)\s+(\d{4})$/u.exec(s);
        if (!w) return null;
        d = +w[1];
        m = MONTHS.findIndex((re) => re.test(w[2]));
        y = +w[3];
    }
    if (m < 0 || m > 11 || d < 1 || d > 31) return null;
    return Date.UTC(y, m, d);
}

const DAY = 86400000;

/**
 * Что сам материал говорит о своей применимости.
 * @param {{title?:string, text?:string}} m
 * @param {number} [now]
 * @returns {{status:'actual'|'historical'|'unknown', reason:string, replacedBy:string,
 *   versions:Array<{id:string,label:string,version:string}>}}
 */
export function materialValidity(m, now = Date.now()) {
    const title = String(m?.title || '');
    // О своей применимости статья говорит в начале; дальше речь о сертификатах и программах.
    const head = String(m?.text || '').slice(0, 700);
    const replacedBy = (([, a, b] = []) => (a || b || '').trim())(REPLACED_RE.exec(head) || []);
    const own = productVersions(title);
    const versions = own.length ? own : productVersions(head);
    const out = (status, reason) => ({
        status,
        reason,
        replacedBy,
        versions,
    });
    if (OLD_TITLE_RE.test(title)) return out('historical', 'помечена в базе как старая');
    if (OLD_TEXT_RE.test(head))
        return out('historical', 'в самой статье сказано, что она устарела');
    const span = SPAN_RE.exec(head);
    if (span) {
        const [, prep, first, , second] = span;
        const from = prep === 'с' || prep === 'на' ? parseDate(first) : null;
        const untilText = second || (prep === 'до' || prep === 'по' ? first : '');
        const until = untilText ? parseDate(untilText) : null;
        if (until != null && until + DAY <= now)
            return out('historical', `действовала до ${untilText}`);
        if (from != null && from > now) return out('unknown', `начнёт действовать с ${first}`);
        if (until != null) return out('actual', `действует до ${untilText}`);
        // «Актуально на дату» — это дата проверки, а не обещание, что ничего не изменилось.
        if (from != null)
            return prep === 'на'
                ? out('unknown', `проверена ${first}`)
                : out('actual', `действует с ${first}`);
    }
    return out(replacedBy ? 'historical' : 'unknown', replacedBy ? 'заменена другой статьёй' : '');
}

const titleKey = (t) =>
    String(t || '')
        .toLowerCase()
        .replace(OLD_TITLE_RE, '')
        .replace(/\(\d+\/\d+\)\s*$/, '')
        .replace(/[^\p{L}\d]+/gu, ' ')
        .trim();

/**
 * Чем заменён устаревший материал: названная в нём статья или действующая с тем же названием
 * («OLD Обновление статуса» → «Обновление статуса»). Записывает m.replacement.
 * @param {Array<object>} materials — с полем validity (у статей базы знаний)
 */
export function linkReplacements(materials) {
    const byTitle = new Map();
    for (const m of materials) {
        if (!m.validity || m.validity.status === 'historical') continue;
        const k = titleKey(m.title);
        if (k && !byTitle.has(k)) byTitle.set(k, m);
    }
    let linked = 0;
    for (const m of materials) {
        if (m.validity?.status !== 'historical') continue;
        const to = byTitle.get(titleKey(m.validity.replacedBy)) || byTitle.get(titleKey(m.title));
        if (!to) continue;
        m.replacement = {
            key: to.key,
            title: to.title,
            ...(to.url ? { url: to.url } : {}),
            ...(to.href ? { href: to.href } : {}),
            why: 'Действующая статья вместо этой',
        };
        linked++;
    }
    return linked;
}
