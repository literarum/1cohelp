'use strict';

/**
 * Разбор описания закладки (HTML визуального редактора или простой текст) в
 * последовательность блоков для вёрстки PDF. Порядок блоков = порядок в тексте:
 * изображения остаются там, куда их поставили, а не собираются в конец.
 *
 * Блок:
 *   { type: 'paragraph', runs, align }      runs — [{ text, bold, italic, underline, strike,
 *   { type: 'heading', level, runs }                   color, highlight, href, appLink, code,
 *                                                      scale (кегль к обычному), pad (отступ строки) } | { br: true }]
 *   { type: 'list', ordered, items: [{ runs, depth, marker }] }
 *   { type: 'quote', blocks }
 *   { type: 'code', text }
 *   { type: 'table', rows: [{ header, cells: [runs] }] }
 *   { type: 'hr' }
 *   { type: 'figures', items: [figureModel] }  — одна строка («Рядом») или одно изображение
 */

import { BOOKMARK_SIZES, readFigureModel } from './bookmark-rich-text.js';
import { splitAppLinkTokens } from './app-links.js';

const BLOCK_TAGS = new Set([
    'P',
    'DIV',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'UL',
    'OL',
    'LI',
    'BLOCKQUOTE',
    'PRE',
    'TABLE',
    'HR',
    'FIGURE',
    'SECTION',
    'ARTICLE',
    'HEADER',
    'FOOTER',
]);
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA']);
const URL_RE = /\b(https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?])/gi;

/** Цвет из CSS: rgb()/rgba()/#hex → [r, g, b] в 0..1; прозрачный/невалидный → null. */
export function parseCssColor(value) {
    const v = String(value || '')
        .trim()
        .toLowerCase();
    if (!v || v === 'transparent' || v === 'inherit' || v === 'initial' || v === 'currentcolor')
        return null;
    let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v);
    if (m) {
        const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
        return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
    }
    m = /^rgba?\(([^)]+)\)$/.exec(v);
    if (m) {
        const parts = m[1].split(/[\s,/]+/).filter(Boolean);
        if (parts.length < 3) return null;
        if (parts[3] != null && parseFloat(parts[3]) === 0) return null;
        const c = parts.slice(0, 3).map((p) => Math.max(0, Math.min(255, parseFloat(p))) / 255);
        return c.some((n) => !Number.isFinite(n)) ? null : c;
    }
    return null;
}

const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Внешняя ссылка, которую можно сделать кликабельной в PDF. */
export function safeExternalHref(href) {
    const h = String(href || '').trim();
    return /^(https?:\/\/|mailto:)/i.test(h) ? h : null;
}

const BASE_PX = BOOKMARK_SIZES[3];
const NAMED_PX = { 'x-small': 1, small: 2, medium: 3, large: 4, 'x-large': 5, 'xx-large': 6 };
/** Кегль из CSS → множитель к обычному тексту; null — размер не задан или непонятен. */
function fontScale(value, parent = 1) {
    const v = String(value || '')
        .trim()
        .toLowerCase();
    const n = parseFloat(v);
    let k = null;
    if (v in NAMED_PX) k = BOOKMARK_SIZES[NAMED_PX[v]] / BASE_PX;
    else if (!(n > 0)) return null;
    else if (v.endsWith('px')) k = n / BASE_PX;
    else if (v.endsWith('pt')) k = (n * 4) / 3 / BASE_PX;
    else if (v.endsWith('rem')) k = n;
    else if (v.endsWith('em')) k = n * parent;
    else if (v.endsWith('%')) k = (n / 100) * parent;
    return k && Math.round(Math.max(0.7, Math.min(2.6, k)) * 100) / 100;
}

