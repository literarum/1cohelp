'use strict';

/**
 * Вёрстка закладок в PDF (pdf-lib): аккуратная типографика PT Serif + PT Sans,
 * изображения на своих местах в тексте (с кадром, поворотом, отражением, шириной,
 * подписью и расположением «рядом»), кликабельные ссылки, колонтитулы с номерами страниц,
 * обложка и оглавление для экспорта всех закладок.
 */

import { formatDateLong } from '../utils/datetime.js';
import { formatBytes } from '../utils/format.js';
import { pluralRu } from '../utils/plural.js';
import { bookmarkContentBlocks, referencedShotIds } from './bookmark-pdf-content.js';

// ------------------------------------------------------------------ макет страницы
export const PAGE = Object.freeze({ w: 595.28, h: 841.89 });
const M = Object.freeze({ left: 64, right: 64, top: 70, bottom: 72 });
const CONTENT_W = PAGE.w - M.left - M.right;

// Палитра для печати: глубокие нейтральные тона и один фирменный акцент.
const C = Object.freeze({
    ink: [0.067, 0.078, 0.11],
    body: [0.16, 0.18, 0.22],
    muted: [0.42, 0.45, 0.5],
    faint: [0.62, 0.64, 0.68],
    hairline: [0.88, 0.89, 0.91],
    tint: [0.965, 0.968, 0.975],
    accent: [0.43, 0.16, 0.85],
    accentSoft: [0.955, 0.94, 0.995],
    accentLine: [0.8, 0.72, 0.97],
    link: [0.3, 0.17, 0.78],
});

const T = Object.freeze({
    body: { size: 11, leading: 17 },
    small: { size: 9.5, leading: 14 },
    h1: { size: 17, leading: 22, before: 18, after: 8 },
    h2: { size: 14, leading: 19, before: 14, after: 6 },
    h3: { size: 12, leading: 17, before: 12, after: 4 },
    paraGap: 8,
});

export const BOOKMARK_PDF_FONTS = Object.freeze({
    serif: 'PT_Serif-Web-Regular.ttf',
    serifBold: 'PT_Serif-Web-Bold.ttf',
    serifItalic: 'PT_Serif-Web-Italic.ttf',
    sans: 'PT_Sans-Web-Regular.ttf',
    sansBold: 'PT_Sans-Web-Bold.ttf',
});

// ------------------------------------------------------------------ документ и курсор

class Doc {
    constructor(PDFLib, pdf, fonts, opts = {}) {
        this.L = PDFLib;
        this.pdf = pdf;
        this.f = fonts;
        this.page = null;
        this.y = 0;
        this.opts = opts;
        this.pageMeta = new Map(); // page → { title } для колонтитула
        this.currentTitle = opts.runningTitle || '';
        this.charsets = new Map();
    }
    rgb(c) {
        return this.L.rgb(c[0], c[1], c[2]);
    }
    newPage() {
        this.page = this.pdf.addPage([PAGE.w, PAGE.h]);
        this.pageMeta.set(this.page, { title: this.currentTitle });
        this.y = PAGE.h - M.top;
        return this.page;
    }
    /** Места до нижнего поля. */
    room() {
        return this.y - M.bottom;
    }
    ensure(h) {
        if (!this.page || this.y - h < M.bottom) this.newPage();
    }
    /** Убирает символы, которых нет в шрифте (эмодзи и т. п.), чтобы не рисовать «пустые квадраты». */
    clean(font, text) {
        let set = this.charsets.get(font);
        if (!set) {
            try {
                set = new Set(font.getCharacterSet());
            } catch {
                set = null;
            }
            this.charsets.set(font, set);
        }
        const s = String(text).replace(/\t/g, '    ');
        if (!set) return s;
        let out = '';
        for (const ch of s) {
            const cp = ch.codePointAt(0);
            if (cp === 32 || set.has(cp)) out += ch;
            else if (cp === 0x2011 || cp === 0x2010) out += '-';
            else if (cp === 0x00a0) out += ' ';
        }
        return out;
    }
    width(font, size, text) {
        return font.widthOfTextAtSize(this.clean(font, text), size);
    }
    text(str, { x, y, font, size, color, slant = false }) {
        const s = this.clean(font, str);
        if (!s) return;
        const opts = { x, y, size, font, color: this.rgb(color || C.body) };
        // Своего курсива у начертания нет (жирный курсив, шрифт без засечек) — наклон.
        if (slant && this.L.degrees) opts.ySkew = this.L.degrees(12);
        this.page.drawText(s, opts);
    }
    rect(x, y, w, h, color, extra = {}) {
        this.page.drawRectangle({ x, y, width: w, height: h, color: this.rgb(color), ...extra });
    }
    line(x1, y1, x2, y2, thickness, color) {
        this.page.drawLine({
            start: { x: x1, y: y1 },
            end: { x: x2, y: y2 },
            thickness,
            color: this.rgb(color),
        });
    }
    /** Скруглённый прямоугольник (x, y — левый нижний угол). */
    roundRect(x, y, w, h, r, color, border = null) {
        const rr = Math.min(r, h / 2, w / 2);
        const p = `M ${rr} 0 H ${w - rr} Q ${w} 0 ${w} ${rr} V ${h - rr} Q ${w} ${h} ${w - rr} ${h} H ${rr} Q 0 ${h} 0 ${h - rr} V ${rr} Q 0 0 ${rr} 0 Z`;
        const opts = { x, y: y + h };
        if (color) opts.color = this.rgb(color);
        if (border) {
            opts.borderColor = this.rgb(border.color);
            opts.borderWidth = border.width;
        }
        this.page.drawSvgPath(p, opts);
    }
    link(page, rect, uri) {
        const { PDFString } = this.L;
        const ctx = this.pdf.context;
        const annot = ctx.obj({
            Type: 'Annot',
            Subtype: 'Link',
            Rect: rect,
            Border: [0, 0, 0],
            A: { Type: 'Action', S: 'URI', URI: PDFString.of(uri) },
        });
        page.node.addAnnot(ctx.register(annot));
    }
    goTo(page, rect, targetPage, targetY) {
        const ctx = this.pdf.context;
        const annot = ctx.obj({
            Type: 'Annot',
            Subtype: 'Link',
            Rect: rect,
            Border: [0, 0, 0],
            Dest: [targetPage.ref, 'XYZ', null, targetY, null],
        });
        page.node.addAnnot(ctx.register(annot));
    }
}

