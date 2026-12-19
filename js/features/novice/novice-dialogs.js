'use strict';

/**
 * Переписки с клиентами — источник «как отвечают опытные сотрудники».
 *
 * Поддерживаются выгрузки Telegram Desktop («Экспорт истории чата»):
 *  • JSON (result.json) — один чат или полная выгрузка аккаунта (chats.list);
 *  • HTML (messages.html, messages2.html …);
 * и обычный текст: «[12.01.2025 10:22] Имя: текст», «12.01.2025, 10:22 - Имя: текст», «Имя: текст».
 *
 * Из переписки с клиентами берутся пары «реплика клиента → ответ оператора» и все предложения
 * оператора. Рабочие чаты сотрудников (наставник и новички) разбирает novice-chat-mining.js.
 * Оператор определяется автоматически (участник, который есть в большинстве чатов и пишет
 * чаще всех), пользователь может выбрать другого. Личные данные (телефоны, почта, карты,
 * СНИЛС; в ответах оператора — и ИНН) маскируются ещё до сохранения; имена не сохраняются.
 */

import { maskPersonal, clip } from './novice-text.js';
import { isProfane, maskNames, mineStaffChats, detectChatKind } from './novice-chat-mining.js';
import { outcomeOf } from './novice-outcome.js';

export { detectChatKind };

/** @typedef {{ from: string, fromId: string, date: number, text: string, id?: number|null, replyTo?: number|null, links?: string[] }} ChatMessage */
/** @typedef {{ name: string, messages: ChatMessage[] }} Chat */

const PAIR_GAP_MS = 3 * 60 * 60 * 1000;
const MAX_TURN_CHARS = 1200;

function telegramText(t) {
    if (typeof t === 'string') return t;
    if (Array.isArray(t)) return t.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('');
    return '';
}

