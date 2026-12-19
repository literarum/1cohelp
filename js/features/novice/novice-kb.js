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
import { contentKey } from './novice-text.js';

export const KB_ID = 'noviceKnowledgeBase';
const MAX_ARTICLES = 20000;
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

const cleanTitle = (title) => squash(htmlText(title)).replace(/\n+/g, ' ').slice(0, MAX_TITLE);

const makeArticle = (t, body, src) => {
    if (!/\p{L}{3,}/u.test(`${t} ${body}`) || body.length < 15) return null;
    return { title: t || body.split('\n')[0].slice(0, 120), text: body, src };
};

const article = (title, text, src) =>
    makeArticle(cleanTitle(title), htmlText(text).slice(0, MAX_TEXT), src);

/**
 * Статья без потери текста: длинное тело делится на части по абзацам («Название (ч. 2)»),
 * а не обрезается — раньше всё после 20 000 знаков пропадало.
 */
const articleParts = (title, text, src) => {
    const t = cleanTitle(title);
    const body = htmlText(text);
    const parts = paragraphPieces(body, MAX_TEXT);
    const head = t || body.split('\n')[0].slice(0, 120);
    return parts
        .map((piece, j) => makeArticle(parts.length > 1 ? `${head} (ч. ${j + 1})` : t, piece, src))
        .filter(Boolean);
};

/** Ключ дубликата: название + хеш всего текста (не первых 200 знаков). */
export const articleKey = (a) => `${a.title}\u0001${contentKey(a.text)}`;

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
            for (const a of articleParts(node[tk], parts.join('\n'), src)) {
                const key = articleKey(a);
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
        out.push(...articleParts(title, buf.join('\n'), src));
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
        out.push(...articleParts(m ? m[1] : '', m ? part.slice(m[0].length) : part, src));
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
        out.push(...articleParts(String(r[ti] ?? ''), text, src));
        if (out.length >= MAX_ARTICLES) break;
    }
    return out;
}

// ---------------------------------------------------------------------------
// Выгрузка Confluence в Markdown («LoadBase Knowledge Part»): статья начинается строками
// «## Заголовок», «Source URL: …», «Article ID: …», затем служебные блоки (метаданные JSON,
// хлебные крошки, ссылки на картинки и вложения, координаты ячеек таблиц), затем текст.
// ---------------------------------------------------------------------------

const LB_START = /^##[ \t]+(.+)\n+Source URL:[ \t]*(\S+)[ \t]*\nArticle ID:[ \t]*(\S+)/gm;
/** Служебные списки «- Image ID: …» с отступом под каждым пунктом. */
const LB_LIST_BLOCK =
    /^(Internal links|Image references|Attachment references|External links):\s*$/;
const LB_META_LINE =
    /^(Extracted at|Source HTML SHA-256|Extracted content SHA-256|Image content\/OCR|Part):/;
const LB_TABLE_CELL = /^Row (\d+), column (\d+), (?:header|cell)[^:]*:\s?(.*)$/;
/** Подписи раскрывающихся блоков Confluence — не заголовки. */
const LB_UI_LABEL =
    /^(смотреть|скрытый раздел.*|нажмите здесь для раскрытия.*|развернуть|свернуть|показать|подробнее|пример|спойлер)$/i;
const SECTION_SPLIT = 3200;

/** Похоже ли на выгрузку LoadBase. */
export function isLoadBase(text) {
    const head = String(text ?? '').slice(0, 20000);
    return /^Article ID:[ \t]*\S+/m.test(head) && /^Source URL:[ \t]*https?:/m.test(head);
}