// ------------------------------------------------------------------ текст с оформлением

function fontFor(d, run, family) {
    const f = d.f;
    if (family === 'sans' || run.code) return run.bold ? f.sansBold : f.sans;
    if (run.bold) return f.serifBold;
    if (run.italic) return f.serifItalic;
    return f.serif;
}

/** Делит runs на слова и пробелы с размерами. */
function tokenize(d, runs, family, size) {
    const tokens = [];
    for (const run of runs) {
        if (run.br) {
            tokens.push({ br: true });
            continue;
        }
        const font = fontFor(d, run, family);
        const own = run.scale ? T.body.size * run.scale : size;
        const sz = run.code ? own * 0.92 : own;
        if (run.pad)
            tokens.push({ text: '', run: {}, font, size: sz, w: run.pad * d.width(font, sz, ' ') });
        for (const part of run.text.split(/( +)/)) {
            if (!part) continue;
            const space = /^ +$/.test(part);
            tokens.push({
                text: space ? ' ' : part,
                space,
                run,
                font,
                size: sz,
                w: d.width(font, sz, space ? ' ' : part),
            });
        }
    }
    return tokens;
}

/** Разбивка на строки по ширине; длинные слова (URL) режутся по символам. */
function breakLines(d, tokens, maxW) {
    const lines = [];
    let cur = [];
    let w = 0;
    const push = () => {
        while (cur.length && cur[cur.length - 1].space) w -= cur.pop().w;
        lines.push({ tokens: cur, w });
        cur = [];
        w = 0;
    };
    for (const t of tokens) {
        if (t.br) {
            push();
            continue;
        }
        if (t.space) {
            if (!cur.length) continue;
            cur.push(t);
            w += t.w;
            continue;
        }
        if (w + t.w <= maxW) {
            cur.push(t);
            w += t.w;
            continue;
        }
        if (cur.length) push();
        if (t.w <= maxW) {
            cur.push(t);
            w += t.w;
            continue;
        }
        let rest = t.text;
        while (rest) {
            let n = 1;
            while (n < rest.length && d.width(t.font, t.size, rest.slice(0, n + 1)) <= maxW) n++;
            const piece = rest.slice(0, n);
            rest = rest.slice(n);
            const pw = d.width(t.font, t.size, piece);
            cur.push({ ...t, text: piece, w: pw });
            w += pw;
            if (rest) push();
        }
    }
    if (cur.length) push();
    return lines;
}

/** Рисует одну строку; возвращает ничего. y — базовая линия. */
function drawLine(d, line, x, y, { color, size }) {
    let cx = x;
    // Подложки выделения — до текста.
    for (const t of line.tokens) {
        if (t.run.highlight || t.run.code) {
            d.rect(cx - 0.5, y - t.size * 0.28, t.w + 1, t.size * 1.22, t.run.highlight || C.tint);
        }
        cx += t.w;
    }
    cx = x;
    for (const t of line.tokens) {
        const c = t.run.href || t.run.appLink ? C.link : t.run.color || color;
        const slant = !!t.run.italic && t.font !== d.f.serifItalic;
        if (!t.space) d.text(t.text, { x: cx, y, font: t.font, size: t.size, color: c, slant });
        if (t.run.underline || t.run.href)
            d.line(cx, y - 1.6, cx + t.w, y - 1.6, 0.6, t.run.href ? C.accentLine : c);
        if (t.run.strike) d.line(cx, y + t.size * 0.3, cx + t.w, y + t.size * 0.3, 0.7, c);
        if (t.run.href && !t.space)
            d.link(d.page, [cx, y - 3, cx + t.w, y + size * 0.9], t.run.href);
        cx += t.w;
    }
}

/**
 * Абзац текста с переносом между страницами (не оставляет одну строку внизу страницы).
 */
function flowText(d, runs, opts = {}) {
    const {
        family = 'serif',
        size = T.body.size,
        leading = T.body.leading,
        color = C.body,
        indent = 0,
        width = CONTENT_W - indent,
        align = 'left',
        before,
        decorate,
    } = opts;
    const lines = breakLines(d, tokenize(d, runs, family, size), width);
    if (!lines.length) return 0;
    // Строка с крупным текстом выше обычной.
    const ratio = lines.map((l) => Math.max(1, ...l.tokens.map((t) => t.size / size)));
    const minFirst = ratio.slice(0, 2).reduce((sum, k) => sum + k * leading, 0);
    d.ensure(minFirst);
    before?.();
    lines.forEach((line, i) => {
        const keepLastTwo = lines.length - i === 2 && lines.length > 3;
        const height = leading * ratio[i];
        d.ensure(keepLastTwo ? height + leading * ratio[i + 1] : height);
        const base = d.y - size * ratio[i];
        let x = M.left + indent;
        if (align === 'center') x += (width - line.w) / 2;
        else if (align === 'right') x += width - line.w;
        decorate?.(d.y, height, i);
        drawLine(d, line, x, base, { color, size });
        d.y -= height;
    });
    return lines.length;
}

