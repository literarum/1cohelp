'use strict';

/**
 * Записи приложения → модель книги PDF (pdf-book.js). Здесь решается, что печатать и как это
 * называется; как это выглядит — в pdf-layout.js.
 */

import {
    getAllFromIndexedDB,
    getAllFromIndexWithKeyVariants,
    getFromIndexedDB,
} from '../db/indexeddb.js';
import { resolveAdditionalInfo } from '../components/step-additional-info.js';
import { getMainStepDisplayTitle, isNumbersOnlyStep } from '../components/main-algorithm.js';
import { exampleRichHtml, stepRichHtml } from '../components/step-description.js';
import { safeStepHtml } from '../components/step-rich-field.js';
import { ARCHIVE_FOLDER_ID, ARCHIVE_FOLDER_NAME, SEDO_CONFIG_KEY } from '../constants.js';
import { formatDateLong, formatDateTime } from '../utils/datetime.js';
import { formatExampleForTextarea, getSectionName } from '../utils/helpers.js';
import { htmlToLines } from '../utils/text.js';
import { bookmarkContentBlocks, referencedShotIds } from './bookmark-pdf-content.js';

const text = (v) => String(v ?? '').trim();
const byTitle = (a, b) =>
    text(a.title).localeCompare(text(b.title), 'ru', { numeric: true, sensitivity: 'base' });
const plural = (v) => (Array.isArray(v) ? v : []);
const datesOf = (r, [added, changed]) => {
    const a = formatDateLong(r.dateAdded || r.createdAt, '');
    const u = formatDateLong(r.dateUpdated || r.updatedAt, '');
    return [a && `${added} ${a}`, u && u !== a && `${changed} ${u}`].filter(Boolean);
};

const asBlob = (rec) => {
    const b = rec?.blob;
    if (b instanceof Blob) return b;
    return b instanceof ArrayBuffer || ArrayBuffer.isView(b)
        ? new Blob([b], { type: rec.type || 'image/png' })
        : null;
};

// ------------------------------------------------------------------ вложения

/** Прикреплённые PDF всех записей одним чтением: { 'bookmark:12' → [файл] }. */
export async function loadPdfMap() {
    const map = new Map();
    for (const rec of await getAllFromIndexedDB('pdfFiles').catch(() => [])) {
        const key = `${rec.parentType}:${rec.parentId}`;
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(rec);
    }
    return map;
}

async function loadShots(parentType, id) {
    const all = await getAllFromIndexWithKeyVariants('screenshots', 'parentId', id).catch(() => []);
    return plural(all).filter((s) => s?.parentType === parentType);
}

/** Текст записи с изображениями: размещённые в тексте — на местах, остальные — после текста. */
export function richContent(record, { screenshots = [], pdfFiles = [], empty } = {}) {
    const blocks = bookmarkContentBlocks(record);
    const byId = new Map(screenshots.filter((s) => s?.id != null).map((s) => [Number(s.id), s]));
    const placed = new Set(referencedShotIds(blocks).map(Number));
    return {
        blocks,
        loadBlob: async (id) => asBlob(byId.get(Number(id))),
        rest: [...byId.keys()].filter((id) => !placed.has(id)).sort((a, b) => a - b),
        pdfFiles,
        empty,
    };
}

// ------------------------------------------------------------------ записи

export function bookmarkEntry(bm, { folder = '', screenshots, pdfFiles } = {}) {
    return {
        key: `bookmark:${bm.id}`,
        title: text(bm.title) || 'Без названия',
        eyebrow: bm.url ? 'Закладка' : 'Заметка',
        meta: [folder && `Папка: ${folder}`, ...datesOf(bm, ['Добавлена', 'изменена'])].filter(
            Boolean,
        ),
        tags: plural(bm.tags),
        url: text(bm.url),
        load: async () =>
            richContent(bm, {
                screenshots: screenshots || (await loadShots('bookmark', bm.id)),
                pdfFiles,
                empty: bm.url ? 'Описание не заполнено.' : 'Текст заметки пуст.',
            }),
    };
}

