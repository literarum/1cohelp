'use strict';

/**
 * Импорт базы знаний для помощника новичка: выгрузки с решениями ошибок, инструкции,
 * регламенты в любом из распространённых форматов. Файл разбирается на статьи
 * «заголовок → текст»; статьи хранятся локально (preferences «noviceKnowledgeBase») и
 * становятся материалами подсказок («База знаний»): по ним ищется решение, из них берутся
 * номера поддержек для маршрутизации и таблицы замен речевого стандарта.
 *
 * Форматы: JSON (любой структуры — статьи ищутся по полям «заголовок/текст», в том числе
 * резервная копия этого приложения), HTML (разделы по заголовкам), Markdown и текст
 * (разделы по заголовкам), CSV/TSV и XLSX (строка — статья: «ошибка → решение»),
 * PDF (через pdf.js), DOCX (абзацы и заголовки документа Word).
 */

import { getFromIndexedDB, saveToIndexedDB } from '../../db/indexeddb.js';

export const KB_ID = 'noviceKnowledgeBase';
const MAX_ARTICLES = 6000;
const MAX_TEXT = 20000;
const MAX_TITLE = 200;

const TITLE_KEYS =
    /^(title|name|subject|caption|heading|question|problem|error|topic|заголовок|название|тема|вопрос|проблема|ошибка|ситуация|наименование)$/i;
const TEXT_KEYS =
    /^(text|content|body|description|answer|solution|resolution|details|html|contenthtml|descriptionhtml|bodyhtml|note|notes|steps|решение|ответ|описание|текст|содержание|инструкция|что делать|комментарий|действия)$/i;

const squash = (s) =>
    String(s ?? '')
        .replace(/\r/g, '')
        .replace(/[ \t\u00a0]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

/** HTML → текст (абзацы и пункты списков — с новой строки). */
export function htmlText(html) {
    const src = String(html ?? '');
    if (!/<[a-z!/]/i.test(src)) return squash(src);
    return squash(
        src
            .replace(/<(script|style|head|noscript)[\s\S]*?<\/\1>/gi, ' ')
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<li[^>]*>/gi, '\n• ')
            .replace(/<\/(p|div|li|tr|h[1-6]|ul|ol|table|section|article|blockquote|pre)>/gi, '\n')
            .replace(/<\/t[dh]>/gi, ' \t ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/g, ' ')
            .replace(/&quot;/g, '"')
            .replace(/&laquo;/g, '«')
            .replace(/&raquo;/g, '»')
            .replace(/&mdash;/g, '—')
            .replace(/&ndash;/g, '–')
            .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&amp;/g, '&'),
    ).replace(/\n\s*\n/g, '\n');
}

const article = (title, text, src) => {
    const t = squash(htmlText(title)).replace(/\n+/g, ' ').slice(0, MAX_TITLE);
    const body = htmlText(text).slice(0, MAX_TEXT);
    if (!/\p{L}{3,}/u.test(`${t} ${body}`) || body.length < 15) return null;
    return { title: t || body.split('\n')[0].slice(0, 120), text: body, src };
};

/** Текст значения поля: строка, массив строк, шаги {title, description}. */
function valueText(v, depth = 0) {
    if (v == null || depth > 3) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number') return '';
    if (Array.isArray(v))
        return v
            .map((x) => valueText(x, depth + 1))
            .filter(Boolean)
            .join('\n');
    if (typeof v === 'object') {
        const entries = Object.entries(v);
        const named = entries.filter(
            ([k]) => TITLE_KEYS.test(k) || TEXT_KEYS.test(k) || /example|пример/i.test(k),
        );
        // { storage: '<p>…</p>' } (Confluence) — поля без «говорящих» имён: все строки.
        return (named.length ? named : entries.filter(([, x]) => typeof x === 'string'))
            .map(([, x]) => valueText(x, depth + 1))
            .filter(Boolean)
            .join('\n');
    }
    return '';
}

/**
 * Статьи из JSON любой структуры: объект с полем-заголовком и полем-текстом — статья;
 * вложенные объекты обходятся (до 8 уровней). Таблица (массив массивов) — как CSV.
 */
