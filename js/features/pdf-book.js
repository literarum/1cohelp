'use strict';

/**
 * Книга из базы: обложка, содержание, разделы со своими титулами, главы, записи, алфавитный
 * указатель, приложения. Ссылки между записями ведут на страницы книги, дерево разделов видно
 * в боковой панели просмотрщика.
 *
 * Модель:
 *   { title, subtitle, parts: [{ title, about, compact, chapters: [{ title, entries | table }] }] }
 *   Запись: { key, title, eyebrow, meta: [], tags: [], url, load() → { blocks, loadBlob, rest, pdfFiles, empty } }
 */

import { formatDateLong } from '../utils/datetime.js';
import { formatBytes } from '../utils/format.js';
import { pluralRu } from '../utils/plural.js';
import { yieldToMain } from '../utils/yield.js';
import { parseAppLinkHref } from './app-links.js';
import {
    C,
    CONTENT_W,
    M,
    PAGE,
    T,
    breakLines,
    createDoc,
    drawBlocks,
    drawEyebrow,
    drawLine,
    drawRunningHeads,
    fitText,
    flowText,
    pill,
    tokenize,
    writeOutline,
} from './pdf-layout.js';
import { baseTypography } from './pdf-typography.js';

// ------------------------------------------------------------------ запись

/**
 * Шапка записи: надзаголовок, заголовок, сведения, теги, ссылка.
 * @param {'single'|'entry'} variant отдельный документ или запись внутри книги
 */
export function drawEntryHeader(d, entry, variant = 'single') {
    const single = variant === 'single';
    d.ensure(single ? 120 : 130);
    if (single && entry.eyebrow) {
        drawEyebrow(d, entry.eyebrow, d.x0, d.y - 8);
        d.y -= 22;
    }
    flowText(d, [{ text: String(entry.title || 'Без названия').trim(), bold: true }], {
        family: 'sans',
        size: single ? 25 : 18,
        leading: single ? 31 : 23,
        color: C.ink,
    });
    d.y -= 4;
    if (entry.meta?.length) {
        flowText(d, [{ text: entry.meta.join('  ·  ') }], {
            family: 'sans',
            size: 9,
            leading: 13,
            color: C.muted,
        });
        d.y -= 3;
    }
    const tags = (entry.tags || []).filter(Boolean).slice(0, 12);
    if (tags.length) {
        let x = d.x0;
        d.ensure(22);
        let y = d.y - 16.5;
        for (const tag of tags) {
            const label = `#${String(tag).trim()}`;
            const w = d.width(d.f.sans, 8.5, label) + 14;
            if (x + w > d.x0 + d.w) {
                x = d.x0;
                y -= 21;
                d.y -= 21;
            }
            x += pill(d, label, x, y) + 5;
        }
        d.y -= 23;
    }
    if (entry.url) drawUrl(d, String(entry.url).trim());
    d.ensure(20);
    d.y -= 8;
    d.line(d.x0, d.y, d.x0 + d.w, d.y, 0.5, C.hairline);
    d.line(d.x0, d.y, d.x0 + 36, d.y, 1.8, C.accent);
    d.y -= 18;
}

function drawUrl(d, url) {
    const href = /^(https?:\/\/|mailto:)/i.test(url) ? url : undefined;
    const lines = breakLines(d, tokenize(d, [{ text: url, href }], 'sans', 9.5), d.w - 74);
    const h = lines.length * 13.5 + 14;
    d.ensure(h + 6);
    d.y -= 4;
    d.roundRect(d.x0, d.y - h, d.w, h, 7, C.tint);
    let y = d.y - 16.5;
    d.text('ССЫЛКА', { x: d.x0 + 12, y: y + 1, font: d.f.sansBold, size: 7.5, color: C.muted });
    for (const line of lines) {
        drawLine(d, line, d.x0 + 62, y, { color: C.link, size: 9.5 });
        y -= 13.5;
    }
    d.y -= h + 4;
}

function sectionTitle(d, text) {
    d.ensure(46);
    d.y -= 10;
    drawEyebrow(d, text, d.x0, d.y - 8, C.muted, 7.5);
    d.y -= 14;
    d.line(d.x0, d.y, d.x0 + d.w, d.y, 0.5, C.hairline);
    d.y -= 12;
}