function styleOf(el, parent) {
    const s = { ...parent };
    const tag = el.tagName;
    if (tag === 'B' || tag === 'STRONG') s.bold = true;
    if (tag === 'I' || tag === 'EM') s.italic = true;
    if (tag === 'U' || tag === 'INS') s.underline = true;
    if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') s.strike = true;
    if (tag === 'CODE' || tag === 'KBD' || tag === 'SAMP') s.code = true;
    if (tag === 'A') {
        const raw = el.getAttribute('href') || '';
        const ext = safeExternalHref(raw);
        if (ext) s.href = ext;
        else if (raw.startsWith('#app/')) s.appLink = true;
    }
    if (tag === 'FONT' && el.getAttribute('color')) {
        const c = parseCssColor(el.getAttribute('color'));
        if (c) s.color = c;
    }
    const st = el.style;
    if (st) {
        const fw = st.fontWeight;
        if (fw === 'bold' || fw === 'bolder' || Number(fw) >= 600) s.bold = true;
        else if (fw === 'normal' || (Number(fw) > 0 && Number(fw) < 600)) s.bold = false;
        if (st.fontStyle === 'italic' || st.fontStyle === 'oblique') s.italic = true;
        else if (st.fontStyle === 'normal') s.italic = false;
        const deco = `${st.textDecoration || ''} ${st.textDecorationLine || ''}`;
        if (deco.includes('underline')) s.underline = true;
        if (deco.includes('line-through')) s.strike = true;
        const k = fontScale(st.fontSize, parent.scale);
        if (k) s.scale = Math.abs(k - 1) < 0.04 ? undefined : k;
        const c = parseCssColor(st.color);
        // Светлый цвет текста (тёмная тема редактора) на белой бумаге не читается.
        if (c) s.color = luminance(c) > 0.82 ? null : c;
        const bg = parseCssColor(st.backgroundColor);
        if (bg && luminance(bg) > 0.35) s.highlight = bg;
    }
    return s;
}

function pushText(runs, text, style) {
    if (!text) return;
    const last = runs[runs.length - 1];
    if (last && !last.br && sameStyle(last, style)) last.text += text;
    else runs.push({ text, ...cleanStyle(style) });
}
function cleanStyle(s) {
    const o = {};
    for (const k of ['bold', 'italic', 'underline', 'strike', 'code', 'href', 'appLink'])
        if (s[k]) o[k] = s[k];
    if (s.scale) o.scale = s.scale;
    if (s.color) o.color = s.color;
    if (s.highlight) o.highlight = s.highlight;
    return o;
}
function sameStyle(run, style) {
    const a = cleanStyle(run);
    const b = cleanStyle(style);
    return JSON.stringify(a) === JSON.stringify(b);
}

/** Схлопывает пробелы как браузер и убирает пустые края. */
export function normalizeRuns(runs) {
    const out = [];
    for (const r of runs) {
        if (r.br) {
            const last = out[out.length - 1];
            if (last && !last.br) last.text = last.text.replace(/ +$/, '');
            out.push({ br: true });
            continue;
        }
        let text = r.text.replace(/[​‌‍﻿]/g, '').replace(/[\s ]+/g, ' ');
        const prev = out[out.length - 1];
        if (!prev || prev.br || /\s$/.test(prev.text)) text = text.replace(/^ /, '');
        if (!text) continue;
        out.push({ ...r, text });
    }
    while (out.length && (out[out.length - 1].br || !out[out.length - 1].text.trim())) {
        const last = out[out.length - 1];
        if (last.br) out.pop();
        else if (!last.text.trim()) out.pop();
        else break;
    }
    const last = out[out.length - 1];
    if (last && !last.br) last.text = last.text.replace(/ +$/, '');
    while (out.length && out[0].br) out.shift();
    return out;
}

const hasText = (runs) => runs.some((r) => !r.br && r.text.trim());

function alignOf(el) {
    const a = (el.style?.textAlign || el.getAttribute?.('align') || '').toLowerCase();
    return a === 'center' || a === 'right' ? a : 'left';
}

/** Внутренние ссылки [текст](#app/...) и голые URL в простом тексте → runs. */
function plainTextRuns(text, style = {}) {
    const runs = [];
    for (const part of splitAppLinkTokens(text)) {
        if (part.type === 'link') {
            pushText(runs, part.label, { ...style, appLink: true });
            continue;
        }
        const lines = part.text.split('\n');
        lines.forEach((line, i) => {
            if (i > 0) runs.push({ br: true });
            let last = 0;
            URL_RE.lastIndex = 0;
            let m;
            while ((m = URL_RE.exec(line))) {
                pushText(runs, line.slice(last, m.index), style);
                pushText(runs, m[1], { ...style, href: m[1] });
                last = m.index + m[1].length;
            }
            pushText(runs, line.slice(last), style);
        });
    }
    return runs;
}

