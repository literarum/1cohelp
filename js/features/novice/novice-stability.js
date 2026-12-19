'use strict';

/**
 * Стабильная и быстрая выдача подсказок, пока специалист печатает заметки.
 *
 * - stabilize: материалы, которые были и в прошлой выдаче этого обращения, сохраняют прежний
 *   порядок, если их новые оценки почти равны (разница меньше STABLE_TOLERANCE). Карточки не
 *   прыгают от каждой буквы, но заметно более подходящий материал поднимается сразу.
 * - adviceDelay: пауза перед пересчётом. Пересчёт подсказок занимает десятки миллисекунд
 *   (замер на реальной базе: медиана 36 мс, 90-й процентиль 52 мс), поэтому главная задержка —
 *   ожидание конца ввода. После законченного слова или фразы пересчёт идёт раньше; чем дольше
 *   шёл прошлый пересчёт, тем дольше ждём, чтобы не тормозить набор. Новые буквы отменяют
 *   ожидание (debounce), так что считается только последний текст.
 */

export const STABLE_TOLERANCE = 0.15;

/**
 * @template {{key:string, score?:number}} T
 * @param {T[]} next — новая выдача (по убыванию оценки)
 * @param {T[]|null} prev — прошлая выдача того же обращения
 * @returns {T[]}
 */
export function stabilize(next, prev, tolerance = STABLE_TOLERANCE) {
    if (!Array.isArray(next) || !Array.isArray(prev) || !prev.length) return next;
    const rank = new Map(prev.map((x, i) => [x.key, i]));
    const out = next.slice();
    for (let i = 1; i < out.length; i++) {
        let j = i;
        while (j > 0) {
            const a = out[j - 1];
            const b = out[j];
            const ra = rank.get(a.key);
            const rb = rank.get(b.key);
            if (ra === undefined || rb === undefined || rb > ra) break;
            const sa = Number(a.score) || 0;
            const sb = Number(b.score) || 0;
            // Новый порядок заметно лучше — оставляем его.
            if (sa - sb > tolerance * Math.max(Math.abs(sa), 1e-9)) break;
            out[j - 1] = b;
            out[j] = a;
            j--;
        }
    }
    return out;
}

/**
 * Пауза перед пересчётом подсказок.
 * @param {string} text — заметки
 * @param {number} lastMs — сколько длился прошлый пересчёт
 */
export function adviceDelay(text, lastMs = 40) {
    const s = String(text || '');
    const ended = /[.!?…\n]\s*$/.test(s) ? 'phrase' : /[\s,;:]$/.test(s) ? 'word' : 'typing';
    const base = ended === 'phrase' ? 200 : ended === 'word' ? 350 : 650;
    return Math.round(Math.min(900, base + Math.max(0, lastMs - 40) * 3));
}