function drawAttachments(d, pdfFiles, note) {
    if (!pdfFiles?.length) return;
    sectionTitle(d, `Вложения · ${pdfFiles.length}`);
    for (const pdf of pdfFiles) {
        const size = formatBytes(pdf?.size || pdf?.blob?.size || 0);
        const sizeW = d.width(d.f.sans, 9, size);
        const h = 30;
        d.ensure(h + 6);
        const y = d.y - h;
        d.roundRect(d.x0, y, d.w, h, 7, null, { color: C.hairline, width: 0.7 });
        d.roundRect(d.x0 + 9, y + 7, 26, 16, 3, [0.86, 0.2, 0.22]);
        d.text('PDF', {
            x: d.x0 + 13.3,
            y: y + 11.6,
            font: d.f.sansBold,
            size: 7.5,
            color: C.white,
        });
        d.text(fitText(d, pdf?.filename || 'file.pdf', d.f.sans, 10, d.w - 70 - sizeW), {
            x: d.x0 + 44,
            y: y + 11,
            font: d.f.sans,
            size: 10,
            color: C.ink,
        });
        d.text(size, {
            x: d.x0 + d.w - 12 - sizeW,
            y: y + 11,
            font: d.f.sans,
            size: 9,
            color: C.muted,
        });
        d.y = y - 6;
    }
    flowText(d, [{ text: note, italic: true }], {
        family: 'serif',
        size: 8.5,
        leading: 12,
        color: C.faint,
    });
    d.y -= 8;
}

/** Содержание записи: текст с изображениями на своих местах, неразмещённые изображения, вложения. */
export async function drawEntryBody(d, content, note) {
    const {
        blocks = [],
        loadBlob,
        rest = [],
        pdfFiles = [],
        empty = 'Текст не заполнен.',
    } = content;
    const before = d.base;
    d.base = baseTypography(blocks);
    if (!blocks.length && !rest.length) {
        flowText(d, [{ text: empty, italic: true }], { color: C.faint });
        d.y -= T.paraGap;
    }
    await drawBlocks(d, blocks, loadBlob);
    d.base = before;
    if (rest.length) {
        sectionTitle(d, `Изображения · ${rest.length}`);
        const figures = rest.map((shot) => ({
            type: 'figures',
            items: [{ shot, align: 'center', width: 100, frame: '', flip: '' }],
        }));
        await drawBlocks(d, figures, loadBlob);
    }
    drawAttachments(
        d,
        pdfFiles,
        note || 'Файлы вложений хранятся в приложении и в этот документ не встраиваются.',
    );
}

/** Документ из одной записи. */
export async function renderEntry({ PDFLib, fontkit, fontBytes, entry }) {
    const title = String(entry.title || 'Документ').trim();
    const d = await createDoc(PDFLib, fontkit, fontBytes, {
        title,
        runningTitle: title,
        keywords: (entry.tags || []).map(String),
    });
    d.newPage(true);
    d.pageMeta.get(d.page).plain = false;
    d.pageMeta.get(d.page).title = '';
    drawEntryHeader(d, entry, 'single');
    await drawEntryBody(d, await entry.load());
    linkInside(d, new Map());
    drawRunningHeads(d);
    return d.pdf.save();
}

// ------------------------------------------------------------------ ссылки между записями

/** Одинаковый ключ для разных видов ссылки на одну запись. */
export function linkKey(href) {
    const ref = parseAppLinkHref(href);
    if (!ref) return '';
    if (ref.type === 'main') return 'main';
    const type = ref.type === 'bookmark_note' ? 'bookmark' : ref.type;
    return ref.id == null ? '' : `${type}:${ref.id}`;
}

function linkInside(d, places) {
    for (const link of d.appLinks) {
        const to = typeof link.href === 'string' && places.get(linkKey(link.href));
        if (to) d.goTo(link.page, link.rect, to.page, to.y);
    }
}

// ------------------------------------------------------------------ обложка

const COVER = Object.freeze({
    bg: [0.13, 0.07, 0.27],
    ring: [0.22, 0.13, 0.42],
    soft: [0.78, 0.72, 0.95],
});

