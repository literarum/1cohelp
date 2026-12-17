'use strict';

/**
 * «Переработать загруженное»: уже выученные переписки, база знаний и PDF проходят заново через
 * текущие алгоритмы — после обновления приложения старые загрузки становятся такими же чистыми,
 * как новые, без повторной загрузки файлов:
 *  • переписки — скрытие личных данных (телефоны, почта, карты, СНИЛС, ИНН), без ругательств,
 *    без коротких и повторяющихся фраз, без дат и признаков автора, обезличенные источники;
 *  • база знаний — без оглавлений разделов, пустых и повторяющихся статей;
 *  • PDF — файлы, которые не удалось прочитать раньше, читаются ещё раз.
 * Затем помощник переобучается.
 */

import { maskPersonal } from './novice-text.js';
import { isProfane } from './novice-chat-mining.js';
import { isTocText } from './novice-kb.js';

const norm = (s) =>
    String(s || '')
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/\s+/g, ' ')
        .trim();

/**
 * Очистка выученных переписок.
 * @returns {{ dialogs: object, removed: number, masked: number }}
 */
export function sanitizeDialogs(d) {
    let removed = 0;
    let masked = 0;
    const clean = (t) => {
        const s = String(t ?? '');
        const m = maskPersonal(s, { inn: true });
        if (m !== s) masked++;
        return m;
    };
    const keep = (t) => t && t.trim().length >= 8 && !isProfane(t);
    const seenPairs = new Set();
    const pairs = [];
    for (const p of Array.isArray(d.pairs) ? d.pairs : []) {
        const q = clean(p.q);
        const a = clean(p.a);
        const key = `${norm(q)}\u0001${norm(a)}`;
        if (!keep(q) || !keep(a) || seenPairs.has(key)) {
            removed++;
            continue;
        }
        seenPairs.add(key);
        const { date: _d, mentor: _m, author: _a, name: _n, ...rest } = p;
        pairs.push({ ...rest, q, a });
    }
    const seenReplies = new Set();
    const replies = [];
    for (const r of Array.isArray(d.replies) ? d.replies : []) {
        const t = clean(r);
        const key = norm(t);
        if (!keep(t) || seenReplies.has(key)) {
            removed++;
            continue;
        }
        seenReplies.add(key);
        replies.push(t);
    }
    const seenTips = new Set();
    const tips = [];
    for (const tip of Array.isArray(d.tips) ? d.tips : []) {
        const text = clean(tip?.text);
        const key = norm(text).slice(0, 160);
        if (!keep(text) || seenTips.has(key)) {
            removed++;
            continue;
        }
        seenTips.add(key);
        const { date: _d, mentor: _m, author: _a, name: _n, ...rest } = tip;
        tips.push({ ...rest, text });
    }
    // Источники — без названий чатов и имён: только вид и объём.
    const sources = (Array.isArray(d.sources) ? d.sources : []).map((s) => ({
        ...s,
        name: s.kind === 'staff' ? 'Рабочие чаты' : 'Переписки с клиентами',
    }));
    return {
        dialogs: { ...d, pairs, replies, tips, sources, updatedAt: new Date().toISOString() },
        removed,
        masked,
    };
}

/**
 * Очистка базы знаний: оглавления разделов, пустые и повторяющиеся статьи.
 * @returns {{ kb: object, removed: number }}
 */
export function sanitizeKb(kb) {
    const articles = Array.isArray(kb.articles) ? kb.articles : [];
    const titles = new Set(articles.map((a) => norm(a.title).replace(/[.:;]+$/, '')));
    const seen = new Set();
    const out = [];
    let removed = 0;
    for (const a of articles) {
        const text = String(a?.text || '').trim();
        const key = `${norm(a?.title)}\u0001${norm(text).slice(0, 300)}`;
        if (text.length < 30 || seen.has(key) || isTocText(text, titles)) {
            removed++;
            continue;
        }
        seen.add(key);
        out.push(a);
    }
    return { kb: { ...kb, articles: out }, removed };
}

/**
 * Переработать всё загруженное. Хранилище передаётся явно (в тестах — в памяти).
 * @param {{ getOne:(store:string,key:string)=>Promise<any>, save:(store:string,row:object)=>Promise<any> }} io
 * @param {(step:string)=>void} [onProgress]
 */
export async function reprocessLearned(io, onProgress = () => {}) {
    const summary = { dialogsRemoved: 0, masked: 0, kbRemoved: 0, pdfRetry: 0 };
    onProgress('dialogs');
    const d = await io.getOne('preferences', 'noviceDialogs');
    if (d) {
        const r = sanitizeDialogs(d);
        summary.dialogsRemoved = r.removed;
        summary.masked = r.masked;
        await io.save('preferences', r.dialogs);
    }
    onProgress('kb');
    const kb = await io.getOne('preferences', 'noviceKnowledgeBase');
    if (kb && Array.isArray(kb.articles)) {
        const r = sanitizeKb(kb);
        summary.kbRemoved = r.removed;
        if (r.removed) await io.save('preferences', r.kb);
    }
    onProgress('pdf');
    const pdf = await io.getOne('preferences', 'novicePdfText');
    if (pdf?.items) {
        const items = {};
        for (const [sig, entry] of Object.entries(pdf.items)) {
            // Не прочитанные раньше (ошибка или пусто) — забыть, чтобы прочитать заново.
            if (entry?.error || !entry?.pages?.length) summary.pdfRetry++;
            else items[sig] = entry;
        }
        if (summary.pdfRetry) await io.save('preferences', { ...pdf, items });
    }
    return summary;
}