export function reglamentEntry(r, { category = '', pdfFiles } = {}) {
    return {
        key: `reglament:${r.id}`,
        title: text(r.title) || 'Без названия',
        eyebrow: 'Регламент',
        meta: [category && `Категория: ${category}`, ...datesOf(r, ['Добавлен', 'изменён'])].filter(
            Boolean,
        ),
        load: async () =>
            richContent(
                { description: r.content, descriptionHtml: r.contentHtml },
                { screenshots: await loadShots('reglament', r.id), pdfFiles },
            ),
    };
}

const plainBlocks = (value) => bookmarkContentBlocks({ description: htmlToLines(String(value)) });

/** Пример из шага: строка или список с вводной фразой. */
function exampleBlocks(example) {
    if (example && typeof example === 'object' && example.type === 'list') {
        const items = plural(example.items).filter((i) => text(i));
        return [
            ...(text(example.intro) ? plainBlocks(example.intro) : []),
            ...(items.length
                ? [
                      {
                          type: 'list',
                          ordered: false,
                          items: items.map((i) => ({
                              runs: plainBlocks(i)[0]?.runs || [],
                              depth: 0,
                              marker: null,
                          })),
                      },
                  ]
                : []),
        ];
    }
    const value = formatExampleForTextarea(example);
    return value ? plainBlocks(value) : [];
}

function infoBlocks({ text: value, level, html }) {
    const rich = value && safeStepHtml(html);
    let blocks = [];
    if (rich) blocks = bookmarkContentBlocks({ descriptionHtml: rich });
    else if (value) blocks = plainBlocks(value);
    if (!blocks.length) return [];
    if (level === 'subtle') return blocks.map((b) => ({ ...b, tone: 'muted' }));
    const strong = level === 'strong';
    return [
        {
            type: 'callout',
            tone: strong ? 'warn' : 'info',
            label: strong ? 'Важно' : 'Дополнительно',
            blocks,
        },
    ];
}

function phoneBlocks(step) {
    const phones = plural(step.phoneNumbers).map(text).filter(Boolean);
    if (!phones.length) return [];
    const list = {
        type: 'list',
        ordered: false,
        items: phones.map((p) => ({ runs: [{ text: p }], depth: 0, marker: null })),
    };
    return isNumbersOnlyStep(step)
        ? [list]
        : [{ type: 'callout', tone: 'info', label: 'Телефоны', blocks: [list] }];
}

async function stepShots(algorithm, step, index, all) {
    const ids = plural(step.screenshotIds);
    if (ids.length) {
        const found = await Promise.all(
            ids.map((id) => getFromIndexedDB('screenshots', id).catch(() => null)),
        );
        if (found.some(Boolean)) return found.filter(Boolean);
    }
    return all.filter((s) => s.stepIndex === index);
}

