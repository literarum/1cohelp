'use strict';

/**
 * Текст прикреплённых PDF для помощника новичка.
 *
 * PDF хранятся в «pdfFiles» (вложения закладок, алгоритмов, регламентов). Текст извлекается
 * один раз — pdf.js подгружается лениво из vendor/pdfjs только при первом PDF без текста — и
 * кэшируется в preferences («novicePdfText», ключ — подпись файла: id, размер, дата загрузки).
 * Помощник ищет по фрагментам документа (страница → абзацы до ~900 знаков): подсказка ведёт
 * на нужное место, а не на весь документ.
 */

export const PDF_TEXT_ID = 'novicePdfText';
const PDFJS_URL = new URL('../../../vendor/pdfjs/pdf.min.mjs', import.meta.url).href;
const WORKER_URL = new URL('../../../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
/** Больше — не разбираем (сканы, книги): помощнику нужен текст инструкций. */
const MAX_PDF_BYTES = 25 * 1024 * 1024;
const MAX_PAGES = 500;
const MAX_CHARS = 600000;
const CHUNK_CHARS = 900;
const MAX_CHUNKS = 400;

/** Подпись файла: меняется при замене PDF — текст извлекается заново. */
export function pdfSignature(rec) {
    const size = Number(rec?.size) || rec?.blob?.size || 0;
    return `${rec?.id}:${size}:${rec?.uploadedAt || rec?.createdAt || ''}`;
}

/** Имя документа без расширения и подчёркиваний. */
export function pdfTitle(rec) {
    const raw = String(rec?.filename || rec?.name || 'PDF-документ').trim();
    return (
        raw
            .replace(/\.pdf$/i, '')
            .replace(/[_]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim() || 'PDF-документ'
    );
}

let pdfjsPromise = null;
function loadPdfjs() {
    if (!pdfjsPromise)
        pdfjsPromise = import(/* @vite-ignore */ PDFJS_URL).then((m) => {
            m.GlobalWorkerOptions.workerSrc = WORKER_URL;
            return m;
        });
    pdfjsPromise.catch(() => (pdfjsPromise = null));
    return pdfjsPromise;
}

/**
 * Строки страницы из элементов pdf.js: перенос строки — по hasEOL или смене строки (y).
 * @param {Array<{str:string, hasEOL?:boolean, transform?:number[]}>} items
 */
export function pageTextFromItems(items) {
    let out = '';
    let lastY = null;
    for (const it of items || []) {
        const y = Array.isArray(it.transform) ? Math.round(it.transform[5]) : null;
        if (lastY != null && y != null && Math.abs(y - lastY) > 2 && !/\n$/.test(out)) out += '\n';
        out += it.str || '';
        if (it.hasEOL) out += '\n';
        if (y != null) lastY = y;
    }
    return out;
}

/** Содержимое Blob (FileReader — для сред без Blob.arrayBuffer). */
function blobBuffer(blob) {
    if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(r.error);
        r.readAsArrayBuffer(blob);
    });
}

const isBlob = (b) =>
    Boolean(b) &&
    (typeof b.arrayBuffer === 'function' || (typeof Blob !== 'undefined' && b instanceof Blob));

/**
 * Извлечь текст PDF по страницам.
 * @param {Blob|ArrayBuffer|Uint8Array} data
 * @param {{ pdfjs?: any }} [opts] — свой pdf.js (тесты, сборка)
 * @returns {Promise<string[]>}
 */
export async function extractPdfPages(data, opts = {}) {
    const pdfjs = opts.pdfjs || (await loadPdfjs());
    const bytes =
        data instanceof Uint8Array
            ? data
            : new Uint8Array(data instanceof ArrayBuffer ? data : await blobBuffer(data));
    const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false });
    const doc = await task.promise;
    const pages = [];
    let total = 0;
    try {
        for (let p = 1; p <= Math.min(doc.numPages, MAX_PAGES) && total < MAX_CHARS; p++) {
            const page = await doc.getPage(p);
            const tc = await page.getTextContent();
            const text = pageTextFromItems(tc.items);
            pages.push(text);
            total += text.length;
            page.cleanup?.();
        }
        // Не всё прочитано (очень длинный документ) — помечается для паспорта полноты.
        if (pages.length < doc.numPages) pages.truncated = doc.numPages - pages.length;
    } finally {
        await doc.destroy?.();
    }
    return pages;
}

