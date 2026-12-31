'use strict';

/**
 * Движок вёрстки PDF (pdf-lib): страница, текст с оформлением, блоки, изображения, оглавление
 * просмотрщика. На нём собраны все выгрузки приложения — одна запись, раздел и книга целиком.
 *
 * Оформление редактора переносится как есть: кегль в пунктах, начертания, цвет и выделение,
 * межстрочный интервал, выравнивание (и по ширине), отступы, списки, таблицы. Шрифты — семейства
 * PT (их можно встраивать в файл): антиква вместо Times/Georgia/Cambria, гротеск вместо
 * Arial/Calibri/Segoe, моноширинный вместо Courier/Consolas.
 */

import { splitGlued } from './pdf-typography.js';

// ------------------------------------------------------------------ макет страницы
export const PAGE = Object.freeze({ w: 595.28, h: 841.89 });
export const M = Object.freeze({ left: 64, right: 64, top: 74, bottom: 72 });
export const CONTENT_W = PAGE.w - M.left - M.right;

// Палитра для печати: глубокие нейтральные тона и один фирменный акцент.
export const C = Object.freeze({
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
    warn: [0.79, 0.4, 0.03],
    ok: [0.06, 0.5, 0.36],
    white: [1, 1, 1],
});

/** Кегли при основном тексте 11 пт; при другом основном кегле заголовки меняются вместе с ним. */
export const T = Object.freeze({
    body: { size: 11, leading: 17 },
    small: { size: 9.5, leading: 14 },
    h1: { size: 17, leading: 22, before: 18, after: 8 },
    h2: { size: 14, leading: 19, before: 14, after: 6 },
    h3: { size: 12, leading: 17, before: 12, after: 4 },
    paraGap: 8,
});
const RATIO = T.body.leading / T.body.size;

export const PDF_FONTS = Object.freeze({
    serif: 'PT_Serif-Web-Regular.ttf',
    serifBold: 'PT_Serif-Web-Bold.ttf',
    serifItalic: 'PT_Serif-Web-Italic.ttf',
    serifBoldItalic: 'PT_Serif-Web-BoldItalic.ttf',
    sans: 'PT_Sans-Web-Regular.ttf',
    sansBold: 'PT_Sans-Web-Bold.ttf',
    sansItalic: 'PT_Sans-Web-Italic.ttf',
    sansBoldItalic: 'PT_Sans-Web-BoldItalic.ttf',
    mono: 'PT_Mono.ttf',
});

const DEFAULT_BASE = Object.freeze({ size: T.body.size, family: 'serif', k: 1 });

// ------------------------------------------------------------------ документ и курсор