/** Алгоритм: описание и пронумерованные шаги; группы главного алгоритма — подзаголовки. */
export function algorithmEntry(algorithm, section, { pdfFiles } = {}) {
    const main = section === 'main';
    return {
        key: main ? 'main' : `algorithm:${algorithm.id}`,
        title: text(algorithm.title) || 'Без названия',
        eyebrow: main ? 'Главный алгоритм' : 'Алгоритм',
        meta: main
            ? []
            : [
                  `Раздел: ${getSectionName(section)}`,
                  ...datesOf(algorithm, ['Добавлен', 'изменён']),
              ],
        async load() {
            const shots = new Map();
            const all = algorithm.id != null ? await loadShots('algorithm', algorithm.id) : [];
            const groups = new Map(plural(algorithm.groups).map((g) => [g.id, g]));
            const blocks = text(algorithm.description) ? plainBlocks(algorithm.description) : [];
            const steps = plural(algorithm.steps).filter(Boolean);
            let group = null;
            for (const [i, step] of steps.entries()) {
                const own = groups.get(step.groupId) || null;
                if (own !== group && own)
                    blocks.push({
                        type: 'heading',
                        level: 1,
                        runs: [{ text: text(own.title || own.name) || 'Группа' }],
                    });
                group = own;
                const info = resolveAdditionalInfo(step);
                const html = stepRichHtml(step);
                const numbers = main && isNumbersOnlyStep(step);
                const inner = infoBlocks(info.top);
                if (!numbers) {
                    if (html) inner.push(...bookmarkContentBlocks({ descriptionHtml: html }));
                    else if (step.description)
                        inner.push(...plainBlocks(formatExampleForTextarea(step.description)));
                    const richExample = exampleRichHtml(step);
                    const example = richExample
                        ? bookmarkContentBlocks({ descriptionHtml: richExample })
                        : exampleBlocks(step.example);
                    if (example.length)
                        inner.push({
                            type: 'callout',
                            tone: 'example',
                            label: 'Пример',
                            blocks: example,
                        });
                }
                inner.push(...phoneBlocks(step));
                const placed = new Set(referencedShotIds(inner).map(Number));
                for (const shot of await stepShots(algorithm, step, i, all)) {
                    shots.set(Number(shot.id), shot);
                    if (placed.has(Number(shot.id))) continue;
                    inner.push({
                        type: 'figures',
                        items: [
                            {
                                shot: Number(shot.id),
                                align: 'left',
                                width: 100,
                                frame: '',
                                flip: '',
                            },
                        ],
                    });
                }
                inner.push(...infoBlocks(info.bottom));
                blocks.push({
                    type: 'step',
                    number: i + 1,
                    title: main
                        ? getMainStepDisplayTitle(step, i)
                        : text(step.title) || `Шаг ${i + 1}`,
                    blocks: inner,
                    last: i === steps.length - 1,
                });
            }
            return {
                blocks,
                loadBlob: async (id) => asBlob(shots.get(Number(id))),
                pdfFiles,
                empty: 'Шаги не заполнены.',
            };
        },
    };
}

/** Учебник: модули — заголовки, содержание — текст редактора. */
function trackEntry(track) {
    return {
        title: text(track.title) || 'Учебник',
        eyebrow: 'Учебник',
        meta: [text(track.subtitle)].filter(Boolean),
        load: async () => ({
            blocks: plural(track.steps).flatMap((s) => [
                { type: 'heading', level: 1, runs: [{ text: text(s.title) || 'Модуль' }] },
                ...bookmarkContentBlocks({ descriptionHtml: s.bodyHtml }),
            ]),
        }),
    };
}

// ------------------------------------------------------------------ разделы книги

const head = (...cells) => ({
    header: true,
    cells: cells.map((c) => ({ runs: [{ text: c }] })),
});
const cell = (value, style = {}) => ({
    runs: text(value) ? [{ text: text(value), ...style }] : [],
});
const urlOf = (v) => (/^(https?:|mailto:)/i.test(text(v)) ? text(v) : undefined);

/** Закладки по папкам: папки по алфавиту, «Без папки» и архив — в конце. */
export async function bookmarkChapters(bookmarks, folders, pdfs) {
    const names = new Map(folders.map((f) => [String(f.id), text(f.name)]));
    names.set(String(ARCHIVE_FOLDER_ID), ARCHIVE_FOLDER_NAME);
    const groups = new Map();
    for (const bm of bookmarks.filter(Boolean)) {
        const id = bm.folder == null || bm.folder === '' ? '' : String(bm.folder);
        const name = id ? names.get(id) || id : 'Без папки';
        if (!groups.has(name))
            groups.set(name, { last: id === String(ARCHIVE_FOLDER_ID) ? 2 : id ? 0 : 1, list: [] });
        groups.get(name).list.push(bm);
    }
    return [...groups]
        .sort(([a, x], [b, y]) => x.last - y.last || a.localeCompare(b, 'ru', { numeric: true }))
        .map(([title, { list }]) => ({
            title,
            kind: 'Папка',
            entries: list
                .sort(byTitle)
                .map((bm) => bookmarkEntry(bm, { pdfFiles: pdfs.get(`bookmark:${bm.id}`) })),
        }));
}