export function parseKbJson(data, src = 'JSON') {
    const out = [];
    const seen = new Set();
    const visit = (node, depth) => {
        if (!node || depth > 8 || out.length >= MAX_ARTICLES) return;
        if (Array.isArray(node)) {
            if (node.length > 1 && node.every((r) => Array.isArray(r)))
                return out.push(...rowsToArticles(node, src));
            for (const x of node) visit(x, depth + 1);
            return;
        }
        if (typeof node !== 'object') return;
        const keys = Object.keys(node);
        const tk = keys.find((k) => TITLE_KEYS.test(k) && typeof node[k] === 'string');
        const xk = keys.filter((k) => TEXT_KEYS.test(k) && k !== tk);
        if (tk && xk.length) {
            // Одинаковый текст в «description» и «descriptionHtml» — один раз.
            const parts = [];
            for (const k of xk) {
                const t = htmlText(valueText(node[k]));
                if (t && !parts.some((p) => p.includes(t) || t.includes(p))) parts.push(t);
            }
            const a = article(node[tk], parts.join('\n'), src);
            if (a) {
                const key = `${a.title}\u0001${a.text.slice(0, 200)}`;
                if (!seen.has(key)) {
                    seen.add(key);
                    out.push(a);
                }
            }
        }
        for (const k of keys) {
            const v = node[k];
            if (v && typeof v === 'object' && !(tk && xk.includes(k))) visit(v, depth + 1);
        }
    };
    visit(data, 0);
    return out;
}

