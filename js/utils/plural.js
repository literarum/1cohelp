'use strict';

/**
 * Склонение по числу: pluralRu(21, ['обращение', 'обращения', 'обращений']) → 'обращение'.
 * Формы можно передать и по отдельности. Дробное число требует второй формы: «1,5 часа».
 */
export function pluralRu(n, ...forms) {
    const [one, few, many] = Array.isArray(forms[0]) ? forms[0] : forms;
    const abs = Math.abs(Number(n) || 0);
    if (!Number.isInteger(abs)) return few;
    const d = abs % 10;
    const dd = abs % 100;
    if (dd >= 11 && dd <= 14) return many;
    if (d === 1) return one;
    return d >= 2 && d <= 4 ? few : many;
}
