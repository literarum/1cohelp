'use strict';

/**
 * Переписывание «кривых» поисковых запросов в варианты, которые есть в индексе.
 * Чистые функции без DOM и БД — для глобального поиска и поиска внутри разделов.
 *
 * - транслит: «kriptopro» → «криптопро», «rutoken» → «рутокен»;
 * - телефон: «8 912 345-67-89», «+7(912)…» → «9123456789»;
 * - склейка слов: «крипто про» → «криптопро» (если такое слово известно);
 * - слияние ранжированных списков (Reciprocal Rank Fusion).
 */

const MULTI = [
    ['shch', 'щ'],
    ['sch', 'щ'],
    ['tsch', 'ч'],
    ['zh', 'ж'],
    ['kh', 'х'],
    ['ts', 'ц'],
    ['tz', 'ц'],
    ['ch', 'ч'],
    ['sh', 'ш'],
    ['yu', 'ю'],
    ['ju', 'ю'],
    ['ya', 'я'],
    ['ja', 'я'],
    ['yo', 'ё'],
    ['jo', 'ё'],
    ['ye', 'е'],
    ['ck', 'к'],
    ['ph', 'ф'],
    ['th', 'т'],
    ['ks', 'кс'],
];

const SINGLE = {
    a: 'а',
    b: 'б',
    c: 'к',
    d: 'д',
    e: 'е',
    f: 'ф',
    g: 'г',
    h: 'х',
    i: 'и',
    j: 'дж',
    k: 'к',
    l: 'л',
    m: 'м',
    n: 'н',
    o: 'о',
    p: 'п',
    q: 'к',
    r: 'р',
    s: 'с',
    t: 'т',
    u: 'у',
    v: 'в',
    w: 'в',
    x: 'кс',
    z: 'з',
};

const VOWELS = new Set(['a', 'e', 'i', 'o', 'u', 'y']);

function translitWord(w) {
    let out = '';
    let i = 0;
    while (i < w.length) {
        let matched = false;
        for (const [lat, cyr] of MULTI) {
            if (w.startsWith(lat, i)) {
                out += cyr;
                i += lat.length;
                matched = true;
                break;
            }
        }
        if (matched) continue;
        const ch = w[i];
        if (ch === 'y') {
            // y между согласными — «и» (cryptopro → криптопро), иначе «й»/«ы».
            const prev = w[i - 1];
            const next = w[i + 1];
            if (prev && next && !VOWELS.has(prev) && !VOWELS.has(next)) out += 'и';
            else if (!next) out += prev && !VOWELS.has(prev) ? 'ы' : 'й';
            else out += 'й';
        } else if (ch === 'c' && /[eiy]/.test(w[i + 1] || '')) {
            out += 'ц';
        } else {
            out += SINGLE[ch] ?? ch;
        }
        i++;
    }
    return out;
}

/**
 * Латиница → кириллица по-русски (только для слов из латинских букв; URL, коды и смешанные
 * строки не трогаются). Возвращает '' если переписывать нечего.
 * @param {string} query
 * @returns {string}
 */
export function transliterateLatinQuery(query) {
    const s = String(query || '').toLowerCase().trim();
    if (!s || /[а-яё]/.test(s) || !/[a-z]{3,}/.test(s)) return '';
    if (/https?:|www\.|@|\.[a-z]{2,4}(\/|$)|[/\\]/.test(s)) return '';
    const out = s.replace(/[a-z]+/g, (w) => (w.length >= 3 ? translitWord(w) : w));
    return out === s ? '' : out;
}

/**
 * Если запрос похож на номер телефона — нормализованные цифры (10 цифр без 7/8),
 * иначе ''. Номера ИНН/кодов (без разделителей и не 11/10 цифр «под телефон») не трогает.
 * @param {string} query
 * @returns {string}
 */
export function normalizePhoneQuery(query) {
    const s = String(query || '').trim();
    if (!/^[+\d\s().\-]{7,}$/.test(s)) return '';
    const d = s.replace(/\D/g, '');
    if (d.length === 11 && /^[78]9/.test(d)) return d.slice(1);
    const hasSeparators = /[\s().\-+]/.test(s);
    if (hasSeparators && d.length >= 7 && d.length <= 12) return d;
    return '';
}