/** Отступ в начале строки обычного текста (пробелы, табуляция) — в PDF он сохраняется. */
function indentedLineRuns(line) {
    const lead = /^[ \t\u00a0]*/.exec(line)[0];
    const runs = plainTextRuns(line.slice(lead.length));
    const pad = Math.min(24, lead.replace(/\t/g, '    ').length);
    if (pad && runs.length) runs[0] = { ...runs[0], pad };
    return runs;
}

function collectInline(node, style, runs) {
    if (node.nodeType === 3) {
        // Голые URL в тексте HTML тоже делаем ссылками (если это не уже ссылка).
        if (style.href || style.code) pushText(runs, node.nodeValue, style);
        // В HTML перевод строки — это пробел, а не разрыв строки.
        else runs.push(...plainTextRuns(node.nodeValue.replace(/\n/g, ' '), style));
        return;
    }
    if (node.nodeType !== 1 || SKIP_TAGS.has(node.tagName)) return;
    if (node.tagName === 'BR') {
        runs.push({ br: true });
        return;
    }
    if (node.tagName === 'IMG') return;
    const st = styleOf(node, style);
    for (const ch of node.childNodes) collectInline(ch, st, runs);
}

function isFigure(el) {
    return (
        el?.nodeType === 1 &&
        el.tagName === 'FIGURE' &&
        (el.hasAttribute('data-shot') || el.hasAttribute('data-shot-temp'))
    );
}

/**
 * @param {Element} container
 * @param {object[]} out
 * @param {{ depth?: number, style?: object }} ctx
 */
function blockify(container, out, ctx = {}) {
    let pending = [];
    let pendingAlign = 'left';
    const flush = () => {
        const runs = normalizeRuns(pending);
        if (hasText(runs)) out.push({ type: 'paragraph', runs, align: pendingAlign });
        pending = [];
        pendingAlign = 'left';
    };
    for (const node of container.childNodes) {
        if (node.nodeType === 1 && SKIP_TAGS.has(node.tagName)) continue;
        if (node.nodeType !== 1 || !BLOCK_TAGS.has(node.tagName)) {
            collectInline(node, ctx.style || {}, pending);
            continue;
        }
        flush();
        handleBlock(node, out, ctx);
    }
    flush();
}

function handleBlock(el, out, ctx) {
    const tag = el.tagName;
    if (isFigure(el)) {
        out.push({ type: 'figures', items: [readFigureModel(el)] });
        return;
    }
    if (tag === 'FIGURE') {
        blockify(el, out, ctx);
        return;
    }
    if (tag === 'HR') {
        out.push({ type: 'hr' });
        return;
    }
    if (/^H[1-6]$/.test(tag)) {
        const runs = [];
        collectInline(el, styleOf(el, ctx.style || {}), runs);
        const norm = normalizeRuns(runs);
        // Уровни редактора: h2 = «Заголовок 1», h3 = «Заголовок 2», h4+ = «Заголовок 3».
        const level = Math.min(3, Math.max(1, Number(tag[1]) - 1 || 1));
        if (hasText(norm)) out.push({ type: 'heading', level, runs: norm });
        return;
    }
    if (tag === 'UL' || tag === 'OL') {
        const list = { type: 'list', ordered: tag === 'OL', items: [] };
        collectList(el, list, 0, ctx);
        if (list.items.length) out.push(list);
        // Изображения внутри пунктов списка выносим сразу после списка, сохраняя порядок.
        for (const fig of el.querySelectorAll('figure[data-shot], figure[data-shot-temp]'))
            out.push({ type: 'figures', items: [readFigureModel(fig)] });
        return;
    }
    if (tag === 'BLOCKQUOTE') {
        const inner = [];
        blockify(el, inner, ctx);
        if (inner.length) out.push({ type: 'quote', blocks: inner });
        return;
    }
    if (tag === 'PRE') {
        const text = (el.textContent || '').replace(/\r\n/g, '\n').replace(/\s+$/, '');
        if (text.trim()) out.push({ type: 'code', text });
        return;
    }
    if (tag === 'TABLE') {
        const rows = [];
        for (const tr of el.querySelectorAll('tr')) {
            const cells = [...tr.children].filter((c) => c.tagName === 'TD' || c.tagName === 'TH');
            if (!cells.length) continue;
            rows.push({
                header: cells.every((c) => c.tagName === 'TH'),
                cells: cells.map((c) => {
                    const runs = [];
                    collectInline(c, styleOf(c, {}), runs);
                    return normalizeRuns(runs);
                }),
            });
        }
        if (rows.length) out.push({ type: 'table', rows });
        return;
    }
    // p, div, section, li вне списка — абзац или контейнер с блоками.
    const hasBlockChild = [...el.children].some((c) => BLOCK_TAGS.has(c.tagName));
    if (hasBlockChild) {
        blockify(el, out, { ...ctx, style: styleOf(el, ctx.style || {}) });
        return;
    }
    const runs = [];
    collectInline(el, styleOf(el, ctx.style || {}), runs);
    const norm = normalizeRuns(runs);
    if (hasText(norm)) out.push({ type: 'paragraph', runs: norm, align: alignOf(el) });
}

