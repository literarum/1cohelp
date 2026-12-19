'use strict';

/**
 * Контуры автодополнения (общая модель — в novice-lm.js):
 * - предметный и текущий — материалы, найденные для этого обращения (инструкции именно этого
 *   направления), и заметки звонка;
 * - персональный — формулировки, которые специалист принял и оставил без правок;
 * - память документа — уже набранный черновик.
 *
 * Малая модель контура подмешивается к общей (PhraseModel.suggest, opts.context), только если
 * знает текущий контекст хотя бы из двух слов. Замер на выгрузке базы (статья против
 * статей того же раздела): принятых без правок 37,7 → 39,8 %, сэкономлено знаков на позицию
 * 1,9 → 2,9. Качество считается так, как просили: доля принятых и не изменённых дополнений.
 */

import { PhraseModel } from './novice-lm.js';
import { htmlToText } from './novice-text.js';

const MAX_MATERIALS = 6;
const MAX_PHRASES = 200;
/** Через сколько миллисекунд проверять, осталось ли принятое дополнение без правок. */
export const KEEP_CHECK_MS = 8000;

let cache = { key: '', model: null };

const plain = (t) => {
    const s = String(t || '');
    return (/<[a-z/]/i.test(s) ? htmlToText(s) : s).slice(0, 6000);
};

/**
 * Модель текущего контура (кешируется, пока не сменились материалы, заметки или черновик).
 * @returns {PhraseModel|null}
 */
export function currentContour({ advice, notes = '', draft = '', learning = null } = {}) {
    const mats = (advice?.materials || []).slice(0, MAX_MATERIALS);
    const phrases = learning?.autocomplete?.phrases || [];
    const key = [
        mats.map((m) => m.key).join('|'),
        String(notes).length,
        phrases.length,
        // Черновик переучивается каждые ~40 знаков, а не на каждую букву.
        Math.floor(String(draft).length / 40),
    ].join('#');
    if (cache.key === key) return cache.model;
    const m = new PhraseModel();
    for (const x of mats) m.learn(plain(x.text), 1);
    for (const p of phrases) m.learn(p, 1);
    if (notes) m.learn(String(notes), 0.5);
    if (draft) m.learn(String(draft), 0.5);
    cache = { key, model: m.sentences ? m : null };
    return cache.model;
}

/** Номера, адреса, ИНН и т. п. в персональный контур не сохраняются. */
const PRIVATE_RE = /\d{5,}|@|https?:\/\//;

/**
 * Учёт дополнений: показано, принято (Tab), оставлено без правок.
 * @param {object} l — объект обучения (novice-store.js, updateLearning)
 * @param {'shown'|'accepted'|'kept'} event
 * @param {string} [phrase] — для 'kept': предложение с принятым дополнением
 */
export function recordCompletion(l, event, phrase = '') {
    const a = (l.autocomplete ||= { shown: 0, accepted: 0, kept: 0, phrases: [] });
    a[event] = (a[event] || 0) + 1;
    const p = String(phrase).trim();
    if (event === 'kept' && p.length >= 12 && p.length <= 300 && !PRIVATE_RE.test(p)) {
        a.phrases = [p, ...(a.phrases || []).filter((x) => x !== p)].slice(0, MAX_PHRASES);
    }
    return l;
}

/** Предложение текста, в котором стоит позиция pos. */
export function sentenceAt(text, pos) {
    const s = String(text || '');
    const start = Math.max(
        s.lastIndexOf('\n', pos - 1),
        ...['. ', '! ', '? ', '… '].map((x) => {
            const i = s.lastIndexOf(x, pos - 1);
            return i < 0 ? -1 : i + 1;
        }),
    );
    const rest = s.slice(pos);
    const end = rest.search(/[.!?…](?:\s|$)|\n/);
    return s.slice(start + 1, end < 0 ? s.length : pos + end + 1).trim();
}

/** Сводка для «Качества»: доли принятых и оставленных без правок. */
export function completionStats(learning) {
    const a = learning?.autocomplete;
    if (!a?.shown) return null;
    const pct = (x, y) => (y ? Math.round((100 * x) / y) : 0);
    return {
        shown: a.shown,
        accepted: a.accepted || 0,
        kept: a.kept || 0,
        acceptedPct: pct(a.accepted || 0, a.shown),
        keptPct: pct(a.kept || 0, a.accepted || 0),
        phrases: (a.phrases || []).length,
    };
}