const norm = (s) =>
    s
        .toLowerCase()
        .replace(/\d+/g, '#')
        .replace(/[^\p{L}#]+/gu, ' ')
        .trim();

/**
 * Очистка текста документа: колонтитулы (строки, повторяющиеся на многих страницах, с номерами
 * страниц), переносы слов «отчет-\nности», лишние пробелы.
 * @param {string[]} pages
 * @returns {string[]}
 */
export function cleanPdfPages(pages) {
    const list = (pages || []).map((p) => String(p || '').replace(/\r/g, ''));
    const lineSets = list.map(
        (p) =>
            new Set(
                p
                    .split('\n')
                    .map(norm)
                    .filter((l) => l.length >= 3),
            ),
    );
    const freq = new Map();
    for (const set of lineSets) for (const l of set) freq.set(l, (freq.get(l) || 0) + 1);
    const minRepeat = Math.max(3, Math.ceil(list.length * 0.5));
    const repeated = new Set(
        [...freq].filter(([l, n]) => n >= minRepeat && l.length <= 120).map(([l]) => l),
    );
    return list.map((p) =>
        p
            .split('\n')
            .filter((l) => !repeated.has(norm(l)) && !/^\s*(стр\.?\s*)?\d{1,3}\s*$/i.test(l))
            .join('\n')
            // Перенос слова по слогам.
            .replace(/(\p{L})-\n(\p{Ll})/gu, '$1$2')
            .replace(/[ \t\u00a0]+/g, ' ')
            .replace(/ *\n */g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim(),
    );
}

/**
 * Фрагменты документа для поиска: абзацы страницы складываются до ~900 знаков; длинный абзац
 * режется по предложениям. Строки внутри абзаца склеиваются (PDF рвёт текст по ширине).
 * @param {string[]} pages — очищенные страницы
 * @returns {Array<{page:number, text:string}>}
 */
export function chunkPdfPages(pages) {
    const out = [];
    pages.forEach((pageText, i) => {
        const paras = String(pageText || '')
            .split(/\n(?=\s*(?:\d+[.)]|[•·▪●◦-]|\p{Lu}))|\n{2,}/u)
            .map((p) => p.replace(/\s*\n\s*/g, ' ').trim())
            .filter((p) => /\p{L}{3,}/u.test(p));
        let cur = '';
        const flush = () => {
            if (cur.trim().length >= 40 || (cur.trim() && !out.length))
                out.push({ page: i + 1, text: cur.trim() });
            else if (cur.trim() && out.length && out[out.length - 1].page === i + 1)
                out[out.length - 1].text += `\n${cur.trim()}`;
            cur = '';
        };
        for (const p of paras) {
            const parts = p.length > CHUNK_CHARS ? p.match(/[^.!?]+(?:[.!?]+|$)\s*/g) || [p] : [p];
            for (const part of parts) {
                if (cur && cur.length + part.length + 1 > CHUNK_CHARS) flush();
                cur += (cur ? (parts.length > 1 ? ' ' : '\n') : '') + part.trim();
            }
        }
        flush();
    });
    const kept = out.slice(0, MAX_CHUNKS);
    // Сколько фрагментов не вошло — для паспорта полноты.
    if (out.length > MAX_CHUNKS) kept.dropped = out.length - MAX_CHUNKS;
    return kept;
}

const hashText = (s) => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return (h >>> 0).toString(36);
};

/**
 * Текст всех PDF: из кэша, недостающие — извлечь и сохранить. Ошибка одного файла
 * (повреждён, защищён паролем) не мешает остальным: он помечается и больше не разбирается.
 * @param {{ getAll, getOne, save?: (store:string, value:object)=>Promise<any>, pdfjs?: any }} deps
 * @returns {Promise<Array<{id:any, parentType:string, parentId:any, title:string, pages:string[], hash:string}>>}
 */
export async function ensurePdfTexts(deps, onProgress = () => {}) {
    let records = [];
    try {
        records = ((await deps.getAll('pdfFiles')) || []).filter(Boolean);
    } catch {
        records = [];
    }
    let cache = null;
    try {
        cache = await deps.getOne('preferences', PDF_TEXT_ID);
    } catch {
        cache = null;
    }
    const items = { ...(cache?.items || {}) };
    let changed = false;
    const live = new Set();
    const out = [];
    // Паспорт полноты: всего файлов, не прочитано (ошибка), без текста (скан), слишком
    // большие, непрочитанные страницы длинных документов.
    const stats = { total: records.length, failed: 0, empty: 0, tooBig: 0, cutPages: 0 };
    out.stats = stats;
    for (const rec of records) {
        const sig = pdfSignature(rec);
        live.add(sig);
        let entry = items[sig];
        const blob = rec.blob;
        const size = Number(rec.size) || blob?.size || 0;
        if (!entry && isBlob(blob) && size <= MAX_PDF_BYTES) {
            onProgress(`Читаю PDF «${pdfTitle(rec)}»…`);
            try {
                const raw = await extractPdfPages(blob, { pdfjs: deps.pdfjs });
                const pages = cleanPdfPages(raw);
                entry = { pages, hash: hashText(pages.join('\n')) };
                if (raw.truncated) entry.cutPages = raw.truncated;
            } catch (e) {
                entry = { pages: [], error: String(e?.name || 'error') };
            }
            items[sig] = entry;
            changed = true;
        }
        if (!entry) stats.tooBig++;
        else if (entry.error) stats.failed++;
        else if (!entry.pages?.length) stats.empty++;
        if (entry?.cutPages) stats.cutPages += entry.cutPages;
        if (!entry?.pages?.length) continue;
        out.push({
            id: rec.id,
            parentType: String(rec.parentType || ''),
            parentId: rec.parentId,
            title: pdfTitle(rec),
            pages: entry.pages,
            hash: entry.hash || hashText(entry.pages.join('\n')),
        });
    }
    for (const sig of Object.keys(items))
        if (!live.has(sig)) {
            delete items[sig];
            changed = true;
        }
    if (changed && deps.save) {
        try {
            await deps.save('preferences', {
                id: PDF_TEXT_ID,
                version: 1,
                items,
                updatedAt: new Date().toISOString(),
            });
        } catch {
            /* кэш не сохранился — извлечём в следующий раз */
        }
    }
    return out;
}