// ------------------------------------------------------------------ блоки

function drawHeading(d, block) {
    const t = block.level === 1 ? T.h1 : block.level === 2 ? T.h2 : T.h3;
    d.ensure(t.before + t.leading * 2 + T.body.leading * 2);
    if (d.y < PAGE.h - M.top - 1) d.y -= t.before;
    flowText(
        d,
        block.runs.map((r) => (r.br ? r : { ...r, bold: true })),
        {
            family: 'sans',
            size: t.size,
            leading: t.leading,
            color: C.ink,
        },
    );
    if (block.level === 1) {
        d.y -= 3;
        d.line(M.left, d.y, M.left + 24, d.y, 1.6, C.accent);
        d.y -= 7;
    }
    d.y -= t.after;
}

function drawParagraph(d, block, indent = 0, opts = {}) {
    flowText(d, block.runs, { indent, align: block.align, ...opts });
    d.y -= T.paraGap;
}

function drawList(d, block, baseIndent = 0) {
    for (const item of block.items) {
        const indent = baseIndent + 18 + item.depth * 16;
        const marker = item.marker || (item.depth % 2 ? '–' : '•');
        flowText(d, item.runs, {
            indent,
            before: () => {
                const font = item.marker ? d.f.sans : d.f.serif;
                const mw = d.width(font, T.body.size, marker);
                d.text(marker, {
                    x: M.left + indent - 7 - mw,
                    y: d.y - T.body.size,
                    font,
                    size: T.body.size,
                    color: item.marker ? C.muted : C.accent,
                });
            },
        });
        d.y -= 3;
    }
    d.y -= T.paraGap - 3;
}

function drawQuote(d, block) {
    const pad = 14;
    for (const inner of block.blocks) {
        if (inner.type === 'paragraph' || inner.type === 'heading') {
            flowText(
                d,
                inner.runs.map((r) => (r.br ? r : { ...r, italic: true })),
                {
                    indent: pad,
                    width: CONTENT_W - pad * 2,
                    color: C.body,
                    decorate: (top, leading) => {
                        d.rect(M.left, top - leading - 2, CONTENT_W, leading + 2, C.accentSoft);
                        d.rect(M.left, top - leading - 2, 2.4, leading + 2, C.accent);
                    },
                },
            );
            d.y -= 2;
        } else drawBlock(d, inner);
    }
    d.y -= T.paraGap;
}

function drawCode(d, block) {
    const size = 9.5;
    const leading = 14;
    const pad = 10;
    d.ensure(leading * 2 + pad);
    d.y -= 2;
    const spaceW = d.width(d.f.sans, size, ' ');
    for (const raw of block.text.split('\n')) {
        // Отступы строк кода сохраняются (табуляция = 4 пробела).
        const expanded = raw.replace(/\t/g, '    ');
        const lead = Math.min(expanded.length - expanded.trimStart().length, 40);
        const indentW = lead * spaceW;
        const lines = breakLines(
            d,
            tokenize(d, [{ text: expanded.trimStart() || ' ', code: false }], 'sans', size),
            CONTENT_W - pad * 2 - indentW,
        );
        for (const line of lines.length ? lines : [{ tokens: [], w: 0 }]) {
            d.ensure(leading);
            d.rect(M.left, d.y - leading, CONTENT_W, leading, C.tint);
            d.rect(M.left, d.y - leading, 2, leading, C.hairline);
            drawLine(d, line, M.left + pad + indentW, d.y - size - 2, { color: C.body, size });
            d.y -= leading;
        }
    }
    d.y -= T.paraGap + 2;
}

function drawTable(d, block) {
    const cols = Math.max(...block.rows.map((r) => r.cells.length));
    const colW = CONTENT_W / cols;
    const pad = 6;
    const size = T.small.size;
    const leading = T.small.leading;
    d.y -= 2;
    block.rows.forEach((row, ri) => {
        const header = row.header;
        const laid = row.cells.map((cell) =>
            breakLines(
                d,
                tokenize(
                    d,
                    header ? cell.map((r) => (r.br ? r : { ...r, bold: true })) : cell,
                    'sans',
                    size,
                ),
                colW - pad * 2,
            ),
        );
        const h = Math.max(1, ...laid.map((l) => l.length)) * leading + pad * 2 - 4;
        d.ensure(h);
        const top = d.y;
        if (header) d.rect(M.left, top - h, CONTENT_W, h, C.tint);
        laid.forEach((lines, ci) => {
            let y = top - pad - size + 1;
            for (const line of lines) {
                drawLine(d, line, M.left + ci * colW + pad, y, { color: C.body, size });
                y -= leading;
            }
        });
        d.line(M.left, top - h, M.left + CONTENT_W, top - h, 0.5, C.hairline);
        if (ri === 0) d.line(M.left, top, M.left + CONTENT_W, top, 0.5, C.hairline);
        for (let ci = 1; ci < cols; ci++)
            d.line(M.left + ci * colW, top, M.left + ci * colW, top - h, 0.5, C.hairline);
        d.y = top - h;
    });
    d.y -= T.paraGap + 4;
}

