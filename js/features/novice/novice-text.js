'use strict';

/**
 * Общие текстовые утилиты режима новичка: маскирование личных данных, разбиение
 * на предложения и слова, стемы (через тот же нормализатор, что и поиск).
 */

import { prepareText } from '../search-text-utils.js';

const PHONE_RE = /(?<![\d])(?:\+7|8|7)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?![\d])/g;
const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const CARD_RE = /(?<![\d])(?:\d{4}[\s-]?){3}\d{4}(?![\d])/g;
const SNILS_RE = /(?<![\d])\d{3}-\d{3}-\d{3}[\s-]\d{2}(?![\d])/g;
const PASSPORT_RE = /(?<![\d])\d{2}\s?\d{2}\s?№?\s?\d{6}(?![\d])/g;
const INN_RE = /(?<![\d])(?:\d{12}|\d{10})(?![\d])/g;

/**
 * Скрывает личные данные перед тем, как текст попадёт в выученную базу.
 * @param {string} text
 * @param {{ inn?: boolean }} [opts] inn — скрывать и ИНН (в ответах оператора)
 */
export function maskPersonal(text, opts = {}) {
    let s = String(text ?? '');
    s = s.replace(EMAIL_RE, '{почта}');
    s = s.replace(CARD_RE, '{карта}');
    s = s.replace(SNILS_RE, '{СНИЛС}');
    s = s.replace(PHONE_RE, '{телефон}');
    if (opts.inn) s = s.replace(INN_RE, '{ИНН}');
    s = s.replace(PASSPORT_RE, (m) =>
        /^\d{10}$/.test(m.replace(/\D/g, '')) && !opts.inn ? m : '{паспорт}',
    );
    return s;
}

/** Предложения с сохранением знаков препинания. */
export function sentences(text) {
    return String(text ?? '')
        .replace(/\r/g, '')
        .split(/(?<=[.!?…])\s+|\n+/)
        .map((s) => s.trim())
        .filter((s) => /\p{L}/u.test(s));
}

/** Слова в нижнем регистре (буквы, цифры, дефис внутри слова). */
export function words(text) {
    return (
        String(text ?? '')
            .toLowerCase()
            .replace(/ё/g, 'е')
            .match(/[\p{L}\d]+(?:-[\p{L}\d]+)*/gu) || []
    );
}

/** Стемы содержательных слов — тем же нормализатором, что и поиск. */
export function stems(text) {
    return prepareText(String(text ?? '')).stems.filter((s) => s && s.length > 1);
}

/**
 * Ключ факта «симптом → причина/действия» для склейки повторов: основы слов симптома и
 * причины (или действий, если причины нет).
 */
export function factKey(f) {
    const st = (t) =>
        [...new Set(prepareText(String(t || '')).stems.filter((x) => x.length > 2))]
            // Самые длинные основы (а не первые по алфавиту) — меньше ложных склеек.
            .sort((a, b) => b.length - a.length || (a < b ? -1 : 1))
            .slice(0, 10)
            .sort()
            .join(' ');
    return `${st(f?.symptom)}|${st(f?.cause || (f?.actions || []).join(' '))}`;
}

/** Короткий хеш строки (FNV-1a, base36): устойчивые ключи и дедупликация по всему тексту. */
export function hashText(t) {
    const s = String(t ?? '');
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36);
}

/** Ключ содержимого: хеш текста без различий в пробелах и регистре, плюс длина. */
export function contentKey(text) {
    const s = String(text ?? '')
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/\s+/g, ' ')
        .trim();
    return `${hashText(s)}.${s.length.toString(36)}`;
}

/** Сжатие пробелов и обрезка по длине (по границе слова). */
export function clip(text, max = 280) {
    const s = String(text ?? '')
        .replace(/\s+/g, ' ')
        .trim();
    if (s.length <= max) return s;
    const cut = s.slice(0, max);
    const sp = cut.lastIndexOf(' ');
    return `${cut.slice(0, sp > max * 0.6 ? sp : max).trim()}…`;
}

/** Текст без HTML (для разметки из редакторов). */
export function htmlToText(html) {
    const src = String(html ?? '');
    if (!/[<&]/.test(src)) return src;
    if (typeof document !== 'undefined') {
        const t = document.createElement('template');
        t.innerHTML = src.replace(/<(br|\/p|\/div|\/li|\/h\d)\b[^>]*>/gi, '\n$&');
        return (t.content.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
    }
    return src
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}
