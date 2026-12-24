'use strict';

/** Размеры — единый вид во всём приложении: «512 Б», «1,5 КБ», «245 МБ». */

const UNITS = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
const whole = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const tenth = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });

/**
 * @param {number} bytes
 * @param {string} [fallback] если размер неизвестен
 */
export function formatBytes(bytes, fallback = '—') {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return fallback;
    let v = bytes;
    let i = 0;
    while (v >= 1024 && i < UNITS.length - 1) {
        v /= 1024;
        i += 1;
    }
    return `${(i === 0 || v >= 100 ? whole : tenth).format(v)} ${UNITS[i]}`;
}
