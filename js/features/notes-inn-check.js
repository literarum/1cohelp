'use strict';

/**
 * Проверка ИНН прямо в заметках «Информация по обращению».
 * Проверяются только числа, перед которыми стоит слово «ИНН» (иначе 10-значные телефоны
 * давали бы ложные срабатывания). Ошибка контрольной суммы или длины — строка под полем.
 */

import { currentCallText } from './client-notes-calls.js';
import { isPhone11, isPhoneNotInn, isValidInn } from '../utils/inn.js';

/**
 * Число после слова «ИНН»: группы цифр склеиваются, пока не получится 10 или 12 знаков, поэтому
 * стоящий следом телефон к ИНН не приклеивается.
 */
function takeInn(groups) {
    if (groups[0].length >= 9) return groups[0];
    const fits = [];
    let sum = '';
    for (const g of groups) {
        sum += g;
        if (sum.length === 10 || sum.length === 12) fits.push(sum);
        if (sum.length >= 12) break;
    }
    const all = groups.join('');
    return fits.find(isValidInn) || fits.find((f) => f === all) || fits[0] || all;
}

/**
 * @param {string} text
 * @returns {Array<{value:string, reason:string}>}
 */
export function findInvalidInns(text) {
    const src = String(text || '');
    const out = [];
    const re = /(?<!\p{L})ИНН\s*[:№#-]?\s*(\d(?:[^\S\n]?\d)*)/giu;
    let m;
    while ((m = re.exec(src))) {
        const groups = m[1].split(/\s/);
        const digits = takeInn(groups);
        if (digits.length < 8 || digits.length > 16 || isValidInn(digits)) continue;
        // телефон после пустого «ИНН:», «8 916 …» по частям
        if (isPhone11(groups.join('')) || isPhoneNotInn(src, m.index + m[0].length - m[1].length, digits)) continue;
        const reason =
            digits.length !== 10 && digits.length !== 12
                ? `${digits.length} цифр — у ИНН 10 (организация) или 12 (ИП, физлицо)`
                : 'неверная контрольная сумма — вероятно, опечатка';
        if (!out.some((x) => x.value === digits)) out.push({ value: digits, reason });
    }
    return out;
}

let timer = null;

export function initNotesInnCheck() {
    const ta = document.getElementById('clientNotes');
    if (!ta || ta.dataset.innCheck === '1') return;
    ta.dataset.innCheck = '1';
    const box = document.createElement('div');
    box.id = 'clientNotesInnWarnings';
    box.className = 'notes-inn-warn';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    box.hidden = true;
    ta.insertAdjacentElement('afterend', box);
    const run = () => {
        const bad = findInvalidInns(currentCallText(ta.value));
        box.hidden = bad.length === 0;
        box.textContent = '';
        for (const b of bad.slice(0, 3)) {
            const line = document.createElement('div');
            line.innerHTML = '<i class="fas fa-triangle-exclamation" aria-hidden="true"></i> ';
            line.append(`Проверьте ИНН ${b.value}: ${b.reason}.`);
            box.appendChild(line);
        }
    };
    ta.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(run, 400);
    });
    run();
}
