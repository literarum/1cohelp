'use strict';

/**
 * Общие текстовые утилиты поиска: исправление раскладки, расстояние Дамерау — Левенштейна,
 * подготовка текста (нормализация + стеммы, с кэшем). Без зависимостей от DOM.
 */

export { editDistance } from '../utils/text.js';
import { stemWord, normalizeTextForIndex } from './search-normalize.js';

// ---------------------------------------------------------------------------
// Раскладка
// ---------------------------------------------------------------------------
const EN = "qwertyuiop[]asdfghjkl;'zxcvbnm,.`";
const RU = 'йцукенгшщзхъфывапролджэячсмитьбюё';

/**
 * Если строка набрана в латинской раскладке вместо русской — возвращает русский вариант,
 * иначе пустую строку. Работает только для «похожих на опечатку раскладки» запросов.
 */
export function fixKeyboardLayout(str) {
    if (typeof str !== 'string') return '';
    const s = str.toLowerCase();
    if (!/[a-z\[\];',.`]/.test(s) || /[а-яё]/.test(s)) return '';
    let letters = 0;
    let out = '';
    for (const ch of s) {
        const i = EN.indexOf(ch);
        if (i >= 0) {
            out += RU[i];
            if (/[a-z]/.test(ch)) letters++;
        } else {
            out += ch;
        }
    }
    // Только если латиницы достаточно и результат — «слова», а не цифры/ИНН/URL.
    if (letters < 3 || /https?:|www\.|@|\d{4,}/.test(s)) return '';
    return out === s ? '' : out;
}

// ---------------------------------------------------------------------------
// Подготовка текста и сопоставление
// ---------------------------------------------------------------------------
const prepCache = new Map();
const PREP_CACHE_LIMIT = 60000;

/** Разбор строки на слова/стеммы (кэшируется — тексты закладок и клиентов повторяются). */
export function prepareText(text) {
    const raw = typeof text === 'string' ? text : '';
    const hit = prepCache.get(raw);
    if (hit) return hit;
    const norm = normalizeTextForIndex(raw);
    const words = norm ? norm.split(/[\s\-_]+/).filter(Boolean) : [];
    const stems = words.map((w) => stemWord(w));
    const prepared = { norm, words, stems, stemSet: new Set(stems) };
    if (prepCache.size >= PREP_CACHE_LIMIT) prepCache.clear();
    prepCache.set(raw, prepared);
    return prepared;
}