function drawCover(d, book) {
    d.newPage(true);
    const edge = PAGE.h * 0.4;
    d.rect(0, edge, PAGE.w, PAGE.h - edge, COVER.bg);
    // Дуги из правого верхнего угла — спокойный рисунок, который не спорит с названием.
    for (let r = 90; r <= 390; r += 50)
        d.page.drawCircle({
            x: PAGE.w - 30,
            y: PAGE.h - 40,
            size: r,
            borderColor: d.rgb(COVER.ring),
            borderWidth: 1.2,
        });
    d.rect(0, 0, PAGE.w, edge, C.white);
    const x = M.left;
    drawEyebrow(d, book.brand || 'Copilot 1CO', x, PAGE.h - 96, COVER.soft, 9.5);
    const lines = breakLines(
        d,
        tokenize(d, [{ text: book.title, bold: true }], 'sans', 46),
        PAGE.w - x * 2,
    );
    let y = edge + 96 + (lines.length - 1) * 52;
    for (const line of lines) {
        drawLine(d, line, x, y, { color: C.white, size: 46 });
        y -= 52;
    }
    d.rect(x, y + 26, 54, 3, [0.65, 0.45, 1]);
    if (book.subtitle)
        d.text(book.subtitle, {
            x,
            y: y - 2,
            font: d.f.serif,
            size: 14,
            color: COVER.soft,
        });
    y = edge - 46;
    const rows = book.parts.length > 1 ? book.parts : book.parts[0]?.chapters || [];
    for (const row of rows.slice(0, 9)) {
        const count = String(countOf(row));
        const w = d.width(d.f.sans, 11, count);
        d.text(fitText(d, row.title, d.f.sans, 11, CONTENT_W - w - 20), {
            x,
            y,
            font: d.f.sans,
            size: 11,
            color: C.ink,
        });
        d.text(count, { x: x + CONTENT_W - w, y, font: d.f.sans, size: 11, color: C.muted });
        d.line(x, y - 8, x + CONTENT_W, y - 8, 0.4, C.hairline);
        y -= 24;
    }
    d.text(`Собрано ${formatDateLong(new Date())}`, {
        x,
        y: 40,
        font: d.f.sans,
        size: 9,
        color: C.muted,
    });
}

function countOf(node) {
    if (node.chapters) return node.chapters.reduce((n, c) => n + countOf(c), 0);
    return node.entries
        ? node.entries.length
        : node.table?.rows.filter((r) => !r.header).length || 0;
}

// ------------------------------------------------------------------ содержание

const TOC = Object.freeze({
    part: { size: 13, row: 19, before: 16, after: 4, x: 0 },
    chapter: { size: 10.5, row: 16, before: 6, after: 1, x: 0 },
    entry: { size: 10, row: 14.5, before: 0, after: 1.5, x: 14 },
});

/** Строки содержания, разложенные по страницам заранее: номера страниц станут известны позже. */
function planToc(d, book) {
    const rows = [];
    const many = book.parts.length > 1;
    const add = (kind, text, ref) => {
        const t = TOC[kind];
        const run = { text: String(text).trim() || 'Без названия', bold: kind !== 'entry' };
        const family = kind === 'entry' ? 'serif' : 'sans';
        const x = t.x + (many && kind !== 'part' ? 14 : 0);
        const lines = breakLines(d, tokenize(d, [run], family, t.size), CONTENT_W - x - 44);
        rows.push({
            kind,
            t,
            x,
            ref,
            lines: lines.slice(0, 2),
            h: t.before + t.row * Math.min(2, lines.length) + t.after,
        });
    };
    for (const part of book.parts) {
        if (many) add('part', part.title, part);
        for (const ch of part.chapters) {
            if (ch.title) add('chapter', ch.title, ch);
            for (const e of ch.entries || []) add('entry', e.title, e);
        }
    }
    const pages = [[]];
    let room = PAGE.h - M.top - M.bottom - 60;
    rows.forEach((row, i) => {
        // Заголовок не остаётся внизу без первой строки под ним.
        const next = row.kind === 'entry' ? 0 : rows[i + 1]?.h || 0;
        if (row.h + next > room) {
            pages.push([]);
            room = PAGE.h - M.top - M.bottom;
        }
        pages[pages.length - 1].push(row);
        room -= row.h;
    });
    return pages;
}