function drawRule(d) {
    d.ensure(20);
    d.y -= 8;
    const cx = M.left + CONTENT_W / 2;
    for (const dx of [-14, 0, 14]) d.roundRect(cx + dx - 1.4, d.y - 1.4, 2.8, 2.8, 1.4, C.faint);
    d.y -= 14;
}

// ------------------------------------------------------------------ изображения

/** Подготовленное изображение: кадр → поворот/отражение → уменьшение до разумного размера. */
async function prepareImage(blob, model) {
    if (!(blob instanceof Blob)) return null;
    const canCanvas = typeof createImageBitmap === 'function' && typeof document !== 'undefined';
    if (!canCanvas) {
        const t = blob.type;
        if (t !== 'image/png' && t !== 'image/jpeg') return null;
        return { bytes: new Uint8Array(await blob.arrayBuffer()), png: t === 'image/png' };
    }
    const bmp = await createImageBitmap(blob);
    const c = model.crop || { x: 0, y: 0, w: 1, h: 1 };
    const sx = Math.round(c.x * bmp.width);
    const sy = Math.round(c.y * bmp.height);
    const sw = Math.max(1, Math.round(c.w * bmp.width));
    const sh = Math.max(1, Math.round(c.h * bmp.height));
    const quarter = model.rotate === 90 || model.rotate === 270;
    // ~200 dpi при ширине полосы набора — резкость на печати без раздувания файла.
    const scale = Math.min(1, 1800 / Math.max(sw, sh));
    const dw = Math.max(1, Math.round(sw * scale));
    const dh = Math.max(1, Math.round(sh * scale));
    const canvas = document.createElement('canvas');
    canvas.width = quarter ? dh : dw;
    canvas.height = quarter ? dw : dh;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        bmp.close?.();
        return null;
    }
    const png =
        blob.type === 'image/png' || blob.type === 'image/gif' || blob.type === 'image/webp';
    if (!png) {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(((model.rotate || 0) * Math.PI) / 180);
    ctx.scale(model.flip?.includes('h') ? -1 : 1, model.flip?.includes('v') ? -1 : 1);
    ctx.drawImage(bmp, sx, sy, sw, sh, -dw / 2, -dh / 2, dw, dh);
    bmp.close?.();
    const type = png ? 'image/png' : 'image/jpeg';
    const out = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.9));
    if (!out) return null;
    return { bytes: new Uint8Array(await out.arrayBuffer()), png };
}

async function embedFigure(d, figure, loadBlob) {
    try {
        const blob = await loadBlob(figure.shot);
        const prepared = await prepareImage(blob, figure);
        if (!prepared) return null;
        const img = prepared.png
            ? await d.pdf.embedPng(prepared.bytes).catch(() => d.pdf.embedJpg(prepared.bytes))
            : await d.pdf.embedJpg(prepared.bytes).catch(() => d.pdf.embedPng(prepared.bytes));
        return img;
    } catch (e) {
        console.warn('[PDF закладки] изображение не встроено', figure.shot, e);
        return null;
    }
}

function captionLines(d, text, width) {
    return breakLines(d, tokenize(d, [{ text, italic: true }], 'serif', 9), width);
}

function drawFrame(d, x, y, w, h, frame) {
    if (frame === 'shadow') {
        for (let i = 3; i >= 1; i--)
            d.rect(x + i * 0.6, y - i * 0.9, w, h, [
                0.9 + i * 0.02,
                0.9 + i * 0.02,
                0.92 + i * 0.02,
            ]);
    }
    if (frame !== 'none') {
        d.page.drawRectangle({
            x: x - 0.25,
            y: y - 0.25,
            width: w + 0.5,
            height: h + 0.5,
            borderColor: d.rgb(C.hairline),
            borderWidth: 0.6,
        });
    }
}

