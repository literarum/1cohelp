'use strict';

/**
 * ИНН и телефон в тексте: контрольная сумма ФНС и единое правило «это номер телефона, а не ИНН».
 * Число из 10 или 12 цифр бывает и тем и другим; все разделы спрашивают об этом здесь.
 */

const C10 = [2, 4, 10, 3, 5, 9, 4, 6, 8];
const C11 = [7, ...C10];
const C12 = [3, ...C11];

const control = (inn, coeff) => (coeff.reduce((s, c, i) => s + c * Number(inn[i]), 0) % 11) % 10;

/** @param {string} inn */
export function isValidInn10Checksum(inn) {
    return /^\d{10}$/.test(inn) && control(inn, C10) === Number(inn[9]);
}

/** @param {string} inn */
export function isValidInn12Checksum(inn) {
    return (
        /^\d{12}$/.test(inn) &&
        control(inn, C11) === Number(inn[10]) &&
        control(inn, C12) === Number(inn[11])
    );
}

export const isValidInn = (d) => isValidInn10Checksum(d) || isValidInn12Checksum(d);

/** Коды мобильных, с которых ИНН не начинается: таких налоговых инспекций нет. */
const MOBILE_ONLY_RE = /^(?:91[2-9]|92[1-9]|96|98|97[78])\d+$/;
/** Похоже на телефон, но бывает и началом ИНН (970–976 — Москва, 9909 — иностранные компании). */
const MOBILE_MAYBE_RE = /^9(?!7[0-6]|909)\d{9}$/;
const CITY_RE = /^(?:49[589]|800|812)\d{7}$/;
const FOREIGN_RE = /^(?:375(?:25|29|33|44)|99[2-68]\d{2})\d{7}$/;

/**
 * Число без подписи похоже на телефон без «+7» или «8» (либо на иностранный номер без «+»).
 * @param {string} digits
 */
export function looksLikePhone(digits) {
    const d = String(digits || '');
    if (d.length === 11) return isPhone11(d);
    if (d.length === 10 && MOBILE_ONLY_RE.test(d)) return true;
    return !isValidInn(d) && (MOBILE_MAYBE_RE.test(d) || CITY_RE.test(d) || FOREIGN_RE.test(d));
}

/** 11 цифр: 8 916 …, 7 916 …, 8 495 … */
export function isPhone11(digits) {
    return /^(?:[78]9\d{9}|8[348]\d{9})$/.test(String(digits || ''));
}

const INN_LABEL_RE = /(?<!\p{L})ИНН(?:[ \t]*\/[ \t]*КПП)?[ \t]*[:№#=–—-]?[ \t]*$/iu;

/**
 * Признак «рядом стоит телефон»: подпись тел./моб./phone/WhatsApp или префикс +7 / 8 перед числом.
 * @param {string} text
 * @param {number} index начало числа
 */
export function hasPhoneContext(text, index) {
    const before = String(text || '')
        .slice(Math.max(0, index - 24), index)
        .toLowerCase();
    return (
        /(?:тел|моб|сот|phone|whatsapp|ватсап|вацап|viber|телеграм|telegram|номер|звонить|перезвон)[^\d]{0,12}$/.test(
            before,
        ) || /(?:\+7|(?<!\d)8)[\s(-]*$/.test(before)
    );
}

/** Подпись телефона в той же строке чуть дальше: «телефон клиента Ивана 495…». */
const FAR_PHONE_RE = /(?<!\p{L})(?:тел(?:ефон\p{L}*)?|моб(?:ильн\p{L}*)?)(?!\p{L})[^\d\n]{0,40}$/iu;

/**
 * Число в тексте — телефон, а не ИНН. Подпись «ИНН» перед числом в той же строке решает в пользу
 * ИНН: опечатку в нём по-прежнему нужно показать.
 * @param {string} text
 * @param {number} index начало числа
 * @param {string} digits
 */
export function isPhoneNotInn(text, index, digits) {
    const d = String(digits || '');
    const before = String(text || '').slice(Math.max(0, index - 60), index);
    if (INN_LABEL_RE.test(before)) return d.length === 11 && isPhone11(d);
    if (/\+$/.test(before) || looksLikePhone(d)) return true;
    if (hasPhoneContext(text, index) && d.length === 10 && d[0] === '9') return true;
    if (isValidInn(d)) return false;
    return (
        !/(?<!\p{L})ИНН/iu.test(before.split('\n').pop()) &&
        (hasPhoneContext(text, index) || FAR_PHONE_RE.test(before))
    );
}