/** Алгоритмы раздела. */
export function algorithmChapter(section, list, pdfs) {
    return {
        title: getSectionName(section),
        kind: 'Раздел',
        entries: plural(list)
            .filter(Boolean)
            .map((a) => algorithmEntry(a, section, { pdfFiles: pdfs.get(`algorithm:${a.id}`) })),
    };
}

/**
 * Что можно включить в книгу. База клиентов, анализ обращений и чёрный список сюда не входят
 * намеренно: это данные о людях и организациях, а не справочник.
 */
export const BOOK_SECTIONS = Object.freeze([
    { id: 'main', title: 'Главный алгоритм', icon: 'fa-house', on: true },
    { id: 'algorithms', title: 'Алгоритмы', icon: 'fa-diagram-project', on: true },
    { id: 'reglaments', title: 'Регламенты', icon: 'fa-file-lines', on: true },
    { id: 'bookmarks', title: 'Закладки', icon: 'fa-bookmark', on: true },
    { id: 'links', title: 'Ссылки 1С', icon: 'fa-link', on: true },
    { id: 'extLinks', title: 'Внешние ресурсы', icon: 'fa-globe', on: true },
    { id: 'sedo', title: 'Типы сообщений СЭДО', icon: 'fa-comments', on: true },
    { id: 'training', title: 'Свои учебники', icon: 'fa-graduation-cap', on: true },
    { id: 'reminders', title: 'Напоминания', icon: 'fa-bell', on: false },
]);

const read = (store) => getAllFromIndexedDB(store).then(plural, () => []);