async function drawFigures(d, block, loadBlob) {
    const items = [];
    for (const fig of block.items) {
        const img = await embedFigure(d, fig, loadBlob);
        if (img) items.push({ fig, img });
    }
    if (!items.length) return;
    const maxH = (PAGE.h - M.top - M.bottom) * 0.62;
    const gap = 12;
    let slots;
    if (items.length > 1) {
        // «Рядом»: ширины пропорционально заданным, вся строка — по ширине полосы.
        const total = items.reduce((s, it) => s + (it.fig.width || 50), 0);
        const free = CONTENT_W - gap * (items.length - 1);
        slots = items.map((it) => free * ((it.fig.width || 50) / total));
    } else {
        const f = items[0].fig;
        const pct = f.align === 'wide' ? 100 : f.width || 100;
        slots = [CONTENT_W * (pct / 100)];
    }
    const boxes = items.map((it, i) => {
        const { width, height } = it.img.scale(1);
        let w = slots[i];
        let h = (w * height) / width;
        if (h > maxH) {
            w *= maxH / h;
            h = maxH;
        }
        const cap = it.fig.caption ? captionLines(d, it.fig.caption, Math.max(w, 120)) : [];
        return { ...it, w, h, cap };
    });
    const capH = Math.max(0, ...boxes.map((b) => (b.cap.length ? b.cap.length * 12.5 + 6 : 0)));
    let rowH = Math.max(...boxes.map((b) => b.h)) + capH;
    // Не помещается в остаток страницы, но остаток большой — слегка уменьшаем (до 60 %),
    // чтобы не оставлять внизу пустоту; иначе переносим на следующую страницу.
    const room = d.room() - 14;
    if (d.page && rowH + 10 > room) {
        const k = (room - capH) / (rowH - capH);
        if (k >= 0.6 && k < 1) {
            for (const b of boxes) {
                b.w *= k;
                b.h *= k;
            }
            rowH = Math.max(...boxes.map((b) => b.h)) + capH;
        }
    }
    d.ensure(rowH + 10);
    d.y -= 4;
    const top = d.y;
    let x;
    if (boxes.length > 1) x = M.left;
    else {
        const b = boxes[0];
        const align = b.fig.align;
        x =
            align === 'left'
                ? M.left
                : align === 'right'
                  ? M.left + CONTENT_W - b.w
                  : M.left + (CONTENT_W - b.w) / 2;
    }
    boxes.forEach((b, i) => {
        const slotX = boxes.length > 1 ? x + (slots[i] - b.w) / 2 : x;
        const y = top - b.h;
        drawFrame(d, slotX, y, b.w, b.h, b.fig.frame);
        d.page.drawImage(b.img, { x: slotX, y, width: b.w, height: b.h });
        let cy = y - 6;
        for (const line of b.cap) {
            const lx = slotX + (b.w - line.w) / 2;
            drawLine(d, line, Math.max(M.left, lx), cy - 9, { color: C.muted, size: 9 });
            cy -= 12.5;
        }
        if (boxes.length > 1) x += slots[i] + gap;
    });
    d.y = top - rowH - T.paraGap - 6;
}

// ------------------------------------------------------------------ шапка закладки

function drawEyebrow(d, text, x, y, color = C.accent, size = 8) {
    let cx = x;
    for (const ch of text.toUpperCase()) {
        d.text(ch, { x: cx, y, font: d.f.sansBold, size, color });
        cx += d.width(d.f.sansBold, size, ch) + size * 0.14;
    }
    return cx - x;
}

function pill(d, text, x, y, { bg = C.accentSoft, fg = C.accent, size = 8.5 } = {}) {
    const w = d.width(d.f.sans, size, text) + 14;
    const h = size + 8;
    d.roundRect(x, y, w, h, h / 2, bg);
    d.text(text, { x: x + 7, y: y + 4.6, font: d.f.sans, size, color: fg });
    return w;
}

/**
 * Шапка: надзаголовок, заголовок, мета (папка, дата, теги), ссылка.
 * @param {'single'|'entry'} variant
 */
function drawBookmarkHeader(d, bookmark, { variant = 'single', folderName = '' } = {}) {
    const single = variant === 'single';
    const titleSize = single ? 25 : 18;
    const titleLeading = single ? 31 : 23;
    const title = String(bookmark.title || 'Без названия').trim();
    d.ensure(single ? 120 : 110);
    if (single) {
        drawEyebrow(d, bookmark.kind || (bookmark.url ? 'Закладка' : 'Заметка'), M.left, d.y - 8);
        d.y -= 22;
    }
    flowText(d, [{ text: title, bold: true }], {
        family: 'sans',
        size: titleSize,
        leading: titleLeading,
        color: C.ink,
    });
    d.y -= 4;
    // Мета-строка
    const meta = [];
    const regl = bookmark.kind === 'Регламент';
    if (folderName) meta.push(`${regl ? 'Категория' : 'Папка'}: ${folderName}`);
    const date = formatDateLong(bookmark.dateAdded || bookmark.createdAt, '');
    if (date) meta.push(`${regl ? 'Добавлен' : 'Добавлена'} ${date}`);
    const updated = formatDateLong(bookmark.dateUpdated || bookmark.updatedAt, '');
    if (updated && updated !== date) meta.push(`${regl ? 'изменён' : 'изменена'} ${updated}`);
    if (meta.length) {
        d.ensure(16);
        d.text(meta.join('  ·  '), {
            x: M.left,
            y: d.y - 9,
            font: d.f.sans,
            size: 9,
            color: C.muted,
        });
        d.y -= 16;
    }
    const tags = Array.isArray(bookmark.tags) ? bookmark.tags.filter(Boolean).slice(0, 12) : [];
    if (tags.length) {
        let x = M.left;
        d.ensure(22);
        const rowY = d.y - 16.5;
        let y = rowY;
        for (const tag of tags) {
            const label = `#${String(tag).trim()}`;
            const w = d.width(d.f.sans, 8.5, label) + 14;
            if (x + w > M.left + CONTENT_W) {
                x = M.left;
                y -= 21;
                d.y -= 21;
            }
            x += pill(d, label, x, y) + 5;
        }
        d.y -= 23;
    }
    if (bookmark.url) {
        const url = String(bookmark.url).trim();
        const href = /^(https?:\/\/|mailto:)/i.test(url) ? url : null;
        const label = 'Ссылка';
        const runs = [{ text: url, href: href || undefined }];
        const lines = breakLines(d, tokenize(d, runs, 'sans', 9.5), CONTENT_W - 70);
        const h = lines.length * 13.5 + 14;
        d.ensure(h + 6);
        d.y -= 4;
        d.roundRect(M.left, d.y - h, CONTENT_W, h, 7, C.tint);
        d.text(label.toUpperCase(), {
            x: M.left + 12,
            y: d.y - 7 - 9.5 + 1,
            font: d.f.sansBold,
            size: 7.5,
            color: C.muted,
        });
        let y = d.y - 7 - 9.5;
        for (const line of lines) {
            drawLine(d, line, M.left + 62, y, { color: C.link, size: 9.5 });
            y -= 13.5;
        }
        d.y -= h + 4;
    }
    // Разделитель: короткая акцентная черта на волосяной линии.
    d.ensure(20);
    d.y -= 8;
    d.line(M.left, d.y, M.left + CONTENT_W, d.y, 0.5, C.hairline);
    d.line(M.left, d.y, M.left + 36, d.y, 1.8, C.accent);
    d.y -= 18;
}