function drawToc(d, sheets, plan, places) {
    plan.forEach((rows, i) => {
        d.page = sheets[i];
        d.y = PAGE.h - M.top;
        if (!i) {
            d.text('Содержание', {
                x: M.left,
                y: d.y - 22,
                font: d.f.sansBold,
                size: 26,
                color: C.ink,
            });
            d.y -= 60;
        }
        for (const row of rows) {
            const { t } = row;
            d.y -= t.before;
            const to = places.get(row.ref);
            const num = to ? String(d.pdf.getPages().indexOf(to.page) + 1) : '';
            const numFont = row.kind === 'entry' ? d.f.sans : d.f.sansBold;
            const nw = d.width(numFont, t.size, num);
            const right = M.left + CONTENT_W;
            const color = row.kind === 'part' ? C.accent : row.kind === 'chapter' ? C.ink : C.body;
            const top = d.y;
            row.lines.forEach((line, n) => {
                const y = d.y - t.size;
                drawLine(d, line, M.left + row.x, y, { color, size: t.size });
                d.y -= t.row;
                if (n < row.lines.length - 1) return;
                if (row.kind !== 'part')
                    for (let x = right - nw - 8; x > M.left + row.x + line.w + 8; x -= 4.5)
                        d.rect(x, y + 1.5, 0.8, 0.8, C.faint);
                d.text(num, {
                    x: right - nw,
                    y,
                    font: numFont,
                    size: t.size,
                    color: row.kind === 'entry' ? C.muted : color,
                });
            });
            if (row.kind === 'part') d.line(M.left, d.y + 1, right, d.y + 1, 0.6, C.accentLine);
            if (to) d.goTo(d.page, [M.left, d.y, right, top], to.page, to.y);
            d.y -= t.after;
        }
    });
}

// ------------------------------------------------------------------ титулы разделов и глав

const words = (n) => `${n} ${pluralRu(n, 'запись', 'записи', 'записей')}`;

function drawPartOpener(d, part, number) {
    d.newPage(!part.compact);
    const at = { page: d.page, y: PAGE.h };
    if (part.compact) {
        drawEyebrow(d, `Раздел ${number}`, M.left, d.y - 8);
        d.y -= 20;
        flowText(d, [{ text: part.title, bold: true }], {
            family: 'sans',
            size: 26,
            leading: 32,
            color: C.ink,
        });
        if (part.about) {
            d.y -= 4;
            flowText(d, [{ text: part.about }], { color: C.muted });
        }
        d.y -= 8;
        d.line(M.left, d.y, M.left + 54, d.y, 2.2, C.accent);
        d.y -= 22;
        return at;
    }
    d.rect(0, 0, 10, PAGE.h, C.accent);
    d.text(String(number), {
        x: M.left - 6,
        y: PAGE.h - 250,
        font: d.f.sansBold,
        size: 150,
        color: C.accentSoft,
    });
    d.y = PAGE.h - 290;
    flowText(d, [{ text: part.title, bold: true }], {
        family: 'sans',
        size: 36,
        leading: 43,
        color: C.ink,
    });
    d.y -= 6;
    d.rect(M.left, d.y, 54, 2.6, C.accent);
    d.y -= 22;
    if (part.about) {
        flowText(d, [{ text: part.about }], { size: 13, leading: 20, color: C.body });
        d.y -= 14;
    }
    const chapters = part.chapters.filter((c) => c.title);
    for (const ch of chapters) {
        if (d.room() < 24) break;
        const count = words(countOf(ch));
        const w = d.width(d.f.sans, 10, count);
        d.text(fitText(d, ch.title, d.f.sans, 11.5, CONTENT_W - w - 20), {
            x: M.left,
            y: d.y - 12,
            font: d.f.sans,
            size: 11.5,
            color: C.ink,
        });
        d.text(count, {
            x: M.left + CONTENT_W - w,
            y: d.y - 12,
            font: d.f.sans,
            size: 10,
            color: C.muted,
        });
        d.line(M.left, d.y - 20, M.left + CONTENT_W, d.y - 20, 0.4, C.hairline);
        d.y -= 28;
    }
    return at;
}

