/** @vitest-environment node */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { linkKey, renderBook, renderEntry } from './pdf-book.js';
import { PDF_FONTS, columnWidths } from './pdf-layout.js';
import { baseTypography, splitGlued } from './pdf-typography.js';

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
        for (const [k, file] of Object.entries(PDF_FONTS)) {
            const buf = readFileSync(resolve(root, 'fonts', file));
            fontBytes[k] = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        }
        engine = { PDFLib, fontkit, fontBytes };
    });

    const text = (t) => [{ type: 'paragraph', runs: [{ text: t }], align: 'left' }];
    const entry = (id, title, blocks = text('Текст')) => ({
        key: `bookmark:${id}`,
        title,
        meta: ['Папка: Инструкции'],
        tags: ['фнс'],
        load: async () => ({ blocks, pdfFiles: [] }),
    });
    const load = (bytes) => engine.PDFLib.PDFDocument.load(bytes);

    it('одна запись: метаданные, перенос на новые страницы, знаки вне шрифта', async () => {
        const blocks = Array.from({ length: 60 }, (_, i) =>
            text(`Абзац ${i} 😀 `.repeat(6)),
        ).flat();
        const bytes = await renderEntry({
            ...engine,
            entry: { ...entry(1, 'Тест экспорта', blocks), url: 'https://example.com/' },
        });
        const doc = await load(bytes);
        expect(doc.getPageCount()).toBeGreaterThan(1);
        expect(doc.getTitle()).toBe('Тест экспорта');
        expect(doc.getAuthor()).toBe('Copilot 1CO');
    }, 30000);

    it('книга из одного раздела: обложка, содержание и главы с новой страницы', async () => {
        const chapter = (title, ...entries) => ({ title, entries });
        const bytes = await renderBook({
            ...engine,
            book: {
                title: 'Закладки',
                parts: [
                    {
                        title: 'Закладки',
                        chapters: [
                            chapter('Инструкции', entry(1, 'Б'), entry(2, 'А')),
                            chapter('Без папки', entry(3, 'В')),
                        ],
                    },
                ],
            },
        });
        expect((await load(bytes)).getPageCount()).toBe(4);
    }, 30000);

    it('несколько разделов: титулы, дерево разделов, указатель; отмена не даёт файла', async () => {
        const many = Array.from({ length: 30 }, (_, i) => entry(i, `Запись ${i}`));
        const book = {
            title: 'База знаний',
            parts: [
                { title: 'Регламенты', chapters: [{ title: 'Общие', entries: many }] },
                {
                    title: 'Ссылки',
                    compact: true,
                    chapters: [
                        {
                            title: '',
                            table: {
                                rows: Array.from({ length: 120 }, (_, i) => ({
                                    header: i === 0,
                                    cells: [
                                        { runs: [{ text: `Строка ${i}` }] },
                                        { runs: [{ text: 'очень длинный текст '.repeat(20) }] },
                                    ],
                                })),
                            },
                        },
                    ],
                },
            ],
        };
        const doc = await load(await renderBook({ ...engine, book }));
        const { PDFName } = engine.PDFLib;
        expect(doc.catalog.get(PDFName.of('Outlines'))).toBeTruthy();
        expect(await renderBook({ ...engine, book, isCancelled: () => true })).toBeNull();
    }, 60000);

    it('строка таблицы выше страницы делится, а не уходит за край', async () => {
        const rows = [{ cells: [{ runs: [{ text: 'слово '.repeat(4000) }] }] }];
        const doc = await load(
            await renderEntry({ ...engine, entry: entry(1, 'Т', [{ type: 'table', rows }]) }),
        );
        expect(doc.getPageCount()).toBeGreaterThan(3);
    }, 60000);
});

describe('набор', () => {
    const words = (s) =>
        s
            .split(/( )/)
            .filter(Boolean)
            .map((t) => ({ text: t, space: t === ' ' }));
    const next = { text: 'помощью' };

    it('предлог уходит на новую строку вместе со словом, тире — вместе с предыдущим', () => {
        const cur = words('Проверьте это ещё раз с ');
        expect(splitGlued(cur, next).map((t) => t.text)).toEqual(['с', ' ']);
        expect(cur.map((t) => t.text).join('')).toBe('Проверьте это ещё раз ');
        expect(
            splitGlued(words('Это уже третье слово '), { text: '—' })
                .map((t) => t.text)
                .join(''),
        ).toBe('слово ');
    });

    it('обычный текст — 11 пт антиквой; рядом с заданным кеглем — 10 пт, с Arial — гротеском', () => {
        const p = (runs) => [{ type: 'paragraph', runs }];
        expect(baseTypography(p([{ text: 'а' }]))).toMatchObject({ size: 11, family: 'serif' });
        expect(baseTypography(p([{ text: 'а', pt: 14, font: 'sans' }]))).toMatchObject({
            size: 10,
            family: 'sans',
        });
    });

    it('ширины столбцов дают место длинному тексту и в сумме равны полосе', () => {
        const cell = (word, natural) => ({ word, natural, span: 1 });
        const w = columnWidths([[cell(30, 40), cell(60, 900)]], 2, 400);
        expect(Math.round(w[0] + w[1])).toBe(400);
        expect(w[1]).toBeGreaterThan(w[0] * 3);
    });

    it('ссылки на закладку и заметку ведут на одну запись', () => {
        expect(linkKey('#app/bookmark_note/-/5')).toBe(linkKey('#app/bookmark/-/5'));
        expect(linkKey('https://example.com')).toBe('');
    });
});