// ------------------------------------------------------------------ тело закладки

function drawBlock(d, block) {
    switch (block.type) {
        case 'heading':
            return drawHeading(d, block);
        case 'paragraph':
            return drawParagraph(d, block);
        case 'list':
            return drawList(d, block);
        case 'quote':
            return drawQuote(d, block);
        case 'code':
            return drawCode(d, block);
        case 'table':
            return drawTable(d, block);
        case 'hr':
            return drawRule(d);
        default:
            return undefined;
    }
}

function sectionTitle(d, text) {
    d.ensure(46);
    d.y -= 10;
    drawEyebrow(d, text, M.left, d.y - 8, C.muted, 7.5);
    d.y -= 14;
    d.line(M.left, d.y, M.left + CONTENT_W, d.y, 0.5, C.hairline);
    d.y -= 12;
}

function drawAttachments(d, pdfFiles) {
    if (!Array.isArray(pdfFiles) || !pdfFiles.length) return;
    sectionTitle(d, `Вложения · ${pdfFiles.length}`);
    for (const pdf of pdfFiles) {
        const name = String(pdf?.filename || 'file.pdf').trim();
        const size = formatBytes(pdf?.size || pdf?.blob?.size || 0);
        const h = 30;
        d.ensure(h + 6);
        const y = d.y - h;
        d.roundRect(M.left, y, CONTENT_W, h, 7, null, { color: C.hairline, width: 0.7 });
        d.roundRect(M.left + 9, y + 7, 26, 16, 3, [0.86, 0.2, 0.22]);
        d.text('PDF', {
            x: M.left + 13.3,
            y: y + 11.6,
            font: d.f.sansBold,
            size: 7.5,
            color: [1, 1, 1],
        });
        const sizeW = d.width(d.f.sans, 9, size);
        const nameLines = breakLines(
            d,
            tokenize(d, [{ text: name }], 'sans', 10),
            CONTENT_W - 70 - sizeW,
        );
        d.text(nameLines[0]?.tokens.map((t) => t.text).join('') || name, {
            x: M.left + 44,
            y: y + 11,
            font: d.f.sans,
            size: 10,
            color: C.ink,
        });
        d.text(size, {
            x: M.left + CONTENT_W - 12 - sizeW,
            y: y + 11,
            font: d.f.sans,
            size: 9,
            color: C.muted,
        });
        d.y = y - 6;
    }
    d.text('Файлы вложений хранятся в приложении и в этот документ не встраиваются.', {
        x: M.left,
        y: d.y - 9,
        font: d.f.serifItalic,
        size: 8.5,
        color: C.faint,
    });
    d.y -= 20;
}

/**
 * Тело закладки: описание с изображениями на своих местах, затем неразмещённые изображения и вложения.
 * @param {Doc} d
 * @param {object} bookmark
 * @param {{ screenshots: object[], pdfFiles: object[] }} assets
 */
async function drawBookmarkBody(d, bookmark, { screenshots = [], pdfFiles = [] } = {}) {
    const blocks = bookmarkContentBlocks(bookmark);
    const byId = new Map();
    for (const s of screenshots) if (s && s.id != null) byId.set(Number(s.id), s);
    const loadBlob = async (id) => {
        const rec = byId.get(Number(id));
        let blob = rec?.blob;
        if (
            blob &&
            !(blob instanceof Blob) &&
            (blob instanceof ArrayBuffer || ArrayBuffer.isView(blob))
        )
            blob = new Blob([blob], { type: rec.type || 'image/png' });
        return blob instanceof Blob ? blob : null;
    };
    if (!blocks.length) {
        flowText(
            d,
            [
                {
                    text: bookmark.kind
                        ? 'Текст не заполнен.'
                        : bookmark.url
                          ? 'Описание не заполнено.'
                          : 'Текст заметки пуст.',
                    italic: true,
                },
            ],
            {
                color: C.faint,
            },
        );
        d.y -= T.paraGap;
    }
    for (const block of blocks) {
        if (block.type === 'figures') await drawFigures(d, block, loadBlob);
        else drawBlock(d, block);
    }
    // Старые закладки: изображения прикреплены, но в тексте не размещены — в конце, по порядку.
    const placed = new Set(referencedShotIds(blocks).map(Number));
    const rest = screenshots
        .filter((s) => s && s.id != null && !placed.has(Number(s.id)))
        .sort((a, b) => Number(a.id) - Number(b.id));
    if (rest.length) {
        sectionTitle(d, `Изображения · ${rest.length}`);
        for (const s of rest)
            await drawFigures(
                d,
                {
                    items: [
                        {
                            shot: Number(s.id),
                            align: 'center',
                            width: 100,
                            crop: null,
                            rotate: 0,
                            flip: '',
                            frame: '',
                            caption: null,
                        },
                    ],
                },
                loadBlob,
            );
    }
    drawAttachments(d, pdfFiles);
}

