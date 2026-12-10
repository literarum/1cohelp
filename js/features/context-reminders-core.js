'use strict';

/**
 * Чистая логика напоминаний (без DOM/IndexedDB) — для тестов и предсказуемости дат.
 */

/**
 * @param {Date} base
 * @param {number} days — целое неотрицательное
 * @returns {Date}
 */
export function addCalendarDaysUtc(base, days) {
    const d = new Date(base.getTime());
    const n = Math.max(0, Math.floor(Number(days)) || 0);
    d.setUTCDate(d.getUTCDate() + n);
    return d;
}

/**
 * Сортировка: сначала просроченные/ближайшие по dueAt (по возрастанию времени).
 * @param {{ dueAt: string, status?: string }} a
 * @param {{ dueAt: string, status?: string }} b
 * @returns {number}
 */
export function compareRemindersByDueAsc(a, b) {
    const ta = Date.parse(a?.dueAt || '');
    const tb = Date.parse(b?.dueAt || '');
    const va = Number.isFinite(ta) ? ta : 0;
    const vb = Number.isFinite(tb) ? tb : 0;
    if (va !== vb) return va - vb;
    const ida = a?.id != null ? Number(a.id) : 0;
    const idb = b?.id != null ? Number(b.id) : 0;
    return ida - idb;
}

/**
 * Напоминание считается «сработавшим» для уведомления, если pending и dueAt <= now.
 * @param {{ status?: string, dueAt?: string }} row
 * @param {number} nowMs
 */
export function isPendingDue(row, nowMs = Date.now()) {
    if (!row || row.status !== 'pending') return false;
    const t = Date.parse(row.dueAt || '');
    if (!Number.isFinite(t)) return false;
    return t <= nowMs;
}

/**
 * @param {string} intent
 * @param {Record<string, string>} labels
 */
export function intentLabel(intent, labels) {
    if (intent && labels[intent]) return labels[intent];
    return labels.other || intent || '';
}

/** Повтор напоминания. */
export const REMINDER_REPEAT_LABELS = Object.freeze({
    none: 'Не повторять',
    daily: 'Каждый день',
    weekdays: 'По будням',
    weekly: 'Каждую неделю',
    monthly: 'Каждый месяц',
});

export function normalizeRepeat(v) {
    return Object.prototype.hasOwnProperty.call(REMINDER_REPEAT_LABELS, v) ? v : 'none';
}

/** Один шаг повтора от даты (локальное время: «каждый день в 10:00» остаётся в 10:00). */
function stepOnce(d, repeat, anchorDay) {
    const n = new Date(d.getTime());
    if (repeat === 'daily') n.setDate(n.getDate() + 1);
    else if (repeat === 'weekly') n.setDate(n.getDate() + 7);
    else if (repeat === 'weekdays') {
        do n.setDate(n.getDate() + 1);
        while (n.getDay() === 0 || n.getDay() === 6);
    } else if (repeat === 'monthly') {
        const day = anchorDay || d.getDate();
        n.setDate(1);
        n.setMonth(n.getMonth() + 1);
        // 31-е в коротком месяце — последний день месяца.
        const last = new Date(n.getFullYear(), n.getMonth() + 1, 0).getDate();
        n.setDate(Math.min(day, last));
    }
    return n;
}

/**
 * Следующий срок повторяющегося напоминания: первый после nowMs (пропущенные периоды не копятся).
 * @param {string} dueIso прежний срок
 * @param {string} repeat
 * @param {number} [nowMs]
 * @param {number} [anchorDay] день месяца из первого срока (для «каждый месяц» 31-е не «сползает» на 28-е)
 * @returns {string|null} ISO; null — повтора нет
 */
export function nextRepeatDue(dueIso, repeat, nowMs = Date.now(), anchorDay = null) {
    const r = normalizeRepeat(repeat);
    if (r === 'none') return null;
    let d = new Date(dueIso);
    if (!Number.isFinite(d.getTime())) return null;
    let guard = 0;
    do {
        d = stepOnce(d, r, anchorDay);
        guard += 1;
    } while (d.getTime() <= nowMs && guard < 5000);
    return d.toISOString();
}

/** Подписи целей напоминания (общие для экрана напоминаний и поиска). */
export const REMINDER_INTENT_LABELS = Object.freeze({
    callback: 'Перезвонить клиенту',
    followup: 'Уточнить / по задаче',
    return_to: 'Вернуться к контексту',
    task: 'Контрольная точка',
    other: 'Другое',
});

/** Подписи типов привязки напоминания. */
export const REMINDER_CONTEXT_TYPE_LABELS = Object.freeze({
    bookmark: 'Закладка',
    client: 'Клиент / обращение',
    algorithm: 'Алгоритм',
    reglament: 'Регламент',
    free: 'Без привязки',
});

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Поля напоминания для поискового индекса: всё, что видно на карточке, плюс срок
 * в привычных записях («12.12.2026», «12.12», «декабрь») и состояние.
 * @param {object} row
 * @returns {Record<string, string>}
 */
export function reminderSearchFields(row) {
    const out = {};
    if (!row || typeof row !== 'object') return out;
    if (row.title) out.title = String(row.title);
    if (row.note) out.note = String(row.note);
    if (row.contextLabel) out.contextLabel = String(row.contextLabel);
    const ctx = REMINDER_CONTEXT_TYPE_LABELS[row.contextType];
    const intent = REMINDER_INTENT_LABELS[row.intent];
    const meta = ['напоминание'];
    if (ctx) meta.push(ctx);
    if (intent) meta.push(intent);
    const rep = REMINDER_REPEAT_LABELS[normalizeRepeat(row.repeat)];
    if (rep && normalizeRepeat(row.repeat) !== 'none') meta.push(rep, 'повтор');
    if (row.status === 'done') meta.push('выполнено', 'архив');
    else if (row.status === 'dismissed') meta.push('закрыто', 'архив');
    else meta.push('активное');
    const d = new Date(row.dueAt);
    if (Number.isFinite(d.getTime())) {
        const months = [
            'январь',
            'февраль',
            'март',
            'апрель',
            'май',
            'июнь',
            'июль',
            'август',
            'сентябрь',
            'октябрь',
            'ноябрь',
            'декабрь',
        ];
        meta.push(
            `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()}`,
            `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}`,
            months[d.getMonth()],
        );
    }
    out.reminderMeta = meta.join(' ');
    return out;
}
