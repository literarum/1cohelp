'use strict';

/**
 * Обращения в заметках о клиенте.
 *
 * Ctrl+Enter в заметках начинает новое обращение: разделительная линия и следующий пункт.
 * Помощник разбирает обращение, в котором стоит курсор (после Ctrl+Enter — новое).
 * Проверка ИНН, чёрный список и сверка с базой смотрят только на текст под последней линией.
 * Аналитика клиентов читает линию как границу обращения и не принимает её за текст.
 */

/** Линия, которую вставляет Ctrl+Enter. Символ «─» (U+2500) обычным текстом не набирают. */
export const CALL_SEPARATOR = '─'.repeat(24);

/** Строка-разделитель: линия из «─», «━» или «═» (от 3 символов), можно с пробелами по краям. */
const SEPARATOR_LINE = /^[ \t]*[─━═]{3,}[ \t]*$/;
const SEPARATOR_LINE_G = /^[ \t]*[─━═]{3,}[ \t]*$/gm;

export function isCallSeparatorLine(line) {
    return SEPARATOR_LINE.test(String(line || ''));
}

/**
 * Текст без строк-разделителей (для разборщиков, которым линия не нужна).
 * @param {string} text
 */
export function stripCallSeparators(text) {
    return String(text || '').replace(SEPARATOR_LINE_G, '');
}

/**
 * Обращения по порядку: начало и конец каждого в исходном тексте и его текст.
 * @param {string} text
 * @returns {{index:number, start:number, end:number, text:string}[]}
 */
export function splitCalls(text) {
    const src = String(text || '');
    const out = [];
    let start = 0;
    let pos = 0;
    const lines = src.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const lineEnd = pos + line.length;
        if (isCallSeparatorLine(line)) {
            out.push({ start, end: pos });
            start = Math.min(src.length, lineEnd + 1);
        }
        pos = lineEnd + 1;
    }
    out.push({ start, end: src.length });
    return out.map((c, index) => ({ index, ...c, text: src.slice(c.start, c.end).trim() }));
}

/**
 * Обращение, в котором стоит курсор (по умолчанию — последнее).
 * @param {string} text
 * @param {number} [caret]
 * @returns {{index:number, start:number, end:number, text:string, total:number}}
 */
export function currentCall(text, caret) {
    const calls = splitCalls(text);
    let found = calls[calls.length - 1];
    if (Number.isInteger(caret) && caret >= 0) {
        const hit = calls.find((c) => caret >= c.start && caret <= c.end);
        if (hit) found = hit;
    }
    return { ...found, total: calls.length };
}

/**
 * Текст, с которым работают проверки (ИНН, чёрный список): только ниже последней линии Ctrl+Enter.
 * Всё выше — законченные обращения.
 * @param {string} text
 */
export function currentCallText(text) {
    return currentCall(text).text;
}

/**
 * Что вставить по Ctrl+Enter: разделитель (если выше уже есть текст) и следующий номер пункта.
 * Номер продолжает нумерацию выше курсора; формат «N)» или «N.» берётся из последнего пункта.
 * @param {string} value весь текст заметок
 * @param {number} start начало выделения
 * @returns {string}
 */
export function nextCallInsertion(value, start) {
    const before = String(value || '').slice(0, Math.max(0, start));
    const regex = /(?:^|\n)\s*(\d+)([).])\s/g;
    let lastNum = 0;
    let delimiter = ')';
    let m;
    while ((m = regex.exec(before)) !== null) {
        const n = parseInt(m[1], 10);
        if (n >= lastNum) {
            lastNum = n;
            delimiter = m[2];
        }
    }
    const item = `${lastNum + 1}${delimiter} `;
    if (!before.trim()) return item;
    // Последняя непустая строка уже разделитель (линию поставили вручную) — второй не нужно.
    const lastLine = before.replace(/\s+$/, '').split('\n').pop();
    if (isCallSeparatorLine(lastLine)) return `${before.endsWith('\n') ? '' : '\n'}${item}`;
    const lead = before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    return `${lead}${CALL_SEPARATOR}\n${item}`;
}