// ------------------------------------------------------------------ колонтитулы, обложка, оглавление

function drawFooters(d, { skipFirst = false, brand = 'Copilot 1CO' } = {}) {
    const pages = d.pdf.getPages();
    const total = pages.length;
    pages.forEach((page, i) => {
        if (skipFirst && i === 0) return;
        d.page = page;
        const y = 40;
        d.line(M.left, y + 12, M.left + CONTENT_W, y + 12, 0.4, C.hairline);
        const meta = d.pageMeta.get(page);
        const full = brand + (meta?.title ? `  ·  ${meta.title}` : '');
        let left = full;
        const maxW = CONTENT_W - 80;
        while (left.length > 4 && d.width(d.f.sans, 7.5, left + '…') > maxW)
            left = left.slice(0, -1);
        if (left !== full) left = left.trimEnd() + '…';
        d.text(left, { x: M.left, y, font: d.f.sans, size: 7.5, color: C.faint });
        const num = `${i + 1} / ${total}`;
        const w = d.width(d.f.sans, 7.5, num);
        d.text(num, { x: M.left + CONTENT_W - w, y, font: d.f.sans, size: 7.5, color: C.muted });
    });
}

function drawCover(d, { count, folders, date }) {
    d.newPage();
    const page = d.page;
    // Акцентная полоса слева и мягкий фон верхней трети.
    d.rect(0, PAGE.h * 0.58, PAGE.w, PAGE.h * 0.42, C.accentSoft);
    d.rect(0, 0, 7, PAGE.h, C.accent);
    const x = M.left + 6;
    drawEyebrow(d, 'Copilot 1CO', x, PAGE.h - 150, C.accent, 9);
    d.text('Закладки', { x, y: PAGE.h - 210, font: d.f.sansBold, size: 46, color: C.ink });
    d.line(x, PAGE.h - 232, x + 54, PAGE.h - 232, 2.4, C.accent);
    const sub =
        `${count} ${pluralRu(count, 'закладка', 'закладки', 'закладок')}` +
        (folders ? `  ·  ${folders} ${pluralRu(folders, 'папка', 'папки', 'папок')}` : '');
    d.text(sub, { x, y: PAGE.h - 262, font: d.f.serif, size: 14, color: C.body });
    d.text(`Экспорт от ${date}`, { x, y: M.bottom + 10, font: d.f.sans, size: 9, color: C.muted });
    return page;
}

/** Сколько страниц займёт оглавление (до вёрстки тела, чтобы номера страниц были известны). */
function tocPageCount(groups) {
    const rowH = 19;
    const headH = 30;
    const first = PAGE.h - M.top - M.bottom - 70;
    const other = PAGE.h - M.top - M.bottom;
    let pages = 1;
    let room = first;
    for (const g of groups) {
        const need = [headH, ...g.items.map(() => rowH)];
        for (const h of need) {
            if (room < h) {
                pages += 1;
                room = other;
            }
            room -= h;
        }
    }
    return pages;
}

function drawToc(d, tocPages, groups, entries) {
    let pi = 0;
    d.page = tocPages[0];
    d.y = PAGE.h - M.top;
    drawEyebrow(d, 'Содержание', M.left, d.y - 9, C.accent, 9);
    d.y -= 44;
    const nextPage = () => {
        pi += 1;
        d.page = tocPages[pi];
        d.y = PAGE.h - M.top;
    };
    for (const g of groups) {
        if (d.y - 30 < M.bottom) nextPage();
        d.text(g.name, { x: M.left, y: d.y - 14, font: d.f.sansBold, size: 11.5, color: C.ink });
        const nameW = d.width(d.f.sansBold, 11.5, g.name);
        d.text(`· ${g.items.length}`, {
            x: M.left + nameW + 6,
            y: d.y - 14,
            font: d.f.sans,
            size: 9.5,
            color: C.faint,
        });
        d.y -= 30;
        for (const bm of g.items) {
            if (d.y - 19 < M.bottom) nextPage();
            const entry = entries.get(bm);
            const num = entry ? String(entry.pageNumber) : '';
            const nw = d.width(d.f.sans, 10, num);
            let title = String(bm.title || 'Без названия').trim();
            const maxW = CONTENT_W - 18 - nw - 26;
            while (title.length > 3 && d.width(d.f.serif, 10.5, title) > maxW)
                title = title.slice(0, -2);
            if (title !== String(bm.title || 'Без названия').trim()) title = title.trimEnd() + '…';
            const y = d.y - 12;
            d.text(title, { x: M.left + 12, y, font: d.f.serif, size: 10.5, color: C.body });
            const tw = d.width(d.f.serif, 10.5, title);
            // Точечная направляющая до номера страницы.
            for (let x = M.left + 12 + tw + 8; x < M.left + CONTENT_W - nw - 8; x += 4.5)
                d.rect(x, y + 1.5, 0.9, 0.9, C.faint);
            d.text(num, {
                x: M.left + CONTENT_W - nw,
                y,
                font: d.f.sans,
                size: 10,
                color: C.muted,
            });
            if (entry)
                d.goTo(d.page, [M.left, y - 4, M.left + CONTENT_W, y + 12], entry.page, entry.y);
            d.y -= 19;
        }
        d.y -= 6;
    }
}

// ------------------------------------------------------------------ публичный API