/** Строка Markdown → текст: без ссылок-разметки, выделения, экранирования, служебных отметок. */
function lbInline(line) {
    return line
        .replace(/\[(?:Source formatting:[^\]]*|End source formatting)\]/g, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)/g, (_, t) => t)
        .replace(/\*\*|__/g, '')
        .replace(/(^|[\s(«])_([^_\n]+)_(?=$|[\s.,:;!?)»])/g, '$1$2')
        .replace(/\\([\\.\-_*[\]()#+!>|{}~`=:])/g, '$1')
        .replace(/[ \t\u00a0]+/g, ' ')
        .replace(/ ([.,;:!?])(?=\s|$)/g, '$1')
        .trim();
}

/** Текст одной статьи LoadBase: служебные блоки убраны, таблицы — строками «ячейка — ячейка». */
export function cleanLoadBaseBody(raw) {
    const lines = String(raw ?? '')
        .replace(/\r/g, '')
        .split('\n');
    const out = [];
    let path = '';
    let space = '';
    let i = 0;
    let lastHead = '';
    const push = (s) => {
        if (s || out[out.length - 1]) out.push(s);
    };
    while (i < lines.length) {
        const line = lines[i];
        const t = line.trim();
        if (/^Source metadata\b/.test(t)) {
            // JSON метаданных: до закрывающей скобки верхнего уровня.
            let j = i + 1;
            while (j < lines.length && !/^\{/.test(lines[j])) j++;
            for (j++; j < lines.length && !/^\}/.test(lines[j]); j++) {
                const m = /"value":\s*"([^"]*)"/.exec(lines[j]);
                if (m && /"ajs-space-name"/.test(lines[j - 1] || '')) space = m[1];
            }
            i = j + 1;
            continue;
        }
        if (/^Breadcrumbs:/.test(t)) {
            const crumbs = t.replace(/^Breadcrumbs:\s*/, '').split(/\s+>\s+/);
            const at = crumbs.lastIndexOf('Страницы');
            path = crumbs.slice(at >= 0 ? at + 1 : Math.max(0, crumbs.length - 4), -1).join(' › ');
            i++;
            continue;
        }
        if (LB_META_LINE.test(t) || /^Source URL:|^Article ID:/.test(t)) {
            i++;
            continue;
        }
        if (LB_LIST_BLOCK.test(t)) {
            i++;
            while (i < lines.length && (!lines[i].trim() || /^(- |\s{2,}\S)/.test(lines[i]))) i++;
            continue;
        }
        if (/^Table cells \(source coordinates\):/.test(t)) {
            const rows = new Map();
            i++;
            for (; i < lines.length; i++) {
                const m = LB_TABLE_CELL.exec(lines[i].trim());
                if (!m) break;
                const r = Number(m[1]);
                if (!rows.has(r)) rows.set(r, []);
                const v = lbInline(m[3]);
                if (v) rows.get(r).push(v);
            }
            for (const cells of rows.values()) if (cells.length) push(`• ${cells.join(' — ')}`);
            continue;
        }
        // Видео-вставки: «video resource» и строка «Source: …mp4».
        if (/^video resource$/i.test(t) || /^Source:\s*https?:\/\//.test(t)) {
            i++;
            continue;
        }
        const head = /^(?:-\s+)?#{1,6}\s*(.*)$/.exec(t);
        if (head) {
            let h = lbInline(head[1]).replace(/^Раздел:\s*/i, '');
            if (!h || LB_UI_LABEL.test(h) || h === lastHead) {
                i++;
                continue;
            }
            lastHead = h;
            push('');
            push(`## ${h}`);
            i++;
            continue;
        }
        const text = lbInline(t);
        if (text && !/^\*+$/.test(text)) {
            lastHead = '';
            push(/^[-*+]\s+/.test(text) ? `• ${text.replace(/^[-*+]\s+/, '')}` : text);
        } else push('');
        i++;
    }
    while (out.length && !out[out.length - 1]) out.pop();
    return {
        text: out
            .join('\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim(),
        path,
        space,
    };
}

/** Разделы статьи по заголовкам «## …» (длинные статьи), короткие разделы сливаются. */
function splitSections(text) {
    const parts = [];
    let cur = { head: '', lines: [] };
    for (const line of text.split('\n')) {
        const m = /^## (.+)$/.exec(line);
        if (m) {
            parts.push(cur);
            cur = { head: m[1], lines: [] };
        } else cur.lines.push(line);
    }
    parts.push(cur);
    const out = [];
    for (const p of parts) {
        const body = p.lines.join('\n').trim();
        const prev = out[out.length - 1];
        if (prev && (body.length < 250 || prev.text.length < 250) && prev.text.length < 2400) {
            prev.text = `${prev.text}\n${p.head ? `${p.head}\n` : ''}${body}`.trim();
            continue;
        }
        if (!body && !p.head) continue;
        out.push({ head: p.head, text: body });
    }
    return out.filter((p) => p.text);
}

/**
 * Оглавление: большинство строк-пунктов — названия других статей той же базы (страница
 * раздела Confluence со ссылками на статьи). Справочные списки (коды, контакты) — не оглавление.
 * @param {string} text
 * @param {Set<string>} titles — названия статей в нижнем регистре
 */
export function isTocText(text, titles) {
    const items = String(text ?? '')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => /^•\s/.test(l))
        .map((l) =>
            l
                .replace(/^•\s+/, '')
                .toLowerCase()
                .replace(/[.:;]+$/, ''),
        );
    if (items.length < 6) return false;
    return items.filter((x) => titles.has(x)).length / items.length >= 0.5;
}