function drawChapterTitle(d, chapter, fresh) {
    if (!d.page || !fresh || d.room() < 160) d.newPage();
    const at = { page: d.page, y: d.y + 10 };
    if (!chapter.title) return at;
    drawEyebrow(d, chapter.kind || 'Глава', M.left, d.y - 8, C.muted, 7.5);
    d.y -= 18;
    flowText(d, [{ text: chapter.title, bold: true }], {
        family: 'sans',
        size: 22,
        leading: 28,
        color: C.ink,
    });
    d.y -= 2;
    d.line(M.left, d.y, M.left + 36, d.y, 1.8, C.accent);
    d.y -= 24;
    return at;
}

// ------------------------------------------------------------------ алфавитный указатель

/** От скольких записей указатель помогает, а не повторяет содержание. */
const INDEX_FROM = 25;

function drawIndex(d, entries, places) {
    d.currentTitle = 'Алфавитный указатель';
    d.currentPart = '';
    d.newPage();
    const at = { page: d.page, y: PAGE.h };
    d.text('Алфавитный указатель', {
        x: M.left,
        y: d.y - 22,
        font: d.f.sansBold,
        size: 26,
        color: C.ink,
    });
    const pages = d.pdf.getPages();
    const gap = 26;
    const colW = (CONTENT_W - gap) / 2;
    let col = 0;
    let top = d.y - 54;
    let y = top;
    const need = (h) => {
        if (y - h >= M.bottom) return;
        col += 1;
        if (col > 1) {
            col = 0;
            d.newPage();
            top = d.y;
        }
        y = top;
    };
    const letterOf = (t) => {
        const ch = (/[\p{L}\d]/u.exec(t)?.[0] || '#').toUpperCase();
        return /\d/.test(ch) ? '0–9' : ch;
    };
    const sorted = [...entries].sort((a, b) =>
        String(a.title).localeCompare(String(b.title), 'ru', { numeric: true }),
    );
    let letter = '';
    for (const e of sorted) {
        const title = String(e.title || 'Без названия').trim();
        const l = letterOf(title);
        if (l !== letter) {
            letter = l;
            need(42);
            if (y !== top) y -= 8;
            d.text(l, {
                x: M.left + col * (colW + gap),
                y: y - 13,
                font: d.f.sansBold,
                size: 13,
                color: C.accent,
            });
            y -= 20;
        }
        const to = places.get(e);
        const num = String(pages.indexOf(to.page) + 1);
        const nw = d.width(d.f.sans, 9, num);
        const lines = breakLines(d, tokenize(d, [{ text: title }], 'serif', 9.5), colW - nw - 14);
        const shown = lines.slice(0, 2);
        need(shown.length * 12.5 + 3);
        const x = M.left + col * (colW + gap);
        const from = y;
        for (const line of shown) {
            drawLine(d, line, x, y - 9.5, { color: C.body, size: 9.5 });
            y -= 12.5;
        }
        d.text(num, { x: x + colW - nw, y: from - 9.5, font: d.f.sans, size: 9, color: C.muted });
        d.goTo(d.page, [x, y, x + colW, from], to.page, to.y);
        y -= 3;
    }
    return at;
}

// ------------------------------------------------------------------ приложения: страницы вложений

async function appendPdfFiles(d, files) {
    const items = [];
    for (const { entry, pdf } of files) {
        try {
            const bytes = await (pdf.blob || pdf.file).arrayBuffer();
            const src = await d.L.PDFDocument.load(bytes, { ignoreEncryption: true });
            const pages = await d.pdf.copyPages(src, src.getPageIndices());
            d.currentTitle = pdf.filename || 'Вложение';
            d.newPage(true);
            const page = d.page;
            drawEyebrow(d, 'Приложение', M.left, d.y - 8);
            d.y -= 24;
            flowText(d, [{ text: pdf.filename || 'Вложение', bold: true }], {
                family: 'sans',
                size: 22,
                leading: 28,
                color: C.ink,
            });
            d.y -= 6;
            const n = pages.length;
            flowText(
                d,
                [
                    {
                        text: `К записи «${entry.title}» · ${n} ${pluralRu(n, 'страница', 'страницы', 'страниц')}`,
                    },
                ],
                { color: C.muted },
            );
            for (const p of pages) {
                d.pdf.addPage(p);
                d.pageMeta.set(p, { foreign: true });
            }
            items.push({ title: pdf.filename || 'Вложение', page });
        } catch (e) {
            console.warn('[PDF] вложение не добавлено в книгу', pdf?.filename, e);
        }
    }
    return items;
}