const BUILDERS = {
    async main({ algorithms, pdfs }) {
        const main = algorithms?.main;
        if (!main?.steps?.length) return null;
        return {
            about: 'Порядок разговора с клиентом: от приветствия до решения.',
            compact: true,
            chapters: [
                {
                    title: '',
                    entries: [
                        algorithmEntry(main, 'main', { pdfFiles: pdfs.get('algorithm:main') }),
                    ],
                },
            ],
        };
    },
    async algorithms({ algorithms, pdfs }) {
        return {
            about: 'Пошаговые решения по разделам. Номер шага — в кружке, важные замечания отмечены цветной чертой.',
            chapters: Object.keys(algorithms || {})
                .filter((k) => k !== 'main')
                .map((k) => algorithmChapter(k, algorithms[k], pdfs)),
        };
    },
    async reglaments({ categories, pdfs }) {
        const list = await read('reglaments');
        const known = Object.keys(categories || {});
        const ids = [...new Set([...known, ...list.map((r) => r.category || '')])];
        return {
            about: 'Правила работы и порядок действий по категориям.',
            chapters: ids.map((id) => {
                const title = categories?.[id]?.title || id || 'Без категории';
                return {
                    title,
                    kind: 'Категория',
                    entries: list
                        .filter((r) => (r.category || '') === id)
                        .sort(byTitle)
                        .map((r) =>
                            reglamentEntry(r, {
                                category: title,
                                pdfFiles: pdfs.get(`reglament:${r.id}`),
                            }),
                        ),
                };
            }),
        };
    },
    async bookmarks({ pdfs }) {
        const [list, folders] = await Promise.all([read('bookmarks'), read('bookmarkFolders')]);
        return {
            about: 'Полезные страницы и заметки, разложенные по папкам.',
            chapters: await bookmarkChapters(list, folders, pdfs),
        };
    },
    async links() {
        const list = (await read('links')).sort(byTitle);
        return {
            about: 'Навигационные ссылки 1С: скопируйте адрес и вставьте его в «Перейти по ссылке» (Shift+F11).',
            compact: true,
            chapters: [
                {
                    title: '',
                    table: {
                        widths: [0.3, 0.44, 0.26],
                        rows: list.length
                            ? [
                                  head('Название', 'Адрес', 'Описание'),
                                  ...list.map((l) => ({
                                      cells: [
                                          cell(l.title, { bold: true }),
                                          cell(l.link, { font: 'mono', pt: 8.5 }),
                                          cell(l.description),
                                      ],
                                  })),
                              ]
                            : [],
                    },
                },
            ],
        };
    },
    async extLinks() {
        const [list, cats] = await Promise.all([read('extLinks'), read('extLinkCategories')]);
        const names = new Map(cats.map((c) => [String(c.id), text(c.name)]));
        const groups = new Map();
        for (const l of list.sort(byTitle)) {
            const name = names.get(String(l.category)) || 'Без категории';
            if (!groups.has(name)) groups.set(name, []);
            groups.get(name).push(l);
        }
        return {
            about: 'Сайты и сервисы. Адреса в файле нажимаются.',
            compact: true,
            chapters: [...groups]
                .sort(
                    ([a], [b]) =>
                        (a === 'Без категории') - (b === 'Без категории') ||
                        a.localeCompare(b, 'ru'),
                )
                .map(([title, items]) => ({
                    title,
                    kind: 'Категория',
                    table: {
                        widths: [0.32, 0.38, 0.3],
                        rows: [
                            head('Название', 'Адрес', 'Описание'),
                            ...items.map((l) => ({
                                cells: [
                                    cell(l.title, { bold: true }),
                                    cell(l.url, { href: urlOf(l.url), pt: 8.5 }),
                                    cell(l.description),
                                ],
                            })),
                        ],
                    },
                })),
        };
    },
    async sedo() {
        const [saved, { DEFAULT_SEDO_DATA }] = await Promise.all([
            getFromIndexedDB('preferences', SEDO_CONFIG_KEY).catch(() => null),
            import('./sedo.js'),
        ]);
        const data = plural(saved?.tables).length ? saved : DEFAULT_SEDO_DATA;
        return {
            about: 'Коды сообщений социального электронного документооборота и где увидеть их в 1С.',
            compact: true,
            chapters: plural(data.tables).map((t) => {
                const fields = t.fields || Object.keys(t.items?.[0] || {});
                return {
                    title: text(t.title) || 'Таблица',
                    kind: 'Таблица',
                    table: {
                        rows: [
                            ...(t.columns?.length ? [head(...t.columns)] : []),
                            ...plural(t.items).map((it) => ({
                                cells: fields.map((f, i) => cell(it[f], i ? {} : { bold: true })),
                            })),
                        ],
                    },
                };
            }),
        };
    },
    async training() {
        const tracks = (await read('trainingUserCurriculum')).filter((t) => t && !t.archivedAt);
        return {
            about: 'Учебники, созданные в разделе «Обучение».',
            chapters: [{ title: '', entries: tracks.map(trackEntry) }],
        };
    },
    async reminders() {
        const list = (await read('reminders'))
            .filter((r) => r?.status === 'pending')
            .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
        return {
            about: 'Предстоящие напоминания на день выгрузки.',
            compact: true,
            chapters: [
                {
                    title: '',
                    table: {
                        widths: [0.26, 0.38, 0.36],
                        rows: list.length
                            ? [
                                  head('Когда', 'Что', 'Заметка'),
                                  ...list.map((r) => ({
                                      cells: [
                                          cell(formatDateTime(r.dueAt)),
                                          cell(r.title, { bold: true }),
                                          cell(r.note),
                                      ],
                                  })),
                              ]
                            : [],
                    },
                },
            ],
        };
    },
};

const filled = (ch) => ch.entries?.length || ch.table?.rows.some((r) => !r.header);

/**
 * Разделы книги из базы; пустые разделы и главы пропускаются.
 * @param {string[]} ids
 * @param {{ algorithms: object, categories: object }} app
 */
export async function buildParts(ids, app) {
    const ctx = { ...app, pdfs: await loadPdfMap() };
    const parts = [];
    for (const s of BOOK_SECTIONS) {
        if (!ids.includes(s.id)) continue;
        const part = await BUILDERS[s.id](ctx);
        const chapters = (part?.chapters || []).filter(filled);
        if (chapters.length) parts.push({ id: s.id, title: s.title, ...part, chapters });
    }
    return parts;
}
