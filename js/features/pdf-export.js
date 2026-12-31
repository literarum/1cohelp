'use strict';

/**
 * Выгрузки в PDF — одна точка входа: запись, раздел, все закладки, книга из всей базы.
 * Вёрстка и шрифты подгружаются при первой выгрузке.
 */

import { getAllFromIndexedDB, getFromIndexedDB } from '../db/indexeddb.js';
import { downloadPdfBytes, getPdfExportProgress, loadPdfFontFile } from '../services/export.js';
import { getSectionName } from '../utils/helpers.js';

let deps = {
    getAlgorithms: () => ({}),
    getCategories: () => ({}),
    showNotification: () => {},
};
let busy = false;

const fileName = (kind, name) => {
    const base = String(name || '')
        .replace(/[\\/:*?"<>|\s]+/g, ' ')
        .trim()
        .slice(0, 110);
    return base ? `${kind} — ${base}` : kind;
};

async function loadEngine() {
    await window.VendorLoader?.ensureVendor?.(['pdf-lib', 'fontkit']);
    const { PDFLib, fontkit } = window;
    if (!PDFLib || !fontkit) throw new Error('не загрузилась библиотека PDF');
    const { PDF_FONTS } = await import('./pdf-layout.js');
    const loaded = await Promise.all(
        Object.entries(PDF_FONTS).map(async ([k, file]) => [k, await loadPdfFontFile(file)]),
    );
    const fontBytes = Object.fromEntries(loaded.filter(([, b]) => b?.byteLength > 1000));
    if (!fontBytes.serif) throw new Error('не загрузились шрифты');
    return { PDFLib, fontkit, fontBytes };
}

/**
 * Выполнить выгрузку. progress — свой индикатор (окно книги); без него — общий экран загрузки.
 * @param {string} name имя файла
 * @param {(engine: object, step: (done: number, total: number) => void) => Promise<Uint8Array|null>} render
 * @param {{progress?: (part: number, text: string) => void}} [opts]
 * @returns {Promise<boolean>} файл сохранён
 */
async function run(name, render, { progress } = {}) {
    if (busy) {
        deps.showNotification('Выгрузка в PDF уже идёт.', 'warning');
        return false;
    }
    busy = true;
    const screen = progress ? null : getPdfExportProgress();
    const show =
        progress || ((part, text) => screen?.updateProgress?.(Math.round(part * 100), text));
    try {
        screen?.createAndShow?.();
        show(0.03, 'Готовим шрифты…');
        const engine = await loadEngine();
        show(0.08, 'Верстаем страницы…');
        const bytes = await render(engine, (done, total) =>
            show(0.08 + (0.86 * done) / Math.max(1, total), `Записи: ${done} из ${total}`),
        );
        if (!bytes) return false;
        show(0.98, 'Сохраняем файл…');
        downloadPdfBytes(bytes, `${name}.pdf`);
        deps.showNotification('PDF сохранён в папку загрузок.', 'success');
        return true;
    } catch (e) {
        console.error('[pdf-export] выгрузка не удалась:', e);
        deps.showNotification(`PDF не создан: ${e?.message || e}`, 'error', 9000);
        return false;
    } finally {
        busy = false;
        show(1, '');
        await screen?.hideAndDestroy?.();
    }
}

const exportEntry = (name, makeEntry) =>
    run(name, async (engine) => {
        const [{ renderEntry }, sources] = await Promise.all([
            import('./pdf-book.js'),
            import('./pdf-sources.js'),
        ]);
        const pdfs = await sources.loadPdfMap();
        return renderEntry({ ...engine, entry: await makeEntry(sources, pdfs) });
    });

export async function exportBookmarkPdf(id) {
    const bm = await getFromIndexedDB('bookmarks', Number(id));
    if (!bm) {
        deps.showNotification('Закладка не найдена: возможно, её удалили.', 'error');
        return false;
    }
    return exportEntry(fileName('Закладка', bm.title), async (sources, pdfs) => {
        const folders = await getAllFromIndexedDB('bookmarkFolders').catch(() => []);
        const [chapter] = await sources.bookmarkChapters([bm], folders || [], pdfs);
        return sources.bookmarkEntry(bm, {
            folder: chapter.title === 'Без папки' ? '' : chapter.title,
            pdfFiles: pdfs.get(`bookmark:${bm.id}`),
        });
    });
}

export const exportReglamentPdf = (reglament) =>
    exportEntry(fileName('Регламент', reglament.title), (sources, pdfs) =>
        sources.reglamentEntry(reglament, {
            category: deps.getCategories()?.[reglament.category]?.title || '',
            pdfFiles: pdfs.get(`reglament:${reglament.id}`),
        }),
    );

export const exportAlgorithmPdf = (algorithm, section) =>
    exportEntry(fileName('Алгоритм', algorithm.title), (sources, pdfs) =>
        sources.algorithmEntry(algorithm, section, {
            pdfFiles: pdfs.get(`algorithm:${algorithm.id}`),
        }),
    );

export const exportMainAlgorithmPdf = () =>
    exportAlgorithmPdf(deps.getAlgorithms()?.main || { title: 'Главный алгоритм' }, 'main');

/** Книга из заданных разделов. */
async function exportBook(name, book, opts = {}) {
    return run(
        name,
        async (engine, onProgress) => {
            const [{ renderBook }, sources] = await Promise.all([
                import('./pdf-book.js'),
                import('./pdf-sources.js'),
            ]);
            return renderBook({ ...engine, ...opts, onProgress, book: await book(sources) });
        },
        opts,
    );
}

export function exportAlgorithmSectionPdf(section) {
    const list = deps.getAlgorithms()?.[section];
    if (!list?.length) {
        deps.showNotification('В этом разделе пока нет алгоритмов.', 'warning');
        return Promise.resolve(false);
    }
    const name = getSectionName(section);
    return exportBook(fileName('Алгоритмы', name), async (sources) => ({
        title: 'Алгоритмы',
        subtitle: name,
        parts: [
            {
                title: name,
                chapters: [sources.algorithmChapter(section, list, await sources.loadPdfMap())],
            },
        ],
    }));
}

export function exportAllBookmarksPdf() {
    return exportBook('Закладки', async (sources) => {
        const [list, folders, pdfs] = await Promise.all([
            getAllFromIndexedDB('bookmarks'),
            getAllFromIndexedDB('bookmarkFolders'),
            sources.loadPdfMap(),
        ]);
        return {
            title: 'Закладки',
            subtitle: 'Страницы и заметки по папкам',
            parts: [
                {
                    title: 'Закладки',
                    chapters: await sources.bookmarkChapters(list || [], folders || [], pdfs),
                },
            ],
        };
    });
}

/**
 * Вся база одной книгой.
 * @param {string[]} sections id разделов из BOOK_SECTIONS
 * @param {{withFiles?: boolean, progress?: (part: number, text: string) => void,
 *   isCancelled?: () => boolean}} [opts]
 */
export function exportBookPdf(sections, opts = {}) {
    return exportBook(
        'База знаний',
        async (sources) => ({
            title: 'База знаний',
            subtitle: 'Алгоритмы, регламенты, закладки и справочники',
            parts: await sources.buildParts(sections, {
                algorithms: deps.getAlgorithms(),
                categories: deps.getCategories(),
            }),
        }),
        opts,
    );
}

export async function openPdfBook() {
    const { openPdfBookDialog } = await import('./pdf-book-dialog.js');
    return openPdfBookDialog();
}

export function initPdfExport(overrides) {
    deps = { ...deps, ...overrides };
    window.openPdfBook = openPdfBook;
    document.querySelectorAll('[data-algorithm-export]').forEach((button) => {
        button.addEventListener('click', () =>
            exportAlgorithmSectionPdf(button.dataset.algorithmExport.replace(/Algorithms$/, '')),
        );
    });
    document.getElementById('openPdfBookBtn')?.addEventListener('click', openPdfBook);
}