/** Адреса ссылок «под текстом» (text_link): в тексте сообщения видно только слово. */
function telegramLinks(t) {
    if (!Array.isArray(t)) return [];
    const out = [];
    for (const p of t)
        if (p && typeof p === 'object' && /^https?:\/\//i.test(String(p.href || '')))
            out.push(String(p.href));
    return out;
}

function toTime(v) {
    if (typeof v === 'number') return v > 1e12 ? v : v * 1000;
    const n = Date.parse(String(v || ''));
    return Number.isFinite(n) ? n : 0;
}

/** @returns {Chat|null} */
function telegramChatFromJson(c) {
    if (!c || !Array.isArray(c.messages)) return null;
    const messages = [];
    for (const m of c.messages) {
        if (!m || m.type !== 'message') continue;
        const text = telegramText(m.text).trim();
        if (!text) continue;
        const links = telegramLinks(m.text);
        messages.push({
            ...(links.length ? { links } : {}),
            from: String(m.from || m.actor || 'Без имени'),
            fromId: String(m.from_id || m.actor_id || m.from || ''),
            date: m.date_unixtime ? Number(m.date_unixtime) * 1000 : toTime(m.date),
            text,
            id: m.id ?? null,
            replyTo: m.reply_to_message_id ?? null,
        });
    }
    if (!messages.length) return null;
    // Канал (объявления, вики) — рабочие материалы сотрудников, а не переписка с клиентами.
    const channel = /channel/i.test(String(c.type || ''));
    return { name: String(c.name || 'Чат'), messages, ...(channel ? { channel: true } : {}) };
}

/** @returns {Chat[]} */
export function parseTelegramJson(data) {
    const obj = typeof data === 'string' ? JSON.parse(data) : data;
    const out = [];
    const list =
        obj?.chats?.list || (Array.isArray(obj?.messages) ? [obj] : Array.isArray(obj) ? obj : []);
    for (const c of list) {
        const chat = telegramChatFromJson(c);
        if (chat) out.push(chat);
    }
    return out;
}

/** Дата из title вида «12.01.2025 10:22:33 UTC+03:00». */
function telegramHtmlDate(title) {
    const m = /(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(title || ''));
    if (!m) return 0;
    return new Date(+m[3], +m[2] - 1, +m[1], +m[4], +m[5], +(m[6] || 0)).getTime();
}

/** @returns {Chat[]} */
export function parseTelegramHtml(html) {
    if (typeof DOMParser === 'undefined') return [];
    const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
    const name = doc.querySelector('.page_header .text')?.textContent?.trim() || 'Чат';
    const messages = [];
    let lastFrom = '';
    for (const el of doc.querySelectorAll('.message.default')) {
        const fromEl = el.querySelector(':scope > .body > .from_name, .from_name');
        // «joined» — продолжение сообщений того же автора, имени у него нет.
        if (fromEl && !el.classList.contains('joined')) lastFrom = fromEl.textContent.trim();
        const textEl = el.querySelector(':scope > .body > .text, .text');
        const text = (textEl?.innerText ?? textEl?.textContent ?? '').trim();
        if (!text || !lastFrom) continue;
        const dateEl = el.querySelector('.date[title], .pull_right.date');
        const links = [...(textEl?.querySelectorAll('a[href^="http"]') || [])].map((a) =>
            a.getAttribute('href'),
        );
        messages.push({
            ...(links.length ? { links } : {}),
            from: lastFrom,
            fromId: lastFrom,
            date: telegramHtmlDate(dateEl?.getAttribute('title')),
            text,
        });
    }
    return messages.length ? [{ name, messages }] : [];
}

const LINE_RES = [
    // [12.01.2025 10:22] Имя: текст  |  [12.01.25, 10:22:05] Имя: текст
    /^\[(\d{1,2})\.(\d{1,2})\.(\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::\d{2})?\]\s*([^:]{1,60}):\s?(.*)$/,
    // 12.01.2025, 10:22 - Имя: текст (WhatsApp)
    /^(\d{1,2})\.(\d{1,2})\.(\d{2,4}),?\s+(\d{1,2}):(\d{2})\s+[-–]\s+([^:]{1,60}):\s?(.*)$/,
];

/** @returns {Chat[]} */
export function parsePlainChat(text, name = 'Переписка') {
    const messages = [];
    for (const raw of String(text || '')
        .replace(/\r/g, '')
        .split('\n')) {
        const line = raw.trimEnd();
        if (!line.trim()) continue;
        let hit = null;
        for (const re of LINE_RES) if ((hit = re.exec(line))) break;
        if (hit) {
            const year = +hit[3] < 100 ? 2000 + +hit[3] : +hit[3];
            messages.push({
                from: hit[6].trim(),
                fromId: hit[6].trim(),
                date: new Date(year, +hit[2] - 1, +hit[1], +hit[4], +hit[5]).getTime(),
                text: hit[7],
            });
            continue;
        }
        const simple = /^([^:\s][^:]{0,40}):\s+(.+)$/.exec(line);
        if (simple && !/^https?$/i.test(simple[1])) {
            messages.push({
                from: simple[1].trim(),
                fromId: simple[1].trim(),
                date: 0,
                text: simple[2],
            });
        } else if (messages.length) {
            messages[messages.length - 1].text += `\n${line}`;
        }
    }
    return messages.length ? [{ name, messages }] : [];
}

/**
 * Разбор файла выгрузки по имени и содержимому.
 * @param {string} fileName
 * @param {string} content
 * @returns {Chat[]}
 */
export function parseChatExport(fileName, content) {
    const name = String(fileName || '').toLowerCase();
    const src = String(content || '');
    const head = src.slice(0, 400).trimStart();
    if (name.endsWith('.json') || head.startsWith('{') || head.startsWith('[')) {
        try {
            return parseTelegramJson(src);
        } catch {
            /* не JSON — пробуем дальше */
        }
    }
    if (
        name.endsWith('.html') ||
        name.endsWith('.htm') ||
        /<html|<div class="message/i.test(head + src.slice(0, 4000))
    ) {
        return parseTelegramHtml(src);
    }
    return parsePlainChat(src, fileName || 'Переписка');
}

/**
 * Участники всех чатов: в скольких чатах и сколько сообщений.
 * @param {Chat[]} chats
 */
export function participants(chats) {
    const map = new Map();
    for (const chat of chats) {
        const seen = new Set();
        for (const m of chat.messages) {
            let p = map.get(m.fromId);
            if (!p) map.set(m.fromId, (p = { id: m.fromId, name: m.from, chats: 0, messages: 0 }));
            p.messages++;
            if (!seen.has(m.fromId)) {
                seen.add(m.fromId);
                p.chats++;
            }
        }
    }
    return [...map.values()].sort((a, b) => b.chats - a.chats || b.messages - a.messages);
}

/** Оператор — тот, кто есть в большинстве чатов (а при равенстве — пишет чаще). */
export function guessOperator(chats) {
    const list = participants(chats);
    return list[0]?.id || '';
}

/**
 * Пары «клиент → оператор» и предложения оператора. Тексты маскируются.
 * @param {Chat[]} chats
 * @param {string[]} operatorIds
 */
export function buildDialogCorpus(chats, operatorIds) {
    const ops = new Set(operatorIds);
    const pairs = [];
    const replies = [];
    let clientMessages = 0;
    let operatorMessages = 0;
    for (const chat of chats) {
        // Склеиваем подряд идущие сообщения одного участника в «реплику».
        const turns = [];
        for (const m of chat.messages) {
            const role = ops.has(m.fromId) ? 'op' : 'client';
            if (role === 'op') operatorMessages++;
            else clientMessages++;
            const last = turns[turns.length - 1];
            if (
                last &&
                last.role === role &&
                (!m.date || !last.end || m.date - last.end < PAIR_GAP_MS)
            ) {
                last.text += `\n${m.text}`;
                last.end = m.date || last.end;
            } else turns.push({ role, text: m.text, start: m.date, end: m.date });
        }
        for (let i = 0; i < turns.length; i++) {
            const t = turns[i];
            if (t.role !== 'op') continue;
            // Грубые реплики оператора не становятся образцом.
            if (isProfane(t.text)) continue;
            const answer = clip(maskNames(maskPersonal(t.text, { inn: true })), MAX_TURN_CHARS);
            if (answer.length >= 6) replies.push(answer);
            const prev = turns[i - 1];
            if (!prev || prev.role !== 'client') continue;
            if (prev.end && t.start && t.start - prev.end > PAIR_GAP_MS) continue;
            const question = clip(maskPersonal(prev.text), MAX_TURN_CHARS);
            if (question.length < 4 || answer.length < 6) continue;
            // Клиент следом пишет «заработало» / «всё равно не уходит» — исход ответа.
            const next = turns[i + 1];
            const outcome = next?.role === 'client' ? outcomeOf(next.text.split('\n')[0]) : 0;
            pairs.push({
                q: question,
                a: answer,
                ...(outcome ? { ok: outcome > 0 } : {}),
                date: t.start || 0,
            });
        }
    }
    return {
        pairs,
        replies,
        stats: {
            chats: chats.length,
            kind: 'clients',
            clientMessages,
            operatorMessages,
            pairs: pairs.length,
        },
    };
}

/**
 * Корпус по виду переписки: с клиентами — пары «клиент → оператор»; рабочий чат
 * сотрудников — советы коллег, фразы для клиента, памятки и отметки наставника.
 * @param {Chat[]} chats
 * @param {{ kind: 'clients'|'staff', operatorIds: string[] }} opts
 */
export function buildCorpus(chats, opts) {
    if (opts.kind === 'staff') return mineStaffChats(chats, { mentorIds: opts.operatorIds });
    return buildDialogCorpus(chats, opts.operatorIds);
}
