'use strict';

/**
 * Обработка текста — единые правила для всего приложения. Без DOM: работает и в потоках.
 *
 * escapeHtml   — вставка в разметку, в том числе в значения атрибутов.
 * escapeRegExp — вставка в регулярное выражение.
 * htmlToLine   — HTML → одна строка текста (поиск, подписи, краткие описания).
 * htmlToLines  — то же с сохранением строк.
 * fold         — «свернуть» для сравнения: регистр, ё/е, невидимые знаки, составные буквы.
 * foldKey      — fold и одинарные пробелы: ключ для сравнения и поиска повторов.
 * squash       — одинарные пробелы.
 * sentences    — предложения.
 * editDistance — число опечаток между словами.
 */

const HTML_CHARS = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Экранирование для HTML. Кавычки — тоже: значение можно вставлять в атрибут. */
export function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => HTML_CHARS[c]);
}

export function escapeRegExp(value) {
    return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function squash(value) {
    return String(value ?? '')
        .replace(/\s+/g, ' ')
        .trim();
}

// ------------------------------------------------------------------------------- HTML → текст

const ENTITIES = {
    nbsp: ' ',
    ensp: ' ',
    emsp: ' ',
    thinsp: ' ',
    shy: '',
    zwnj: '',
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    laquo: '«',
    raquo: '»',
    bdquo: '„',
    ldquo: '“',
    rdquo: '”',
    lsquo: '‘',
    rsquo: '’',
    mdash: '—',
    ndash: '–',
    minus: '−',
    hellip: '…',
    bull: '•',
    middot: '·',
    deg: '°',
    sect: '§',
    copy: '©',
    reg: '®',
    trade: '™',
    times: '×',
    euro: '€',
    larr: '←',
    rarr: '→',
};

/** HTML-сущности → знаки, за один проход: «&amp;lt;» → «&lt;», а не «<». */
export function decodeEntities(value) {
    const s = String(value ?? '');
    if (!s.includes('&')) return s;
    return s.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));/gi, (all, dec, hex, name) => {
        if (name) return ENTITIES[name.toLowerCase()] ?? all;
        const code = dec ? Number(dec) : parseInt(hex, 16);
        if (code === 160) return ' ';
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    });
}

/** Тег или комментарий. «5 < 10», «<ИНН>» и адрес «<name@site.ru>» — обычный текст. */
const TAG_RE = /<!--[\s\S]*?-->|<\/?[a-z!](?![\w.+-]*@)[^>]*>/gi;
const HIDDEN_RE = /<(script|style|head|noscript)\b[\s\S]*?<\/\1\s*>/gi;

export function stripTags(value, by = ' ') {
    const s = String(value ?? '');
    return s.includes('<') ? s.replace(HIDDEN_RE, by).replace(TAG_RE, by) : s;
}

export function htmlToLine(html) {
    if (typeof html !== 'string') return '';
    return squash(decodeEntities(stripTags(html)));
}

export function htmlToLines(html) {
    if (typeof html !== 'string') return '';
    const s = html.replace(
        /<br\b[^>]*>|<\/(?:p|div|li|tr|h[1-6]|ul|ol|table|section|article|blockquote|pre)\s*>/gi,
        '\n',
    );
    return decodeEntities(stripTags(s))
        .replace(/[^\S\n]+/g, ' ')
        .replace(/ ?\n ?/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

// ---------------------------------------------------------------------------------- сравнение

/** Мягкий перенос, пробел нулевой ширины и отдельно записанные «й»/«ё» (Mac, часть PDF). */
const ODD_RE = /[\u00ad\u0300-\u036f\u200b-\u200d\u2060\ufeff]/;
const ODD_ALL_RE = /[\u00ad\u0300-\u036f\u200b-\u200d\u2060\ufeff]/g;

export function fold(value) {
    let s = String(value ?? '');
    if (ODD_RE.test(s)) s = s.normalize('NFC').replace(ODD_ALL_RE, '');
    return s.toLowerCase().replace(/ё/g, 'е');
}

export function foldKey(value) {
    return squash(fold(value));
}

// -------------------------------------------------------------------------------- предложения

const HAS_LETTER_RE = /\p{L}/u;

/** После этих сокращений предложение продолжается: «ст. 88», «рег. номер», «СФР (бывш. ФСС)». */
const ABBR_RE =
    /(?:^|[\s(«"])(?:бывш|рег|т\.\s?[депк]|т|д|пр|напр|см|стр|ч|им|ул|св|эл|вкл|искл|прим|п|пп|ст|гл|рис|табл|ред|изм|сокр|т\.\s?н|тел|доб)\.$/iu;
/** А эти могут и закончить его: «10 тыс. Далее …» — смотрим на следующее слово. */
const UNIT_RE = /(?:^|[\s\d(«"])(?:др|г|гг|руб|тыс|млн|шт|мин|сек|кв|обл)\.$/iu;

/**
 * Предложения с сохранением знаков препинания; точка после сокращения предложение не кончает.
 * @param {string} text
 */
export function sentences(text) {
    const out = [];
    for (const line of String(text ?? '')
        .replace(/\r/g, '')
        .split('\n')) {
        let prev = '';
        for (const part of line.split(/(?<=[.!?…])\s+/)) {
            const joined =
                prev.endsWith('.') &&
                (ABBR_RE.test(prev) || (UNIT_RE.test(prev) && !/^[«"(]?\p{Lu}/u.test(part)));
            if (joined) prev += ` ${part}`;
            else {
                out.push(prev);
                prev = part;
            }
        }
        out.push(prev);
    }
    return out.map((s) => s.trim()).filter((s) => HAS_LETTER_RE.test(s));
}

// ----------------------------------------------------------------------------------- опечатки

/** Расстояние Дамерау — Левенштейна; больше max — возвращает max + 1. */
export function editDistance(a, b, max = 2) {
    if (a === b) return 0;
    const n = a.length;
    const m = b.length;
    if (Math.abs(n - m) > max) return max + 1;
    let prev2 = null;
    let prev = new Array(m + 1);
    for (let j = 0; j <= m; j++) prev[j] = j;
    for (let i = 1; i <= n; i++) {
        const cur = new Array(m + 1);
        cur[0] = i;
        let rowMin = i;
        for (let j = 1; j <= m; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
            if (prev2 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
                v = Math.min(v, prev2[j - 2] + 1);
            cur[j] = v;
            if (v < rowMin) rowMin = v;
        }
        if (rowMin > max) return max + 1;
        prev2 = prev;
        prev = cur;
    }
    return prev[m];
}