/**
 * Варианты склейки соседних слов: «крипто про лицензия» → «криптопро лицензия».
 * @param {string[]} words слова запроса (уже нормализованные)
 * @param {(w:string)=>boolean} isKnown есть ли склейка в словаре
 * @returns {string[]} переписанные запросы (не больше трёх)
 */
export function joinAdjacentWordVariants(words, isKnown) {
    const out = [];
    if (!Array.isArray(words) || words.length < 2) return out;
    for (let i = 0; i < words.length - 1 && out.length < 3; i++) {
        const a = words[i];
        const b = words[i + 1];
        if (!a || !b || a.length + b.length < 5) continue;
        const joined = a + b;
        if (isKnown(joined)) {
            out.push([...words.slice(0, i), joined, ...words.slice(i + 2)].join(' '));
        }
    }
    return out;
}

/**
 * Reciprocal Rank Fusion: несколько ранжированных списков → один.
 * @template T
 * @param {Array<{ items: T[], weight?: number }>} lists
 * @param {(item:T)=>string} keyOf
 * @param {number} [k]
 * @returns {Array<{ key:string, item:T, score:number, sources:number[] }>}
 */
export function fuseRankedLists(lists, keyOf, k = 60) {
    const acc = new Map();
    lists.forEach((list, li) => {
        const w = list.weight ?? 1;
        (list.items || []).forEach((item, rank) => {
            const key = keyOf(item);
            if (!key) return;
            let e = acc.get(key);
            if (!e) {
                e = { key, item, score: 0, sources: [] };
                acc.set(key, e);
            }
            e.score += w / (k + rank + 1);
            if (!e.sources.includes(li)) e.sources.push(li);
        });
    });
    return [...acc.values()].sort((a, b) => b.score - a.score);
}

/**
 * Текст, который теряется при простом снятии тегов: подписи к рисункам (figcaption),
 * alt/title картинок и ссылок. Без DOM — регулярными выражениями.
 * @param {string} html
 * @returns {string}
 */
export function extractRichMediaText(html) {
    if (typeof html !== 'string' || html.indexOf('<') < 0) return '';
    const parts = [];
    const decode = (t) =>
        t
            .replace(/<[^>]*>/g, ' ')
            .replace(/&nbsp;/g, ' ')
            .replace(/&quot;/g, '"')
            .replace(/&laquo;|&raquo;/g, '"')
            .replace(/&amp;/g, '&')
            .replace(/\s+/g, ' ')
            .trim();
    for (const m of html.matchAll(/<figcaption[^>]*>([\s\S]*?)<\/figcaption>/gi)) {
        const t = decode(m[1]);
        if (t) parts.push(t);
    }
    for (const m of html.matchAll(/\s(?:alt|title|aria-label)\s*=\s*"([^"]{2,300})"/gi)) {
        const t = decode(m[1]);
        if (t) parts.push(t);
    }
    return [...new Set(parts)].join(' ');
}

/**
 * Цифры телефонов во всех привычных записях: «+7 (912) 345-67-89» находится по
 * «89123456789», «79123456789», «9123456789» и по началу номера.
 * @param {string} text
 * @returns {string[]}
 */
export function phoneDigitVariants(text) {
    if (typeof text !== 'string' || !/\d/.test(text)) return [];
    const out = new Set();
    const re = /(?:\+?\d[\d\s().\-]{6,}\d)/g;
    for (const m of text.matchAll(re)) {
        const d = m[0].replace(/\D/g, '');
        if (d.length === 11 && /^[78]/.test(d)) {
            const core = d.slice(1);
            out.add(core);
            out.add('7' + core);
            out.add('8' + core);
        } else if (d.length === 10 && /^9/.test(d)) {
            out.add(d);
            out.add('7' + d);
            out.add('8' + d);
        } else if (d.length >= 7 && d.length <= 12) {
            out.add(d);
        }
    }
    return [...out];
}