function collectList(listEl, list, depth, ctx) {
    let n = Number(listEl.getAttribute('start')) || 1;
    for (const li of listEl.children) {
        if (li.tagName !== 'LI') continue;
        const runs = [];
        const nested = [];
        for (const ch of li.childNodes) {
            if (ch.nodeType === 1 && (ch.tagName === 'UL' || ch.tagName === 'OL')) nested.push(ch);
            else if (ch.nodeType === 1 && isFigure(ch)) continue;
            else if (ch.nodeType === 1 && BLOCK_TAGS.has(ch.tagName)) {
                if (runs.length) runs.push({ br: true });
                collectInline(ch, styleOf(ch, ctx.style || {}), runs);
            } else collectInline(ch, ctx.style || {}, runs);
        }
        const norm = normalizeRuns(runs);
        if (hasText(norm)) {
            list.items.push({
                runs: norm,
                depth,
                marker: list.ordered ? `${n}.` : null,
                ordered: listEl.tagName === 'OL',
                index: n,
            });
        }
        n += 1;
        for (const sub of nested) {
            const subList = { ordered: sub.tagName === 'OL', items: list.items };
            collectList(sub, subList, depth + 1, ctx);
        }
    }
}

/** Соседние изображения «Рядом» (между ними только пустые абзацы) → одна строка. */
function groupRows(blocks) {
    const out = [];
    for (const b of blocks) {
        const prev = out[out.length - 1];
        if (
            b.type === 'figures' &&
            b.items.length === 1 &&
            b.items[0].align === 'row' &&
            prev?.type === 'figures' &&
            prev.items.every((f) => f.align === 'row')
        ) {
            prev.items.push(b.items[0]);
            continue;
        }
        if (b.type === 'quote') b.blocks = groupRows(b.blocks);
        out.push(b);
    }
    return out;
}

/**
 * Описание закладки → блоки. HTML разбирается DOMParser (без выполнения скриптов и загрузки картинок).
 * @param {{ description?: string, descriptionHtml?: string }} bookmark
 */
export function bookmarkContentBlocks(bookmark) {
    const html = typeof bookmark?.descriptionHtml === 'string' ? bookmark.descriptionHtml : '';
    if (html.trim() && typeof DOMParser !== 'undefined') {
        const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
        const out = [];
        blockify(doc.body, out, {});
        return groupRows(out);
    }
    const text = typeof bookmark?.description === 'string' ? bookmark.description : '';
    if (!text.trim()) return [];
    return text
        .replace(/\r\n/g, '\n')
        .split(/\n{2,}/)
        .map((chunk) =>
            normalizeRuns(
                chunk
                    .split('\n')
                    .flatMap((line, i) => [
                        ...(i ? [{ br: true }] : []),
                        ...indentedLineRuns(line),
                    ]),
            ),
        )
        .filter(hasText)
        .map((runs) => ({ type: 'paragraph', runs, align: 'left' }));
}

/** ID скриншотов, которые стоят в тексте (в порядке появления). */
export function referencedShotIds(blocks) {
    const ids = [];
    const walk = (list) => {
        for (const b of list) {
            if (b.type === 'figures') for (const f of b.items) if (f.shot != null) ids.push(f.shot);
            if (b.type === 'quote') walk(b.blocks);
        }
    };
    walk(blocks);
    return ids;
}