export class Doc {
    constructor(PDFLib, pdf, fonts, opts = {}) {
        this.L = PDFLib;
        this.pdf = pdf;
        this.f = fonts;
        this.page = null;
        this.y = 0;
        /** Полоса набора: сдвигается для вложенных блоков (inset). */
        this.x0 = M.left;
        this.w = CONTENT_W;
        this.base = DEFAULT_BASE;
        this.pageMeta = new Map(); // page → { title, part, plain } для колонтитулов
        this.currentTitle = opts.runningTitle || '';
        this.currentPart = '';
        /** Ссылки приложения: целью может быть ещё не свёрстанная страница. */
        this.appLinks = [];
        this.charsets = new Map();
        this.widths = new Map();
    }
    rgb(c) {
        return this.L.rgb(c[0], c[1], c[2]);
    }
    newPage(plain = false) {
        this.page = this.pdf.addPage([PAGE.w, PAGE.h]);
        this.pageMeta.set(this.page, {
            title: this.currentTitle,
            part: this.currentPart,
            plain,
        });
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
    get atTop() {
        return !this.page || this.y > PAGE.h - M.top - 1;
    }
    /** Верстать fn в полосе, суженной слева и справа. */
    async inset(left, right, fn) {
        const { x0, w } = this;
        this.x0 = x0 + left;
        this.w = w - left - right;
        try {
            return await fn();
        } finally {
            this.x0 = x0;
            this.w = w;
        }
    }
    mark() {
        return { page: this.page, y: this.y };
    }
    /** Вертикальная черта от отметки до текущего места, в том числе через несколько страниц. */
    bar(from, x, width, color) {
        const pages = this.pdf.getPages();
        const last = this.page;
        const lastY = this.y;
        for (let i = pages.indexOf(from.page); i >= 0 && i < pages.length; i++) {
            const top = pages[i] === from.page ? from.y : PAGE.h - M.top;
            const bottom = pages[i] === last ? lastY : M.bottom;
            this.page = pages[i];
            if (top - bottom > 1) this.rect(x, bottom, width, top - bottom, color);
            if (pages[i] === last) break;
        }
        this.page = last;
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
            else if (cp === 0x2011 || cp === 0x2010 || cp === 0x2212) out += '-';
            else if (cp === 0x2192) out += '>';
            else if (cp === 0x00a0 || cp === 0x202f || cp === 0x2009) out += ' ';
        }
        return out;
    }
    width(font, size, text) {
        // Слова повторяются тысячами: ширина считается один раз на слово и шрифт.
        let known = this.widths.get(font);
        if (!known) this.widths.set(font, (known = new Map()));
        let unit = known.get(text);
        if (unit === undefined) {
            unit = font.widthOfTextAtSize(this.clean(font, text), 100) / 100;
            if (known.size > 60000) known.clear();
            known.set(text, unit);
        }
        return unit * size;
    }
    text(str, { x, y, font, size, color, slant = false, heavy = false }) {
        const s = this.clean(font, str);
        if (!s) return;
        const opts = { x, y, size, font, color: this.rgb(color || C.body) };
        // Своего начертания у шрифта нет — наклон и утолщение делаются сами.
        if (slant && this.L.degrees) opts.ySkew = this.L.degrees(12);
        this.page.drawText(s, opts);
        if (heavy) this.page.drawText(s, { ...opts, x: x + size * 0.03 });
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

/** Гарнитура и начертание прогона; чего в шрифте нет — рисуется наклоном или утолщением. */
function faceFor(d, run, family) {
    const f = d.f;
    const kind = run.code ? 'mono' : run.font || family || d.base.family;
    if (kind === 'mono' && f.mono) return { font: f.mono, slant: run.italic, heavy: run.bold };
    const k = kind === 'serif' ? 'serif' : 'sans';
    const want = `${k}${run.bold ? 'Bold' : ''}${run.italic ? 'Italic' : ''}`;
    if (f[want]) return { font: f[want], slant: false };
    return { font: f[run.bold ? `${k}Bold` : k], slant: !!run.italic };
}

/** Делит runs на слова и пробелы с размерами. */
export function tokenize(d, runs, family, size) {
    const tokens = [];
    for (const run of runs) {
        if (run.br) {
            tokens.push({ br: true });
            continue;
        }
        const face = faceFor(d, run, family);
        let sz = run.pt || size;
        if (run.code) sz *= 0.92;
        const rise = run.script === 'sup' ? sz * 0.36 : run.script === 'sub' ? -sz * 0.14 : 0;
        if (run.script) sz *= 0.68;
        if (run.pad)
            tokens.push({
                text: '',
                run: {},
                ...face,
                size: sz,
                w: run.pad * d.width(face.font, sz, ' '),
            });
        for (const part of run.text.split(/( +)/)) {
            if (!part) continue;
            const space = /^ +$/.test(part);
            tokens.push({
                text: space ? ' ' : part,
                space,
                run,
                ...face,
                size: sz,
                rise,
                w: d.width(face.font, sz, space ? ' ' : part),
            });
        }
    }
    return tokens;
}

/** Разбивка на строки по ширине; длинные слова (URL) режутся по знакам адреса или по символам. */
export function breakLines(d, tokens, maxW) {
    const lines = [];
    let cur = [];
    let w = 0;
    const push = (hard = false) => {
        while (cur.length && cur[cur.length - 1].space) w -= cur.pop().w;
        lines.push({ tokens: cur, w, hard });
        cur = [];
        w = 0;
    };
    for (const t of tokens) {
        if (t.br) {
            push(true);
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
        // Предлог не остаётся в конце строки, тире — не начинает новую.
        const carried = t.w <= maxW * 0.6 ? splitGlued(cur, t) : [];
        for (const c of carried) w -= c.w;
        if (cur.length) push();
        for (const c of carried) {
            cur.push(c);
            w += c.w;
        }
        if (w + t.w <= maxW) {
            cur.push(t);
            w += t.w;
            continue;
        }
        let rest = t.text;
        while (rest) {
            let n = 1;
            while (n < rest.length && d.width(t.font, t.size, rest.slice(0, n + 1)) <= maxW - w)
                n++;
            if (n < rest.length) {
                const at = rest.slice(0, n).search(/[/&?=._-][^/&?=._-]*$/);
                if (at > n * 0.6) n = at + 1;
            }
            const piece = rest.slice(0, n);
            rest = rest.slice(n);
            const pw = d.width(t.font, t.size, piece);
            cur.push({ ...t, text: piece, w: pw });
            w += pw;
            if (rest) push();
        }
    }
    if (cur.length) push(true);
    return lines;
}

/** Рисует одну строку. y — базовая линия, stretch — добавка к каждому пробелу (по ширине). */
export function drawLine(d, line, x, y, { color, size, stretch = 0 }) {
    let cx = x;
    // Подложки выделения — до текста.
    for (const t of line.tokens) {
        const w = t.w + (t.space ? stretch : 0);
        if (t.run.highlight || t.run.code)
            d.rect(cx - 0.5, y - t.size * 0.28, w + 1, t.size * 1.22, t.run.highlight || C.tint);
        cx += w;
    }
    cx = x;
    for (const t of line.tokens) {
        const w = t.w + (t.space ? stretch : 0);
        const c = t.run.href || t.run.app ? C.link : t.run.color || color;
        const base = y + (t.rise || 0);
        if (!t.space)
            d.text(t.text, {
                x: cx,
                y: base,
                font: t.font,
                size: t.size,
                color: c,
                slant: t.slant,
                heavy: t.heavy,
            });
        if (t.run.underline || t.run.href)
            d.line(cx, base - 1.6, cx + w, base - 1.6, 0.6, t.run.href ? C.accentLine : c);
        if (t.run.strike) d.line(cx, base + t.size * 0.3, cx + w, base + t.size * 0.3, 0.7, c);
        if (!t.space && (t.run.href || t.run.app)) {
            const rect = [cx, y - 3, cx + w, y + Math.max(size, t.size) * 0.9];
            if (t.run.href) d.link(d.page, rect, t.run.href);
            else d.appLinks.push({ page: d.page, rect, href: t.run.app });
        }
        cx += w;
    }
}

const lineHeight = (line, size, leading) =>
    leading * Math.max(1, ...line.tokens.map((t) => t.size / size));

/** Добавка к пробелам строки при выключке по ширине; рыхлые и последние строки не тянутся. */
function stretchOf(line, width) {
    if (line.hard) return 0;
    const spaces = line.tokens.filter((t) => t.space).length;
    const free = width - line.w;
    return spaces && free / spaces < line.tokens[0].size * 0.55 ? free / spaces : 0;
}

/**
 * Абзац текста с переносом между страницами (не оставляет одну строку внизу страницы).
 * @param {{family?: string, size?: number, leading?: number, lh?: number, color?: number[],
 *   indent?: number, width?: number, align?: string,
 *   before?: (at: {base: number, size: number}) => void}} [opts] lh — множитель из CSS line-height
 */
export function flowText(d, runs, opts = {}) {
    const {
        family = d.base.family,
        size = d.base.size,
        lh,
        leading = size * (lh || RATIO),
        color = C.body,
        indent = 0,
        width = d.w - indent,
        align = 'left',
        before,
    } = opts;
    const lines = breakLines(d, tokenize(d, runs, family, size), width);
    if (!lines.length) return 0;
    const heights = lines.map((l) => lineHeight(l, size, leading));
    d.ensure(heights[0] + (heights[1] || 0));
    lines.forEach((line, i) => {
        const keepLastTwo = lines.length - i === 2 && lines.length > 3;
        d.ensure(keepLastTwo ? heights[i] + heights[i + 1] : heights[i]);
        const top = Math.max(size, ...line.tokens.map((t) => t.size));
        const base = d.y - top - Math.max(0, heights[i] - top * RATIO) * 0.5;
        let x = d.x0 + indent;
        let stretch = 0;
        if (align === 'center') x += (width - line.w) / 2;
        else if (align === 'right') x += width - line.w;
        else if (align === 'justify') stretch = stretchOf(line, width);
        if (!i) before?.({ base, size: line.tokens[0]?.size || size });
        drawLine(d, line, x, base, { color, size, stretch });
        d.y -= heights[i];
    });
    return lines.length;
}

// ------------------------------------------------------------------ блоки

function drawHeading(d, block) {
    const t = block.level === 1 ? T.h1 : block.level === 2 ? T.h2 : T.h3;
    const { k } = d.base;
    d.ensure((t.before + t.leading * 2 + T.body.leading * 2) * k);
    if (!d.atTop) d.y -= t.before * k;
    flowText(
        d,
        block.runs.map((r) => (r.br ? r : { ...r, bold: true })),
        {
            family: 'sans',
            size: t.size * k,
            leading: t.leading * k,
            color: C.ink,
            align: block.align,
            indent: block.indent || 0,
        },
    );
    if (block.level === 1 && (block.align || 'left') === 'left') {
        d.y -= 3;
        d.line(d.x0, d.y, d.x0 + 24, d.y, 1.6, C.accent);
        d.y -= 7;
    }
    d.y -= t.after * k;
}

function drawParagraph(d, block) {
    flowText(d, block.runs, {
        indent: block.indent || 0,
        align: block.align,
        lh: block.lh,
        color: block.tone === 'muted' ? C.muted : undefined,
    });
    d.y -= T.paraGap;
}

/** Маркер пункта — фигура, а не знак: в шрифте нужного кружка может не быть. */
function drawBullet(d, kind, x, y, size) {
    const r = size * 0.16;
    if (kind === 'square') d.rect(x - r, y - r, r * 2, r * 2, C.accent);
    else if (kind === 'circle')
        d.roundRect(x - r, y - r, r * 2, r * 2, r, null, { color: C.accent, width: 0.9 });
    else d.roundRect(x - r, y - r, r * 2, r * 2, r, C.accent);
}

function drawList(d, block) {
    for (const item of block.items) {
        const indent = 18 + item.depth * 16;
        flowText(d, item.runs, {
            indent,
            align: item.align,
            lh: item.lh,
            before: ({ base, size }) => {
                const x = d.x0 + indent;
                if (!item.marker) {
                    drawBullet(d, item.bullet, x - 10, base + size * 0.3, size);
                    return;
                }
                const w = d.width(d.f.sans, size, item.marker);
                d.text(item.marker, {
                    x: x - 6 - w,
                    y: base,
                    font: d.f.sans,
                    size,
                    color: C.muted,
                });
            },
        });
        d.y -= 3;
    }
    d.y -= T.paraGap - 3;
}

async function drawBarred(d, blocks, { color, label = '', loadBlob }) {
    d.ensure(44);
    const from = d.mark();
    if (label) {
        drawEyebrow(d, label, d.x0 + 14, d.y - 8, color, 7.5);
        d.y -= 15;
    }
    await d.inset(14, 0, () => drawBlocks(d, blocks, loadBlob));
    d.y += T.paraGap - 2;
    d.bar(from.page === d.page || from.y - M.bottom > 40 ? from : d.mark(), d.x0, 2.4, color);
    d.y -= T.paraGap + 4;
}

function drawCode(d, block) {
    const size = 9 * d.base.k;
    const leading = size * 1.45;
    const pad = 10;
    const font = d.f.mono || d.f.sans;
    d.ensure(leading * 2 + pad);
    // Поля сверху и снизу — той же заливкой.
    const edge = () => {
        d.rect(d.x0, d.y - 5, d.w, 5.3, C.tint);
        d.rect(d.x0, d.y - 5, 2, 5.3, C.hairline);
        d.y -= 5;
    };
    edge();
    const spaceW = d.width(font, size, ' ');
    for (const raw of block.text.split('\n')) {
        // Отступы строк кода сохраняются (табуляция = 4 пробела).
        const expanded = raw.replace(/\t/g, '    ');
        const lead = Math.min(expanded.length - expanded.trimStart().length, 40);
        const indentW = lead * spaceW;
        const lines = breakLines(
            d,
            tokenize(d, [{ text: expanded.trimStart() || ' ', font: 'mono' }], 'mono', size),
            d.w - pad * 2 - indentW,
        );
        for (const line of lines.length ? lines : [{ tokens: [], w: 0 }]) {
            d.ensure(leading);
            d.rect(d.x0, d.y - leading, d.w, leading + 0.3, C.tint);
            d.rect(d.x0, d.y - leading, 2, leading + 0.3, C.hairline);
            drawLine(d, line, d.x0 + pad + indentW, d.y - size - 1.5, { color: C.body, size });
            d.y -= leading;
        }
    }
    edge();
    d.y -= T.paraGap + 2;
}

/** Ширины столбцов по содержимому: короткие не занимают место длинных. */
export function columnWidths(rows, cols, total) {
    const min = new Array(cols).fill(18);
    const max = new Array(cols).fill(18);
    for (const row of rows) {
        let ci = 0;
        for (const cell of row) {
            if (cell.span === 1) {
                min[ci] = Math.max(min[ci], Math.min(cell.word, total * 0.5));
                max[ci] = Math.max(max[ci], cell.natural);
            }
            ci += cell.span;
        }
    }
    const sum = (a) => a.reduce((x, y) => x + y, 0);
    const sumMax = sum(max);
    if (sumMax <= total) return max.map((v) => v + ((total - sumMax) * v) / sumMax);
    const sumMin = sum(min);
    if (sumMin >= total) return min.map((v) => (v * total) / sumMin);
    const flex = sum(max.map((v, i) => v - min[i])) || 1;
    return min.map((v, i) => v + ((total - sumMin) * (max[i] - v)) / flex);
}

function drawTable(d, block) {
    const pad = 6;
    const size = (block.size || T.small.size) * d.base.k;
    const leading = size * 1.45;
    const cols = Math.max(...block.rows.map((r) => r.cells.reduce((n, c) => n + (c.span || 1), 0)));
    const rows = block.rows.map((row) =>
        row.cells.map((cell) => {
            const runs = row.header
                ? cell.runs.map((r) => (r.br ? r : { ...r, bold: true }))
                : cell.runs;
            const tokens = tokenize(d, runs, 'sans', size);
            let line = 0;
            let natural = 0;
            for (const t of tokens) {
                line = t.br ? 0 : line + t.w;
                natural = Math.max(natural, line);
            }
            return {
                tokens,
                align: cell.align,
                span: cell.span || 1,
                word: Math.max(0, ...tokens.map((t) => (t.br ? 0 : t.w))) + pad * 2 + 1,
                natural: natural + pad * 2 + 1,
            };
        }),
    );
    const widths = block.widths ? block.widths.map((w) => w * d.w) : columnWidths(rows, cols, d.w);
    const layRow = (cells) => {
        let ci = 0;
        let x = d.x0;
        return cells.map((cell) => {
            const w = widths.slice(ci, ci + cell.span).reduce((a, b) => a + b, 0);
            const box = { x, w, align: cell.align, lines: breakLines(d, cell.tokens, w - pad * 2) };
            box.heights = box.lines.map((l) => lineHeight(l, size, leading));
            ci += cell.span;
            x += w;
            return box;
        });
    };
    const heightOf = (boxes) =>
        Math.max(leading, ...boxes.map((b) => b.heights.reduce((a, h) => a + h, 0))) + pad * 2 - 3;
    const paint = (boxes, header, first) => {
        const h = heightOf(boxes);
        const top = d.y;
        if (header) d.rect(d.x0, top - h, d.w, h, C.tint);
        for (const b of boxes) {
            let y = top - pad + 1;
            b.lines.forEach((line, i) => {
                const free = b.w - pad * 2 - line.w;
                const dx = b.align === 'center' ? free / 2 : b.align === 'right' ? free : 0;
                const base = y - Math.max(size, ...line.tokens.map((t) => t.size));
                drawLine(d, line, b.x + pad + dx, base, { color: C.body, size });
                y -= b.heights[i];
            });
            if (!block.plain && b.x > d.x0 + 1) d.line(b.x, top, b.x, top - h, 0.5, C.hairline);
        }
        d.line(d.x0, top - h, d.x0 + d.w, top - h, 0.5, C.hairline);
        if (first) d.line(d.x0, top, d.x0 + d.w, top, 0.5, C.hairline);
        d.y = top - h;
    };
    const head = block.rows[0]?.header && block.rows.length > 1 ? layRow(rows[0]) : null;
    const turn = () => {
        d.newPage();
        if (head) paint(head, true, true);
    };
    d.y -= 2;
    if (!d.page || d.room() < (head ? heightOf(head) : 0) + leading * 2 + pad * 2) d.newPage();
    rows.forEach((cells, ri) => {
        let boxes = layRow(cells);
        const header = block.rows[ri].header;
        const h = heightOf(boxes);
        if (h <= d.room()) return paint(boxes, header, ri === 0 || d.atTop);
        // Строка не помещается: короткая уходит целиком, длинная делится между страницами.
        if (h < (PAGE.h - M.top - M.bottom) * 0.4) {
            turn();
            return paint(boxes, header, !head);
        }
        while (boxes.some((b) => b.lines.length)) {
            const room = d.room() - pad * 2;
            const part = boxes.map((b) => {
                let used = 0;
                let n = 0;
                while (n < b.lines.length && used + b.heights[n] <= room) used += b.heights[n++];
                return { ...b, lines: b.lines.slice(0, n), heights: b.heights.slice(0, n) };
            });
            if (part.some((b) => b.lines.length)) paint(part, header, ri === 0 || d.atTop);
            else if (d.atTop) break;
            boxes = boxes.map((b, i) => ({
                ...b,
                lines: b.lines.slice(part[i].lines.length),
                heights: b.heights.slice(part[i].lines.length),
            }));
            if (boxes.some((b) => b.lines.length)) turn();
        }
        return undefined;
    });
    d.y -= T.paraGap + 4;
}

function drawRule(d) {
    d.ensure(20);
    d.y -= 8;
    const cx = d.x0 + d.w / 2;
    for (const dx of [-14, 0, 14]) d.roundRect(cx + dx - 1.4, d.y - 1.4, 2.8, 2.8, 1.4, C.faint);
    d.y -= 14;
}

const STEP_INDENT = 34;

/** Шаг алгоритма: номер в кружке, заголовок, содержание; шаги соединены тонкой линией. */
async function drawStep(d, block, loadBlob) {
    d.ensure(64);
    const r = 11;
    const top = d.y;
    d.roundRect(d.x0, top - r * 2, r * 2, r * 2, r, C.accent);
    const num = String(block.number);
    const w = d.width(d.f.sansBold, 11, num);
    d.text(num, {
        x: d.x0 + r - w / 2,
        y: top - r - 3.9,
        font: d.f.sansBold,
        size: 11,
        color: C.white,
    });
    const line = { page: d.page, y: top - r * 2 - 5 };
    await d.inset(STEP_INDENT, 0, async () => {
        d.y -= 2;
        flowText(d, [{ text: block.title, bold: true }], {
            family: 'sans',
            size: 13,
            leading: 17,
            color: C.ink,
        });
        d.y -= 6;
        await drawBlocks(d, block.blocks, loadBlob);
    });
    if (!block.last) d.bar(line, d.x0 + r - 0.4, 0.8, C.accentLine);
    d.y -= 8;
}

const TONES = { info: C.accent, warn: C.warn, example: C.ok, quote: C.accent };

/** Последовательность блоков в текущей полосе набора. */
export async function drawBlocks(d, blocks, loadBlob = async () => null) {
    for (const block of blocks) {
        if (block.type === 'heading') drawHeading(d, block);
        else if (block.type === 'paragraph') drawParagraph(d, block);
        else if (block.type === 'list') drawList(d, block);
        else if (block.type === 'quote')
            await drawBarred(d, block.blocks, { color: C.accentLine, loadBlob });
        else if (block.type === 'callout')
            await drawBarred(d, block.blocks, {
                color: TONES[block.tone] || C.accent,
                label: block.label,
                loadBlob,
            });
        else if (block.type === 'code') drawCode(d, block);
        else if (block.type === 'table') drawTable(d, block);
        else if (block.type === 'hr') drawRule(d);
        else if (block.type === 'step') await drawStep(d, block, loadBlob);
        else if (block.type === 'figures') await drawFigures(d, block, loadBlob);
    }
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
        const free = d.w - gap * (items.length - 1);
        slots = items.map((it) => free * ((it.fig.width || 50) / total));
    } else {
        const f = items[0].fig;
        const pct = f.align === 'wide' ? 100 : f.width || 100;
        slots = [d.w * (pct / 100)];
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
    if (boxes.length > 1) x = d.x0;
    else {
        const b = boxes[0];
        const align = b.fig.align;
        x = align === 'left' ? d.x0 : align === 'right' ? d.x0 + d.w - b.w : d.x0 + (d.w - b.w) / 2;
    }
    boxes.forEach((b, i) => {
        const slotX = boxes.length > 1 ? x + (slots[i] - b.w) / 2 : x;
        const y = top - b.h;
        drawFrame(d, slotX, y, b.w, b.h, b.fig.frame);
        d.page.drawImage(b.img, { x: slotX, y, width: b.w, height: b.h });
        let cy = y - 6;
        for (const line of b.cap) {
            const lx = slotX + (b.w - line.w) / 2;
            drawLine(d, line, Math.max(d.x0, lx), cy - 9, { color: C.muted, size: 9 });
            cy -= 12.5;
        }
        if (boxes.length > 1) x += slots[i] + gap;
    });
    d.y = top - rowH - T.paraGap - 6;
}

// ------------------------------------------------------------------ мелкие детали

export function drawEyebrow(d, text, x, y, color = C.accent, size = 8) {
    let cx = x;
    for (const ch of text.toUpperCase()) {
        d.text(ch, { x: cx, y, font: d.f.sansBold, size, color });
        cx += d.width(d.f.sansBold, size, ch) + size * 0.14;
    }
    return cx - x;
}

export function pill(d, text, x, y, { bg = C.accentSoft, fg = C.accent, size = 8.5 } = {}) {
    const w = d.width(d.f.sans, size, text) + 14;
    const h = size + 8;
    d.roundRect(x, y, w, h, h / 2, bg);
    d.text(text, { x: x + 7, y: y + 4.6, font: d.f.sans, size, color: fg });
    return w;
}

/** Строка, обрезанная до ширины с многоточием. */
export function fitText(d, text, font, size, maxW) {
    const full = String(text || '').trim();
    if (d.width(font, size, full) <= maxW) return full;
    let lo = 0;
    let hi = full.length;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (d.width(font, size, `${full.slice(0, mid)}…`) <= maxW) lo = mid;
        else hi = mid - 1;
    }
    return `${full.slice(0, lo).trimEnd()}…`;
}

/** Колонтитулы: наверху — где находится читатель, внизу — документ и номер страницы. */
export function drawRunningHeads(d, { brand = 'Copilot 1CO', skip = 0 } = {}) {
    const pages = d.pdf.getPages();
    const keep = d.page;
    pages.forEach((page, i) => {
        const meta = d.pageMeta.get(page) || {};
        // Страницы чужих документов остаются как были.
        if (i < skip || meta.foreign) return;
        d.page = page;
        const right = M.left + CONTENT_W;
        const num = String(i + 1);
        const total = meta.plain ? '' : ` из ${pages.length}`;
        const tw = total ? d.width(d.f.sans, 8, total) : 0;
        const nw = d.width(d.f.sansBold, 8.5, num);
        d.text(num, { x: right - tw - nw, y: 38, font: d.f.sansBold, size: 8.5, color: C.muted });
        if (meta.plain) return;
        d.text(brand, { x: M.left, y: 38, font: d.f.sans, size: 8, color: C.faint });
        d.line(M.left, 52, right, 52, 0.4, C.hairline);
        d.text(total, { x: right - tw, y: 38, font: d.f.sans, size: 8, color: C.faint });
        if (!meta.part && !meta.title) return;
        const y = PAGE.h - 44;
        const title = fitText(d, meta.title, d.f.sans, 8, CONTENT_W * (meta.part ? 0.62 : 1));
        const w = d.width(d.f.sans, 8, title);
        if (meta.part) {
            const part = fitText(d, meta.part, d.f.sansBold, 8, CONTENT_W - w - 16);
            d.text(part, { x: M.left, y, font: d.f.sansBold, size: 8, color: C.muted });
        }
        d.text(title, { x: right - w, y, font: d.f.sans, size: 8, color: C.faint });
        d.line(M.left, y - 9, right, y - 9, 0.4, C.hairline);
    });
    d.page = keep;
}

/**
 * Закладки PDF — дерево разделов в боковой панели просмотрщика.
 * @param {{title: string, page: object, y?: number, items?: object[]}[]} items
 */
export function writeOutline(d, items) {
    if (!items.length) return;
    const { PDFHexString, PDFName, PDFNumber } = d.L;
    const ctx = d.pdf.context;
    const root = ctx.nextRef();
    const place = (list, parent) => {
        const refs = list.map(() => ctx.nextRef());
        list.forEach((it, i) => {
            const dict = {
                Title: PDFHexString.fromText(it.title),
                Parent: parent,
                Dest: [it.page.ref, 'XYZ', null, it.y ?? PAGE.h, null],
            };
            if (i) dict.Prev = refs[i - 1];
            if (i < refs.length - 1) dict.Next = refs[i + 1];
            if (it.items?.length) {
                const kids = place(it.items, refs[i]);
                // Отрицательное число — ветка свёрнута.
                Object.assign(dict, {
                    First: kids[0],
                    Last: kids[kids.length - 1],
                    Count: -kids.length,
                });
            }
            ctx.assign(refs[i], ctx.obj(dict));
        });
        return refs;
    };
    const refs = place(items, root);
    ctx.assign(
        root,
        ctx.obj({
            Type: 'Outlines',
            First: refs[0],
            Last: refs[refs.length - 1],
            Count: PDFNumber.of(refs.length),
        }),
    );
    d.pdf.catalog.set(PDFName.of('Outlines'), root);
    d.pdf.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
}

// ------------------------------------------------------------------ документ

export async function createDoc(PDFLib, fontkit, fontBytes, meta) {
    const pdf = await PDFLib.PDFDocument.create();
    pdf.registerFontkit(fontkit);
    const fonts = {};
    for (const [key, bytes] of Object.entries(fontBytes))
        fonts[key] = await pdf.embedFont(bytes, { subset: true });
    // Без отдельных начертаний используем обычное (документ всё равно соберётся).
    fonts.serifBold ||= fonts.serif;
    fonts.sans ||= fonts.serif;
    fonts.sansBold ||= fonts.serifBold;
    pdf.setTitle(meta.title || 'Copilot 1CO', { showInWindowTitleBar: true });
    pdf.setAuthor('Copilot 1CO');
    pdf.setCreator('Copilot 1CO');
    pdf.setProducer('Copilot 1CO');
    pdf.setLanguage?.('ru-RU');
    pdf.setCreationDate(new Date());
    if (meta.keywords?.length) pdf.setKeywords(meta.keywords);
    return new Doc(PDFLib, pdf, fonts, { runningTitle: meta.runningTitle });
}
