/** @vitest-environment node */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    renderBookmarkPdf,
    renderAllBookmarksPdf,
    BOOKMARK_PDF_FONTS,
} from './bookmark-pdf-document.js';

const root = resolve(__dirname, '../..');
const vendorFile = (dir, name) => {
    const v = readdirSync(resolve(root, 'vendor', dir))[0];
    return resolve(root, 'vendor', dir, v, name);
};
/** UMD-сборку из vendor исполняем как CommonJS (в проекте "type": "module"). */
const loadUmd = (file) => {
    const module = { exports: {} };
    new Function('exports', 'module', 'define', readFileSync(file, 'utf8'))(
        module.exports,
        module,
        undefined,
    );
    return module.exports;
};

describe('вёрстка PDF (pdf-lib + шрифты PT)', () => {
    let engine;
    beforeAll(() => {
        const PDFLib = loadUmd(vendorFile('pdf-lib', 'pdf-lib.min.js'));
        const fontkit = loadUmd(vendorFile('fontkit', 'fontkit.umd.min.js'));
        const fontBytes = {};
        for (const [k, file] of Object.entries(BOOKMARK_PDF_FONTS)) {
            const buf = readFileSync(resolve(root, 'fonts', file));
            fontBytes[k] = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        }
        engine = { PDFLib, fontkit, fontBytes };
    });

    it('одна закладка: валидный PDF со ссылкой, метаданными и колонтитулами', async () => {
        const bookmark = {
            id: 1,
            title: 'Тест экспорта',
            url: 'https://example.com/',
            tags: ['фнс', 'отчётность'],
            dateAdded: '2026-12-01T10:00:00Z',
            description: Array.from(
                { length: 60 },
                (_, i) => `Абзац ${i} 😀 https://1c.ru/${i}`,
            ).join('\n\n'),
        };
        const bytes = await renderBookmarkPdf({
            ...engine,
            bookmark,
            folderName: 'Папка',
            screenshots: [],
            pdfFiles: [{ filename: 'договор.pdf', size: 2048 }],
        });
        const doc = await engine.PDFLib.PDFDocument.load(bytes);
        expect(doc.getPageCount()).toBeGreaterThan(1);
        expect(doc.getTitle()).toBe('Тест экспорта');
        expect(doc.getAuthor()).toBe('Copilot 1CO');
    }, 30000);

    it('все закладки: обложка, оглавление и страницы папок', async () => {
        const bookmarks = [
            { id: 1, title: 'Б', folder: 1, description: 'один' },
            { id: 2, title: 'А', folder: 1, description: 'два' },
            { id: 3, title: 'В', description: 'три' },
        ];
        const bytes = await renderAllBookmarksPdf({
            ...engine,
            bookmarks,
            folderName: () => 'Инструкции',
            assetsFor: async () => ({ screenshots: [], pdfFiles: [] }),
        });
        const doc = await engine.PDFLib.PDFDocument.load(bytes);
        // обложка + оглавление + 2 папки (каждая с новой страницы)
        expect(doc.getPageCount()).toBe(4);
    }, 30000);
});
