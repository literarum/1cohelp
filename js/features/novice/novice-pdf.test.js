'use strict';

import { describe, it, expect } from 'vitest';
import {
    PDF_TEXT_ID,
    pdfSignature,
    pdfTitle,
    pageTextFromItems,
    cleanPdfPages,
    chunkPdfPages,
    ensurePdfTexts,
} from './novice-pdf.js';
import { buildKnowledge, advise } from './novice-knowledge.js';

/** Поддельный pdf.js: страницы — массивы строк. */
function fakePdfjs(docs) {
    let calls = 0;
    return {
        get calls() {
            return calls;
        },
        getDocument({ data }) {
            calls++;
            const key = new TextDecoder().decode(data);
            const pages = docs[key];
            if (!pages) return { promise: Promise.reject(new Error('InvalidPDFException')) };
            return {
                promise: Promise.resolve({
                    numPages: pages.length,
                    getPage: async (n) => ({
                        getTextContent: async () => ({
                            items: pages[n - 1].map((str, i) => ({
                                str,
                                hasEOL: false,
                                transform: [1, 0, 0, 1, 0, 800 - i * 14],
                            })),
                        }),
                    }),
                    destroy: async () => {},
                }),
            };
        },
    };
}

const blobOf = (key) => new Blob([key], { type: 'application/pdf' });

describe('текст прикреплённых PDF', () => {
    it('подпись и имя документа', () => {
        expect(pdfSignature({ id: 3, size: 10, uploadedAt: 'x' })).toBe('3:10:x');
        expect(pdfTitle({ name: 'Настройка_сети_для_1С.pdf' })).toBe('Настройка сети для 1С');
        expect(pdfTitle({ filename: 'Памятка', name: 'old.pdf' })).toBe('Памятка');
    });

    it('строки страницы собираются по координатам', () => {
        const t = pageTextFromItems([
            { str: 'Первая ', transform: [1, 0, 0, 1, 0, 700] },
            { str: 'строка', transform: [1, 0, 0, 1, 40, 700] },
            { str: 'Вторая строка', transform: [1, 0, 0, 1, 0, 686], hasEOL: true },
        ]);
        expect(t).toBe('Первая строка\nВторая строка\n');
    });

    it('колонтитулы, номера страниц и переносы слов убираются', () => {
        const page = (n, body) => `ООО «Пример» Инструкция\n${body}\nСтраница ${n} из 4\n${n}`;
        const pages = cleanPdfPages([
            page(1, 'Откройте раздел настрой-\nки и проверьте прокси.'),
            page(2, 'Укажите адрес сервера.'),
            page(3, 'Сохраните изменения.'),
            page(4, 'Перезапустите программу.'),
        ]);
        expect(pages[0]).toBe('Откройте раздел настройки и проверьте прокси.');
        expect(pages.join(' ')).not.toMatch(/ООО|Страница/);
    });

    it('фрагменты: абзацы страницы до ~900 знаков, номер страницы сохраняется', () => {
        const long = Array.from(
            { length: 40 },
            (_, i) => `Пункт настройки номер ${i} выполняется в разделе администрирования.`,
        ).join(' ');
        const parts = chunkPdfPages([
            'Настройка сети\nОткройте параметры\nпрокси-сервера в программе.',
            long,
        ]);
        expect(parts[0].page).toBe(1);
        expect(parts[0].text).toContain('прокси-сервера в программе');
        const second = parts.filter((p) => p.page === 2);
        expect(second.length).toBeGreaterThan(1);
        expect(second.every((p) => p.text.length <= 950)).toBe(true);
    });

    it('текст извлекается один раз и кэшируется; повреждённый файл не мешает остальным', async () => {
        const pdfjs = fakePdfjs({
            A: [['Настройка сетевых параметров', 'Укажите адрес прокси-сервера.']],
        });
        const stores = {
            pdfFiles: [
                {
                    id: 1,
                    parentType: 'bookmark',
                    parentId: 5,
                    name: 'Сеть.pdf',
                    size: 1,
                    blob: blobOf('A'),
                },
                {
                    id: 2,
                    parentType: 'bookmark',
                    parentId: 6,
                    name: 'Битый.pdf',
                    size: 1,
                    blob: blobOf('B'),
                },
            ],
        };
        const saved = {};
        const deps = {
            pdfjs,
            getAll: async (s) => stores[s] || [],
            getOne: async (s, k) => saved[`${s}:${k}`],
            save: async (s, v) => (saved[`${s}:${v.id}`] = v),
        };
        const first = await ensurePdfTexts(deps);
        expect(first).toHaveLength(1);
        expect(first[0].title).toBe('Сеть');
        expect(first[0].pages[0]).toContain('прокси-сервера');
        expect(Object.keys(saved[`preferences:${PDF_TEXT_ID}`].items)).toHaveLength(2);
        expect(pdfjs.calls).toBe(2);
        await ensurePdfTexts(deps);
        expect(pdfjs.calls).toBe(2);
        // Удалённый PDF уходит из кэша.
        stores.pdfFiles = stores.pdfFiles.slice(0, 1);
        await ensurePdfTexts(deps);
        expect(Object.keys(saved[`preferences:${PDF_TEXT_ID}`].items)).toHaveLength(1);
    });

    it('помощник находит нужный фрагмент PDF и ведёт на карточку с документом', async () => {
        const pdfjs = fakePdfjs({
            A: [
                ['Общие сведения о программе и порядке работы с ней.'],
                [
                    'Ошибка подключения к серверу при отправке отчета.',
                    'Проверьте настройки прокси-сервера и откройте порты 80 и 443 в брандмауэре.',
                ],
            ],
        });
        const stores = {
            bookmarks: [{ id: 5, title: 'Сетевые настройки', description: 'Инструкция по сети' }],
            pdfFiles: [
                {
                    id: 1,
                    parentType: 'bookmark',
                    parentId: 5,
                    name: 'Настройка сети.pdf',
                    size: 1,
                    blob: blobOf('A'),
                },
                // Тот же файл у второй закладки — фрагменты не дублируются.
                {
                    id: 2,
                    parentType: 'bookmark',
                    parentId: 7,
                    name: 'Копия.pdf',
                    size: 1,
                    blob: blobOf('A'),
                },
            ],
        };
        const k = await buildKnowledge({
            pdfjs,
            starter: false,
            getAll: async (s) => stores[s] || [],
            getOne: async () => undefined,
        });
        expect(k.counts.pdfDocs).toBe(1);
        const a = advise(k, {
            notes: 'клиент не может отправить отчет, ошибка подключения к серверу, прокси',
        });
        const pdf = a.materials.find((m) => m.kind === 'pdf');
        expect(pdf).toBeTruthy();
        expect(pdf.title).toBe('Настройка сети — стр. 2');
        expect(pdf.text).toContain('брандмауэре');
        expect(pdf.href).toMatch(/^#app\//);
        expect(pdf.source).toBe('Сетевые настройки');
    });
});