// ------------------------------------------------------------------ книга

/**
 * @param {{PDFLib: object, fontkit: object, fontBytes: object, book: object,
 *   withFiles?: boolean, onProgress?: (done: number, total: number) => void,
 *   isCancelled?: () => boolean}} p
 * @returns {Promise<Uint8Array|null>} null — выгрузку отменили
 */
export async function renderBook({
    PDFLib,
    fontkit,
    fontBytes,
    book,
    withFiles = false,
    onProgress,
    isCancelled,
}) {
    const d = await createDoc(PDFLib, fontkit, fontBytes, {
        title: book.title,
        runningTitle: book.title,
    });
    const many = book.parts.length > 1;
    drawCover(d, book);
    const all = book.parts.flatMap((p) => p.chapters.flatMap((c) => c.entries || []));
    const total = all.length;
    if (!book.parts.some((p) => countOf(p))) {
        d.newPage();
        flowText(d, [{ text: 'Записей для выгрузки нет.', italic: true }], { color: C.muted });
        drawRunningHeads(d, { skip: 1 });
        return d.pdf.save();
    }
    d.currentTitle = 'Содержание';
    const plan = planToc(d, book);
    const tocSheets = plan.map(() => d.newPage());
    const places = new Map();
    const byKey = new Map();
    const files = [];
    const outline = [{ title: 'Содержание', page: tocSheets[0] }];
    let done = 0;
    for (const [pi, part] of book.parts.entries()) {
        const node = { title: part.title, items: [] };
        let fresh = false;
        d.currentPart = many ? part.title : book.title;
        d.currentTitle = '';
        if (many) {
            Object.assign(node, drawPartOpener(d, part, pi + 1));
            places.set(part, node);
            fresh = !!part.compact;
        }
        for (const chapter of part.chapters) {
            d.currentTitle = chapter.title || '';
            const at = drawChapterTitle(d, chapter, fresh);
            fresh = part.compact;
            d.pageMeta.get(d.page).title = d.currentTitle;
            places.set(chapter, at);
            const chapterNode = { title: chapter.title, ...at, items: [] };
            if (chapter.title) node.items.push(chapterNode);
            if (chapter.intro) await drawBlocks(d, chapter.intro);
            if (chapter.table) await drawBlocks(d, [{ type: 'table', ...chapter.table }]);
            for (const [i, entry] of (chapter.entries || []).entries()) {
                // Новая запись — с новой страницы, если места меньше трети.
                if (i && d.room() < (PAGE.h - M.top - M.bottom) * 0.34) d.newPage();
                const place = { page: d.page, y: d.y + 10 };
                places.set(entry, place);
                if (entry.key) byKey.set(entry.key, place);
                (chapter.title ? chapterNode : node).items.push({ title: entry.title, ...place });
                drawEntryHeader(d, entry, 'entry');
                const content = await entry.load();
                await drawEntryBody(
                    d,
                    content,
                    withFiles ? 'Страницы вложений — в конце книги.' : '',
                );
                if (withFiles) for (const pdf of content.pdfFiles || []) files.push({ entry, pdf });
                d.y -= 16;
                done += 1;
                onProgress?.(done, total);
                await yieldToMain();
                if (isCancelled?.()) return null;
            }
        }
        if (many || !node.items.length) outline.push(node.page ? node : { ...node, page: d.page });
        else outline.push(...node.items);
    }
    if (total >= INDEX_FROM)
        outline.push({ title: 'Алфавитный указатель', ...drawIndex(d, all, places) });
    if (files.length) {
        const items = await appendPdfFiles(d, files);
        if (items.length) outline.push({ title: 'Приложения', page: items[0].page, items });
    }
    drawToc(d, tocSheets, plan, places);
    linkInside(d, byKey);
    writeOutline(d, outline);
    drawRunningHeads(d, { skip: 1 });
    return d.pdf.save();
}
