'use strict';

/**
 * Стеммер Портера (Snowball) для русского языка — для поисковых индексов помощника.
 *
 * Общий стеммер поиска (search-normalize.js) снимает окончания по короткому списку и
 * повторяет это до упора, поэтому «внешних» и «внешней» дают разные основы, «промо»
 * превращается в «пр», а возвратные глаголы («устанавливаются») не узнаются. Для подсказок
 * по свободному тексту заметок это стоило заметной части попаданий. Общий стеммер не
 * трогаем: от него зависит сохранённый индекс глобального поиска.
 *
 * Алгоритм: https://snowballstem.org/algorithms/russian/stemmer.html
 */

import { fold } from '../../utils/text.js';

const VOWELS = 'аеиоуыэюя';
const isVowel = (ch) => VOWELS.includes(ch);

/** Окончания, отсортированные от длинных к коротким (ищется самое длинное). */
const byLength = (list) => [...list].sort((a, b) => b.length - a.length);

const PERFECTIVE_1 = byLength(['в', 'вши', 'вшись']);
const PERFECTIVE_2 = byLength(['ив', 'ивши', 'ившись', 'ыв', 'ывши', 'ывшись']);
const REFLEXIVE = byLength(['ся', 'сь']);
const ADJECTIVE = byLength([
    'ее',
    'ие',
    'ые',
    'ое',
    'ими',
    'ыми',
    'ей',
    'ий',
    'ый',
    'ой',
    'ем',
    'им',
    'ым',
    'ом',
    'его',
    'ого',
    'ему',
    'ому',
    'их',
    'ых',
    'ую',
    'юю',
    'ая',
    'яя',
    'ою',
    'ею',
]);
const PARTICIPLE_1 = byLength(['ем', 'нн', 'вш', 'ющ', 'щ']);
const PARTICIPLE_2 = byLength(['ивш', 'ывш', 'ующ']);
const VERB_1 = byLength([
    'ла',
    'на',
    'ете',
    'йте',
    'ли',
    'й',
    'л',
    'ем',
    'н',
    'ло',
    'но',
    'ет',
    'ют',
    'ны',
    'ть',
    'ешь',
    'нно',
]);
const VERB_2 = byLength([
    'ила',
    'ыла',
    'ена',
    'ейте',
    'уйте',
    'ите',
    'или',
    'ыли',
    'ей',
    'уй',
    'ил',
    'ыл',
    'им',
    'ым',
    'ен',
    'ило',
    'ыло',
    'ено',
    'ят',
    'ует',
    'уют',
    'ит',
    'ыт',
    'ены',
    'ить',
    'ыть',
    'ишь',
    'ую',
    'ю',
]);
const NOUN = byLength([
    'а',
    'ев',
    'ов',
    'ие',
    'ье',
    'е',
    'иями',
    'ями',
    'ами',
    'еи',
    'ии',
    'и',
    'ией',
    'ей',
    'ой',
    'ий',
    'й',
    'иям',
    'ям',
    'ием',
    'ем',
    'ам',
    'ом',
    'о',
    'у',
    'ах',
    'иях',
    'ях',
    'ы',
    'ь',
    'ию',
    'ью',
    'ю',
    'ия',
    'ья',
    'я',
]);
const SUPERLATIVE = byLength(['ейш', 'ейше']);
const DERIVATIONAL = byLength(['ост', 'ость']);

/** Начало области RV (после первой гласной) и R2. */
function regions(w) {
    let rv = w.length;
    for (let i = 0; i < w.length; i++)
        if (isVowel(w[i])) {
            rv = i + 1;
            break;
        }
    const r1of = (from) => {
        for (let i = from + 1; i < w.length; i++)
            if (!isVowel(w[i]) && isVowel(w[i - 1])) return i + 1;
        return w.length;
    };
    const r1 = r1of(0);
    const r2 = r1of(r1);
    return { rv, r2 };
}

/** Самое длинное окончание из списка внутри области (start — граница области). */
function findEnding(w, start, list) {
    for (const e of list) if (w.length - e.length >= start && w.endsWith(e)) return e;
    return null;
}

/** Окончание группы 1: должно идти после «а» или «я» (сама буква остаётся). */
function findAfterAYa(w, start, list) {
    for (const e of list) {
        const at = w.length - e.length;
        if (
            at >= start &&
            at - 1 >= start &&
            w.endsWith(e) &&
            (w[at - 1] === 'а' || w[at - 1] === 'я')
        )
            return e;
    }
    return null;
}

/** Снимает окончание: группа 1 (после «а/я») и группа 2 — выигрывает более длинное. */
function strip(w, start, g1, g2) {
    const a = g1 ? findAfterAYa(w, start, g1) : null;
    const b = g2 ? findEnding(w, start, g2) : null;
    const e = !a ? b : !b ? a : a.length >= b.length ? a : b;
    return e ? w.slice(0, -e.length) : null;
}

function stemCyrillic(word) {
    let w = word;
    const { rv, r2 } = regions(w);
    if (rv >= w.length) return w;
    // Шаг 1: деепричастие совершенного вида; иначе — возвратность, затем прилагательное,
    // глагол или существительное.
    const perf = strip(w, rv, PERFECTIVE_1, PERFECTIVE_2);
    if (perf !== null) w = perf;
    else {
        // «подпись», «запись», «опись» — существительные, а не возвратные глаголы: иначе
        // «подпись» → «подп», а «подписи» → «подпис».
        const refl = /пись$/.test(w) ? null : strip(w, rv, null, REFLEXIVE);
        if (refl !== null) w = refl;
        const adj = strip(w, rv, null, ADJECTIVE);
        if (adj !== null) {
            w = adj;
            const part = strip(w, rv, PARTICIPLE_1, PARTICIPLE_2);
            if (part !== null) w = part;
        } else {
            const verb = strip(w, rv, VERB_1, VERB_2);
            if (verb !== null) w = verb;
            else {
                const noun = strip(w, rv, null, NOUN);
                if (noun !== null) w = noun;
            }
        }
    }
    // Шаг 2: конечное «и».
    if (w.length > rv && w.endsWith('и')) w = w.slice(0, -1);
    // Шаг 3: словообразовательное «ость» в R2.
    const der = findEnding(w, r2, DERIVATIONAL);
    if (der) w = w.slice(0, -der.length);
    // Шаг 4: «нн» → «н», превосходная степень, мягкий знак.
    if (w.endsWith('нн') && w.length - 2 >= rv) w = w.slice(0, -1);
    else {
        const sup = findEnding(w, rv, SUPERLATIVE);
        if (sup) {
            w = w.slice(0, -sup.length);
            if (w.endsWith('нн')) w = w.slice(0, -1);
        } else if (w.endsWith('ь') && w.length - 1 >= rv) w = w.slice(0, -1);
    }
    return w;
}

const memo = new Map();
const MEMO_LIMIT = 80000;

/**
 * Основа слова. Русские слова — по Snowball (ё → е); латиница и числа — как есть
 * (кроме простого английского множественного числа).
 * @param {string} word
 * @returns {string}
 */
export function ruStem(word) {
    const raw = String(word ?? '');
    const hit = memo.get(raw);
    if (hit !== undefined) return hit;
    const w = fold(raw.trim());
    let out = w;
    if (/^[а-я]+$/.test(w)) out = w.length <= 2 ? w : stemCyrillic(w);
    else if (/^[a-z]{4,}$/.test(w)) out = w.replace(/(?:ies)$/, 'y').replace(/(?<![su])s$/, '');
    if (!out) out = w;
    if (memo.size >= MEMO_LIMIT) memo.clear();
    memo.set(raw, out);
    return out;
}