/** Длинный текст → части не длиннее max по границам абзацев (строк). */
function paragraphPieces(text, max) {
    if (text.length <= max) return [text];
    const out = [];
    let cur = '';
    for (const line of text.split('\n')) {
        if (cur && cur.length + line.length + 1 > max) {
            out.push(cur.trim());
            cur = '';
        }
        // Строка длиннее части (текст без переносов) — режется по пробелам, без потерь.
        for (let rest = line; ; ) {
            if (rest.length <= max) {
                cur += `${rest}\n`;
                break;
            }
            const cut = rest.lastIndexOf(' ', max);
            const at = cut > max * 0.5 ? cut : max;
            out.push(`${cur}${rest.slice(0, at)}`.trim());
            cur = '';
            rest = rest.slice(at).trimStart();
        }
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}

/**
 * Статьи выгрузки LoadBase. Длинная статья делится на разделы по заголовкам: «Статья — раздел».
 * У каждой статьи — ссылка на исходную страницу (url), путь в пространстве (path), id.
 */
export function parseLoadBase(text, src = 'База знаний') {
    const s = String(text ?? '').replace(/\r/g, '');
    const starts = [...s.matchAll(LB_START)];
    const out = [];
    starts.forEach((m, n) => {
        const end = n + 1 < starts.length ? starts[n + 1].index : s.length;
        const title = lbInline(m[1]).slice(0, MAX_TITLE);
        const url = /^https?:\/\//.test(m[2]) ? m[2] : '';
        const id = String(m[3]);
        const { text: body, path } = cleanLoadBaseBody(s.slice(m.index + m[0].length, end));
        const plain = body.replace(/^## /gm, '');
        const extra = { url, path, id };
        if (plain.length <= SECTION_SPLIT) {
            const a = article(title, plain, src);
            if (a) out.push({ ...a, ...extra });
            return;
        }
        let k = 0;
        for (const p of splitSections(body)) {
            const head = p.head && p.head !== title ? `${title} — ${p.head}` : title;
            const parts = paragraphPieces(p.text, MAX_TEXT / 2);
            parts.forEach((piece, j) => {
                const a = article(parts.length > 1 ? `${head} (ч. ${j + 1})` : head, piece, src);
                if (a) out.push({ ...a, ...extra, id: `${id}#${k++}` });
            });
        }
    });
    return out;
}

// ---------------------------------------------------------------------------
// ZIP: центральный каталог, чтение отдельных файлов
// ---------------------------------------------------------------------------

async function inflateRaw(bytes) {
    const ds = new DecompressionStream('deflate-raw');
    const buf = await new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer();
    return new Uint8Array(buf);
}

/** Имя файла в архиве: UTF-8, иначе CP866 (архиватор Windows); «#U0412» (7-Zip) → «В». */
function zipName(bytes, utf8) {
    let name;
    try {
        name = new TextDecoder('utf-8', { fatal: !utf8 }).decode(bytes);
    } catch {
        try {
            name = new TextDecoder('ibm866').decode(bytes);
        } catch {
            name = new TextDecoder().decode(bytes);
        }
    }
    return name.replace(/#U([0-9a-f]{4})/gi, (_, x) => String.fromCharCode(parseInt(x, 16)));
}

/**
 * Файлы ZIP-архива (центральный каталог): имя, размер и чтение содержимого по требованию.
 * @returns {Array<{ name: string, size: number, dir: boolean, read: () => Promise<Uint8Array> }>}
 */
export function zipEntries(buffer) {
    const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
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
    const out = [];
    for (let n = 0; n < count; n++) {
        if (p + 46 > u8.length || dv.getUint32(p, true) !== 0x02014b50) break;
        const flags = dv.getUint16(p + 8, true);
        const method = dv.getUint16(p + 10, true);
        const size = dv.getUint32(p + 20, true);
        const nameLen = dv.getUint16(p + 28, true);
        const extraLen = dv.getUint16(p + 30, true);
        const commentLen = dv.getUint16(p + 32, true);
        const local = dv.getUint32(p + 42, true);
        const name = zipName(u8.subarray(p + 46, p + 46 + nameLen), (flags & 0x800) !== 0);
        out.push({
            name,
            size: dv.getUint32(p + 24, true),
            dir: name.endsWith('/'),
            read: async () => {
                const lNameLen = dv.getUint16(local + 26, true);
                const lExtraLen = dv.getUint16(local + 28, true);
                const start = local + 30 + lNameLen + lExtraLen;
                const data = u8.subarray(start, start + size);
                if (method === 0) return data;
                if (method === 8) return inflateRaw(data);
                throw new Error(`Сжатие ${method} не поддерживается`);
            },
        });
        p += 46 + nameLen + extraLen + commentLen;
    }
    return out;
}

/** Один файл из ZIP-архива. */
export async function unzipEntry(buffer, path) {
    const e = zipEntries(buffer).find((x) => x.name === path);
    return e ? e.read() : null;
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
    if (isLoadBase(text)) return parseLoadBase(text, name);
    return parseKbText(text, name);
}

const KB_EXT = /^(json|html?|md|markdown|txt|csv|tsv|xlsx|xls|pdf|docx)$/;
const SKIP_EXT =
    /^(png|jpe?g|gif|bmp|webp|svg|ico|tiff?|mp4|mov|avi|mkv|webm|mp3|wav|ogg|exe|dll|msi)$/;
/** Выгрузка Telegram: «messages» — массив сообщений (по началу файла, без полного разбора). */
const isChatJson = (head) =>
    /"messages"\s*:\s*\[/.test(head) &&
    /"type"\s*:\s*"(personal_chat|private_|public_|bot_|saved_|chats)/.test(head);

const fileLike = (name, bytes) => ({
    name,
    size: bytes.length,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () => bytes.slice().buffer,
});

/**
 * Архив выгрузки (ZIP, в том числе вложенные архивы): статьи из всех файлов базы знаний,
 * выгрузки чатов Telegram — отдельно (их разбирает обучение на переписках).
 * @param {{ name: string, arrayBuffer: () => Promise<ArrayBuffer> }} file
 * @param {{ pdfjs?: any, XLSX?: any, onFile?: (name: string, n: number, total: number) => void }} [deps]
 * @returns {Promise<{ groups: Array<{ name: string, articles: any[] }>, chats: any[], skipped: string[], failed: Array<{ name: string, error: string }> }>}
 */
export async function parseKbArchive(file, deps = {}) {
    const res = { groups: [], chats: [], skipped: [], failed: [] };
    const walk = async (buffer, prefix, depth) => {
        const entries = zipEntries(buffer).filter(
            (x) => !x.dir && !/(^|\/)(__MACOSX|\.)/.test(x.name),
        );
        let n = 0;
        for (const entry of entries) {
            n++;
            const short = entry.name.split('/').pop();
            const full = prefix ? `${prefix}/${short}` : short;
            const e = ext(short);
            deps.onFile?.(full, n, entries.length);
            try {
                if (e === 'zip' && depth < 3) {
                    await walk(await entry.read(), full, depth + 1);
                    continue;
                }
                if (SKIP_EXT.test(e) || !KB_EXT.test(e)) {
                    res.skipped.push(full);
                    continue;
                }
                const bytes = await entry.read();
                const f = fileLike(short, bytes);
                if (e === 'json' && isChatJson(new TextDecoder().decode(bytes.subarray(0, 2000)))) {
                    res.chats.push(f);
                    continue;
                }
                const articles = await parseKbFile(f, deps);
                if (articles.length) res.groups.push({ name: full, articles });
                else res.skipped.push(full);
            } catch (err) {
                res.failed.push({ name: full, error: err?.message || String(err) });
            }
        }
    };
    await walk(await file.arrayBuffer(), '', 0);
    return res;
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

/**
 * Добавить статьи (повторный импорт того же файла заменяет его статьи).
 * @param {object} [extra] — дополнительные сведения об источнике (например, conflicts).
 */
/** Сколько прежних версий статьи хранить (только короткие выдержки изменившегося). */
export const KB_HISTORY = 5;
const EXCERPT = 240;

const versionId = (a) => (a?.id ? `id:${a.id}` : `t:${String(a?.title || '').toLowerCase()}`);
const sentencesOf = (text) =>
    String(text || '')
        .split(/(?<=[.!?…])\s+|\n+/)
        .map((x) => x.replace(/\s+/g, ' ').trim())
        .filter((x) => x.length > 3);
const clipText = (t) => (t.length > EXCERPT ? `${t.slice(0, EXCERPT - 1)}…` : t);

/**
 * Что изменилось в статье: первое предложение прежней версии, которого нет в новой, и первое
 * новое предложение. Хранится только эта выдержка, а не прежний текст целиком.
 */
export function changeExcerpt(before, after) {
    const a = sentencesOf(before);
    const b = sentencesOf(after);
    const inA = new Set(a.map((x) => x.toLowerCase()));
    const inB = new Set(b.map((x) => x.toLowerCase()));
    const was = a.find((x) => !inB.has(x.toLowerCase())) || '';
    const now = b.find((x) => !inA.has(x.toLowerCase())) || '';
    return { was: clipText(was), now: clipText(now) };
}

/**
 * История версий статей одного источника при повторной загрузке: статья с тем же id (или
 * названием) и другим текстом — новая версия; прежняя запоминается (дата, отпечаток текста,
 * что изменилось). Неизменённые статьи сохраняют свою историю.
 * @param {Array<object>} before статьи этого источника до загрузки
 * @param {Array<object>} after статьи из нового файла
 * @param {string} at дата загрузки (ISO)
 * @param {string} [prevAt] дата прошлой загрузки источника
 */
export function versionArticles(before, after, at, prevAt = '') {
    const old = new Map();
    for (const a of before || []) if (!old.has(versionId(a))) old.set(versionId(a), a);
    const stats = { added: 0, changed: 0, unchanged: 0, removed: 0 };
    const changedTitles = [];
    const matched = new Set();
    const articles = (after || []).map((a) => {
        const id = versionId(a);
        const prev = old.get(id);
        if (!prev || matched.has(id)) {
            stats.added++;
            return a;
        }
        matched.add(id);
        const history = Array.isArray(prev.history) ? prev.history : [];
        const keep = {
            ...(history.length ? { history } : {}),
            ...(prev.changedAt ? { changedAt: prev.changedAt } : {}),
        };
        if (contentKey(prev.text) === contentKey(a.text)) {
            stats.unchanged++;
            return { ...a, ...keep };
        }
        stats.changed++;
        if (changedTitles.length < 20) changedTitles.push(String(a.title || ''));
        const entry = {
            at: prev.changedAt || prevAt || '',
            hash: contentKey(prev.text),
            ...changeExcerpt(prev.text, a.text),
        };
        return { ...a, changedAt: at, history: [entry, ...history].slice(0, KB_HISTORY) };
    });
    const removedTitles = [];
    for (const [id, a] of old)
        if (!matched.has(id)) {
            stats.removed++;
            if (removedTitles.length < 20) removedTitles.push(String(a.title || ''));
        }
    return { articles, stats, changedTitles, removedTitles };
}

export async function appendKb(name, articles, extra = {}) {
    const cur = await loadKb();
    const kept = cur.articles.filter((a) => a.src !== name);
    const seen = new Set(kept.map(articleKey));
    const importedAt = new Date().toISOString();
    const prevSource = cur.sources.find((s) => s.name === name);
    // Повторная загрузка того же источника: изменившиеся статьи — новые версии прежних.
    const versioned = prevSource
        ? versionArticles(
              cur.articles.filter((a) => a.src === name),
              articles,
              importedAt,
              prevSource.importedAt,
          )
        : null;
    let dup = 0;
    const fresh = (versioned ? versioned.articles : articles)
        .map((a) => ({ ...a, src: name }))
        .filter((a) => {
            const k = articleKey(a);
            if (seen.has(k)) {
                dup++;
                return false;
            }
            seen.add(k);
            return true;
        });
    const all = [...fresh, ...kept];
    const next = {
        ...cur,
        articles: all.slice(0, MAX_ARTICLES),
        sources: [
            {
                name,
                articles: fresh.length,
                total: articles.length,
                duplicates: dup,
                dropped: Math.max(0, all.length - MAX_ARTICLES),
                importedAt,
                version: (prevSource?.version || 1) + (prevSource ? 1 : 0),
                ...(versioned
                    ? {
                          ...versioned.stats,
                          changedTitles: versioned.changedTitles,
                          removedTitles: versioned.removedTitles,
                      }
                    : {}),
                ...extra,
            },
            ...cur.sources.filter((s) => s.name !== name),
        ].slice(0, 100),
    };
    await saveToIndexedDB('preferences', next);
    return next;
}

export async function clearKb() {
    await saveToIndexedDB('preferences', emptyKb());
}