async function createDoc(PDFLib, fontkit, fontBytes, meta) {
    const pdf = await PDFLib.PDFDocument.create();
    pdf.registerFontkit(fontkit);
    const fonts = {};
    for (const [key, bytes] of Object.entries(fontBytes)) {
        fonts[key] = await pdf.embedFont(bytes, { subset: true });
    }
    // Без отдельных начертаний используем обычное (документ всё равно соберётся).
    fonts.serifBold ||= fonts.serif;
    fonts.serifItalic ||= fonts.serif;
    fonts.sans ||= fonts.serif;
    fonts.sansBold ||= fonts.serifBold;
    pdf.setTitle(meta.title || 'Закладки');
    pdf.setAuthor('Copilot 1CO');
    pdf.setCreator('Copilot 1CO');
    pdf.setProducer('Copilot 1CO');
    pdf.setLanguage?.('ru-RU');
    pdf.setCreationDate(new Date());
    if (meta.keywords?.length) pdf.setKeywords(meta.keywords);
    return new Doc(PDFLib, pdf, fonts, { runningTitle: meta.runningTitle });
}

/**
 * PDF одной закладки.
 * @returns {Promise<Uint8Array>}
 */
export async function renderBookmarkPdf({
    PDFLib,
    fontkit,
    fontBytes,
    bookmark,
    folderName,
    screenshots,
    pdfFiles,
}) {
    const title = String(bookmark?.title || 'Закладка').trim();
    const d = await createDoc(PDFLib, fontkit, fontBytes, {
        title,
        runningTitle: title,
        keywords: Array.isArray(bookmark?.tags) ? bookmark.tags.map(String) : [],
    });
    d.newPage();
    drawBookmarkHeader(d, bookmark, { variant: 'single', folderName });
    await drawBookmarkBody(d, bookmark, { screenshots, pdfFiles });
    drawFooters(d);
    return d.pdf.save();
}

/**
 * PDF всех закладок: обложка, оглавление по папкам со ссылками, закладки по папкам.
 * @param {{ bookmarks: object[], folderName: (id) => string, assetsFor: (bm) => Promise<{screenshots, pdfFiles}>, onProgress?: (done, total) => void }} p
 */
export async function renderAllBookmarksPdf({
    PDFLib,
    fontkit,
    fontBytes,
    bookmarks,
    folderName,
    assetsFor,
    onProgress,
}) {
    const list = (bookmarks || []).filter(Boolean);
    const groupsMap = new Map();
    for (const bm of list) {
        const name =
            bm.folder != null && bm.folder !== ''
                ? folderName(bm.folder) || 'Без папки'
                : 'Без папки';
        if (!groupsMap.has(name)) groupsMap.set(name, []);
        groupsMap.get(name).push(bm);
    }
    const groups = [...groupsMap.entries()]
        .sort(([a], [b]) => (a === 'Без папки') - (b === 'Без папки') || a.localeCompare(b, 'ru'))
        .map(([name, items]) => ({
            name,
            items: items.sort((a, b) =>
                String(a.title || '').localeCompare(String(b.title || ''), 'ru'),
            ),
        }));
    const d = await createDoc(PDFLib, fontkit, fontBytes, {
        title: 'Закладки',
        runningTitle: 'Закладки',
    });
    const date = formatDateLong(new Date());
    drawCover(d, {
        count: list.length,
        folders: groups.filter((g) => g.name !== 'Без папки').length,
        date,
    });
    if (!list.length) {
        d.newPage();
        flowText(d, [{ text: 'Нет закладок для экспорта.', italic: true }], { color: C.muted });
        drawFooters(d, { skipFirst: true });
        return d.pdf.save();
    }
    const tocCount = tocPageCount(groups);
    const tocPages = [];
    for (let i = 0; i < tocCount; i++) tocPages.push(d.newPage());
    const entries = new Map();
    let done = 0;
    for (const g of groups) {
        // Каждая папка — с новой страницы, с заголовком раздела.
        d.currentTitle = g.name;
        d.newPage();
        drawEyebrow(d, 'Папка', M.left, d.y - 8, C.muted, 7.5);
        d.y -= 18;
        flowText(d, [{ text: g.name, bold: true }], {
            family: 'sans',
            size: 22,
            leading: 28,
            color: C.ink,
        });
        d.y -= 2;
        d.line(M.left, d.y, M.left + 36, d.y, 1.8, C.accent);
        d.y -= 26;
        for (const bm of g.items) {
            // Новая закладка — с новой страницы, если места меньше трети.
            if (d.room() < (PAGE.h - M.top - M.bottom) * 0.33) d.newPage();
            const anchorPage = d.page;
            const anchorY = d.y + 10;
            drawBookmarkHeader(d, bm, { variant: 'entry', folderName: '' });
            const pageIndex = d.pdf.getPages().indexOf(anchorPage);
            entries.set(bm, { page: anchorPage, y: anchorY, pageNumber: pageIndex + 1 });
            const assets = (await assetsFor?.(bm)) || {};
            await drawBookmarkBody(d, bm, assets);
            d.y -= 14;
            done += 1;
            onProgress?.(done, list.length);
        }
    }
    drawToc(d, tocPages, groups, entries);
    drawFooters(d, { skipFirst: true });
    return d.pdf.save();
}

export const __bookmarkPdfTestables = {
    breakLines,
    tokenize,
    tocPageCount,
    prepareImage,
    PAGE,
    M,
    CONTENT_W,
};
