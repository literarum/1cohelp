'use strict';

import { MIME, downloadFile } from './files.js';

/**
 * Общее для выгрузок в PDF: индикатор, шрифты и сохранение файла. Вёрстка — js/features/pdf-*.js.
 */

let loadingOverlayManager = null;

export function setLoadingOverlayManager(manager) {
    loadingOverlayManager = manager;
}

/** Индикатор прогресса выгрузки; может быть null. */
export function getPdfExportProgress() {
    return loadingOverlayManager;
}

const fontFileCache = new Map();

/**
 * Байты шрифта из папки fonts/ (кириллица для pdf-lib). Кэшируется на сессию.
 * @param {string} filename имя файла в fonts/
 * @returns {Promise<ArrayBuffer|null>}
 */
export async function loadPdfFontFile(filename) {
    if (fontFileCache.has(filename)) return fontFileCache.get(filename);
    const FONT_FILENAME = filename;
    const candidates = [];
    if (typeof window !== 'undefined' && (document.baseURI || window.location.href)) {
        try {
            const base = document.baseURI || window.location.href;
            candidates.push(new URL('fonts/' + FONT_FILENAME, base).href);
        } catch {
            /* ignore */
        }
    }
    try {
        candidates.push(new URL('../../fonts/' + FONT_FILENAME, import.meta.url).href);
    } catch {
        /* ignore */
    }
    if (typeof window !== 'undefined' && window.location) {
        const base = window.location.origin + window.location.pathname.replace(/\/[^/]*$/, '');
        candidates.push(base + '/fonts/' + FONT_FILENAME);
        candidates.push(base + '/site/fonts/' + FONT_FILENAME);
    }
    for (const fontUrl of candidates) {
        try {
            const res = await fetch(fontUrl);
            if (!res.ok) continue;
            const buf = await res.arrayBuffer();
            if (buf && buf.byteLength > 0) {
                fontFileCache.set(filename, buf);
                return buf;
            }
        } catch {
            continue;
        }
    }
    console.error('[PDF Export] Ошибка загрузки шрифта: ни один URL не сработал.', candidates);
    return null;
}

/** Скачивание готового PDF. */
export function downloadPdfBytes(bytes, filename) {
    downloadFile(bytes, filename.endsWith('.pdf') ? filename : `${filename}.pdf`, MIME.pdf);
}