/** Разделы текста по заголовкам Markdown («# …») или строкам-заголовкам перед пустой строкой. */
export function parseKbText(text, src = 'Текст') {
    const lines = String(text ?? '')
        .replace(/\r/g, '')
        .split('\n');
    const md = lines.some((l) => /^#{1,4}\s+\S/.test(l));
    const out = [];
    let title = '';
    let buf = [];
    const flush = () => {
        const a = article(title, buf.join('\n'), src);
        if (a) out.push(a);
        buf = [];
    };
    lines.forEach((line, i) => {
        const h = md ? /^#{1,4}\s+(.+)$/.exec(line) : null;
        // Без Markdown: короткая строка без точки в конце, после пустой строки, перед текстом.
        const plainHead =
            !md &&
            line.trim().length >= 3 &&
            line.trim().length <= 120 &&
            !/[.,;]$/.test(line.trim()) &&
            (i === 0 || !lines[i - 1].trim()) &&
            lines[i + 1]?.trim();
        if (h || plainHead) {
            if (buf.join('').trim()) flush();
            title = (h ? h[1] : line).replace(/[*_`]+/g, '').trim();
            buf = [];
            return;
        }
        buf.push(line);
    });
    flush();
    return out;
}

/** Разделы HTML-страницы по заголовкам h1–h4. */
export function parseKbHtml(html, src = 'HTML') {
    const body = String(html ?? '').replace(/<(script|style|head|noscript)[\s\S]*?<\/\1>/gi, ' ');
    const parts = body.split(/(?=<h[1-4][^>]*>)/i);
    const out = [];
    for (const part of parts) {
        const m = /^<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i.exec(part);
        const a = article(m ? m[1] : '', m ? part.slice(m[0].length) : part, src);
        if (a) out.push(a);
    }
    return out;
}

/** Разбор CSV/TSV с кавычками. */
export function parseCsv(text) {
    const src = String(text ?? '').replace(/^\uFEFF/, '');
    const first = src.split('\n')[0] || '';
    const delim = ['\t', ';', ','].sort((a, b) => first.split(b).length - first.split(a).length)[0];
    const rows = [];
    let row = [];
    let cell = '';
    let q = false;
    for (let i = 0; i < src.length; i++) {
        const c = src[i];
        if (q) {
            if (c === '"' && src[i + 1] === '"') {
                cell += '"';
                i++;
            } else if (c === '"') q = false;
            else cell += c;
        } else if (c === '"' && !cell) q = true;
        else if (c === delim) {
            row.push(cell);
            cell = '';
        } else if (c === '\n') {
            row.push(cell.replace(/\r$/, ''));
            rows.push(row);
            row = [];
            cell = '';
        } else cell += c;
    }
    if (cell || row.length) rows.push([...row, cell]);
    return rows.filter((r) => r.some((x) => String(x).trim()));
}

/** Строки таблицы → статьи: колонка-заголовок («Ошибка», «Вопрос»…) и колонки-текст. */
export function rowsToArticles(rows, src = 'Таблица') {
    if (rows.length < 2) return [];
    const head = rows[0].map((x) => String(x ?? '').trim());
    let ti = head.findIndex((x) => TITLE_KEYS.test(x));
    let xi = head.map((x, i) => (TEXT_KEYS.test(x) && i !== ti ? i : -1)).filter((i) => i >= 0);
    let body = rows.slice(1);
    if (ti < 0 && !xi.length) {
        // Без заголовков колонок: первая — заголовок, остальные — текст.
        ti = 0;
        xi = head.map((_, i) => i).filter((i) => i > 0);
        body = rows;
    } else if (ti < 0) ti = head.findIndex((_, i) => !xi.includes(i));
    else if (!xi.length) xi = head.map((_, i) => i).filter((i) => i !== ti);
    const out = [];
    for (const r of body) {
        const text = xi
            .map((i) => {
                const v = String(r[i] ?? '').trim();
                return v && head[i] && rows !== body ? `${head[i]}: ${v}` : v;
            })
            .filter(Boolean)
            .join('\n');
        const a = article(String(r[ti] ?? ''), text, src);
        if (a) out.push(a);
        if (out.length >= MAX_ARTICLES) break;
    }
    return out;
}

// ---------------------------------------------------------------------------
// DOCX: ZIP (центральный каталог) + word/document.xml
// ---------------------------------------------------------------------------

async function inflateRaw(bytes) {
    const ds = new DecompressionStream('deflate-raw');
    const buf = await new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer();
    return new Uint8Array(buf);
}

/** Один файл из ZIP-архива. */
export async function unzipEntry(buffer, path) {
    const u8 = new Uint8Array(buffer);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--)
        if (dv.getUint32(i, true) === 0x06054b50) {
            eocd = i;
            break;
        }
    if (eocd < 0) throw new Error('Не ZIP-архив');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    for (let n = 0; n < count; n++) {
        if (dv.getUint32(p, true) !== 0x02014b50) break;
        const method = dv.getUint16(p + 10, true);
        const size = dv.getUint32(p + 20, true);
        const nameLen = dv.getUint16(p + 28, true);
        const extraLen = dv.getUint16(p + 30, true);
        const commentLen = dv.getUint16(p + 32, true);
        const local = dv.getUint32(p + 42, true);
        const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
        if (name === path) {
            const lNameLen = dv.getUint16(local + 26, true);
            const lExtraLen = dv.getUint16(local + 28, true);
            const start = local + 30 + lNameLen + lExtraLen;
            const data = u8.subarray(start, start + size);
            if (method === 0) return data;
            if (method === 8) return inflateRaw(data);
            throw new Error(`Сжатие ${method} не поддерживается`);
        }
        p += 46 + nameLen + extraLen + commentLen;
    }
    return null;
}

/** Абзацы DOCX: заголовки (стиль Heading/Заголовок) отмечаются «# ». */
export function docxParagraphs(xml) {
    const out = [];
    for (const m of String(xml).matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) {
        const p = m[0];
        const text = [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>/g)]
            .map((x) => (x[1] != null ? x[1] : x[0] === '<w:tab/>' ? '\t' : '\n'))
            .join('')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&amp;/g, '&');
        if (!text.trim()) {
            out.push('');
            continue;
        }
        const style = /<w:pStyle w:val="([^"]+)"/.exec(p)?.[1] || '';
        // Русский Word хранит «Заголовок 1» как стиль «1», английский — «Heading1».
        const heading = /^(?:heading|заголовок|title)\s*\d*$|^\d$/i.test(style);
        const list = /<w:numPr[\s/>]/.test(p);
        out.push(heading ? `# ${text.trim()}` : list ? `• ${text}` : text);
    }
    return out;
}

// ---------------------------------------------------------------------------
// Файл → статьи
// ---------------------------------------------------------------------------

const ext = (name) => (/\.([a-z0-9]+)$/i.exec(String(name || ''))?.[1] || '').toLowerCase();

/**
 * Разобрать файл базы знаний.
 * @param {File|{name:string, text:()=>Promise<string>, arrayBuffer:()=>Promise<ArrayBuffer>}} file
 * @param {{ pdfjs?: any, XLSX?: any }} [deps]
 * @returns {Promise<Array<{title:string, text:string, src:string}>>}
 */
export async function parseKbFile(file, deps = {}) {
    const name = file.name || 'Файл';
    const e = ext(name);
    if (e === 'pdf') {
        const { extractPdfPages, cleanPdfPages } = await import('./novice-pdf.js');
        const pages = cleanPdfPages(
            await extractPdfPages(await file.arrayBuffer(), { pdfjs: deps.pdfjs }),
        );
        // Заголовки внутри PDF не размечены: статья — страница, название — первая строка.
        return pages
            .map((p, i) => article(`${name.replace(/\.pdf$/i, '')} — стр. ${i + 1}`, p, name))
            .filter(Boolean);
    }
    if (e === 'docx') {
        const xml = await unzipEntry(await file.arrayBuffer(), 'word/document.xml');
        if (!xml) throw new Error('В документе нет текста');
        const text = docxParagraphs(new TextDecoder().decode(xml)).join('\n');
        return parseKbText(text, name);
    }
    if (e === 'xlsx' || e === 'xls') {
        let XLSX = deps.XLSX || globalThis.XLSX;
        if (!XLSX && globalThis.VendorLoader?.ensureVendor) {
            await globalThis.VendorLoader.ensureVendor(['xlsx']);
            XLSX = globalThis.XLSX;
        }
        if (!XLSX) throw new Error('Библиотека XLSX не загружена');
        const wb = XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: 'array' });
        return wb.SheetNames.flatMap((sn) =>
            rowsToArticles(
                XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: false, defval: '' }),
                `${name} · ${sn}`,
            ),
        );
    }
    const text = await file.text();
    const head = text.slice(0, 400).trimStart();
    if (e === 'json' || head.startsWith('{') || head.startsWith('[')) {
        try {
            return parseKbJson(JSON.parse(text), name);
        } catch {
            /* не JSON */
        }
    }
    if (e === 'csv' || e === 'tsv') return rowsToArticles(parseCsv(text), name);
    if (e === 'html' || e === 'htm' || /^<(!doctype|html)/i.test(head))
        return parseKbHtml(text, name);
    return parseKbText(text, name);
}

// ---------------------------------------------------------------------------
// Таблицы замен речевого стандарта («Разговорная речь → Официально-деловой стиль»)
// ---------------------------------------------------------------------------

/**
 * Строки вида «Щас» «Сейчас» / «Ток», «тока» «Только» — слева неудачные варианты через запятую,
 * справа рекомендуемый. Только короткие (до 4 слов) замены, без многоточий в «плохом» варианте.
 * @returns {Array<{phrase:string, better:string}>}
 */
export function mineSpeechTable(text) {
    const out = [];
    const seen = new Set();
    for (const line of String(text ?? '').split('\n')) {
        const t = line.trim();
        if (!/^«[^»]+»/.test(t)) continue;
        // Колонки разделены пробелом без запятой: «а», «б» «в».
        const groups = [];
        let cur = [];
        for (const piece of t.matchAll(/«([^»]+)»(\s*,?)/g)) {
            cur.push(piece[1].trim());
            if (!piece[2].includes(',')) {
                groups.push(cur);
                cur = [];
            }
        }
        if (cur.length) groups.push(cur);
        if (groups.length < 2) continue;
        // «Двойки», «тройки» → «два», «три» — по порядку, если справа вариантов не меньше.
        const paired = groups[0].length > 1 && groups[1].length >= groups[0].length;
        for (const [i, bad] of groups[0].entries()) {
            const better = paired ? groups[1][i] : groups[1][0];
            if (/…|\.\.\./.test(bad) || bad.split(/\s+/).length > 4 || bad.length < 2) continue;
            // Названия и аббревиатуры («1С», «ФНС») — не разговорная речь.
            if (/\d|[A-Za-z]/.test(bad) || (bad.length > 1 && bad === bad.toUpperCase())) continue;
            const key = bad.toLowerCase();
            if (seen.has(key) || key === better.toLowerCase()) continue;
            seen.add(key);
            out.push({ phrase: bad, better });
        }
    }
    return out;
}

// ---------------------------------------------------------------------------
// Хранение
// ---------------------------------------------------------------------------

export function emptyKb() {
    return { id: KB_ID, version: 1, sources: [], articles: [] };
}

export async function loadKb() {
    try {
        const row = await getFromIndexedDB('preferences', KB_ID);
        if (row && Array.isArray(row.articles)) return { ...emptyKb(), ...row };
    } catch {
        /* нет данных */
    }
    return emptyKb();
}

/** Добавить статьи (повторный импорт того же файла заменяет его статьи). */
export async function appendKb(name, articles) {
    const cur = await loadKb();
    const kept = cur.articles.filter((a) => a.src !== name);
    const seen = new Set(kept.map((a) => `${a.title}\u0001${a.text.slice(0, 200)}`));
    const fresh = articles.filter((a) => {
        const k = `${a.title}\u0001${a.text.slice(0, 200)}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    });
    const next = {
        ...cur,
        articles: [...fresh, ...kept].slice(0, MAX_ARTICLES),
        sources: [
            { name, articles: fresh.length, importedAt: new Date().toISOString() },
            ...cur.sources.filter((s) => s.name !== name),
        ].slice(0, 100),
    };
    await saveToIndexedDB('preferences', next);
    return next;
}

export async function clearKb() {
    await saveToIndexedDB('preferences', emptyKb());
}
