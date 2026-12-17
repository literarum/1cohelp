import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { IDBFactory, IDBRequest } from 'fake-indexeddb';
import { Blob as NodeBlob } from 'node:buffer';
import { State } from '../app/state.js';
import { storeConfigs } from '../db/stores.js';
import { getAllFromIndexedDB, saveToIndexedDB } from '../db/indexeddb.js';
import {
    analyzeMergeData,
    buildMergePlan,
    applyMergePlan,
    conflictPairKey,
    relinkInlineShots,
    setDbMergeDependencies,
} from './db-merge.js';

// Только вымышленные данные: проверяем, что слияние ничего не теряет и не путает.
const payload = (data) => JSON.stringify({ schemaVersion: '1.7', data });
const b64 = (text) => Buffer.from(text).toString('base64');
const merge = async (data, stores, resolutions = {}) => {
    const analysis = await analyzeMergeData(payload(data), { stores });
    const plan = buildMergePlan(analysis, resolutions);
    await applyMergePlan(plan);
    return { analysis, plan };
};

describe('слияние без потерь на одноразовой IndexedDB', () => {
    beforeEach(async () => {
        vi.stubGlobal('Blob', NodeBlob);
        vi.stubGlobal('IDBRequest', IDBRequest);
        for (const method of ['log', 'warn', 'error'])
            vi.spyOn(console, method).mockImplementation(() => {});
        const factory = new IDBFactory();
        State.db = await new Promise((resolve, reject) => {
            const request = factory.open('merge-no-loss', 1);
            request.onupgradeneeded = () => {
                for (const config of storeConfigs) {
                    const store = request.result.createObjectStore(config.name, config.options);
                    for (const index of config.indexes || [])
                        store.createIndex(index.name, index.keyPath, index.options);
                }
            };
            request.onerror = () => reject(request.error);
            request.onsuccess = () => resolve(request.result);
        });
        setDbMergeDependencies({
            storeConfigs,
            showNotification: vi.fn(),
            loadFromIndexedDB: vi.fn(),
            buildInitialSearchIndex: vi.fn(),
        });
    });
    afterEach(() => {
        State.db?.close();
        State.db = null;
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('две разные записи с одинаковым названием в файле переносятся обе', async () => {
        const { analysis } = await merge(
            {
                reglaments: [
                    { id: 1, title: 'Порядок работы', category: 'alpha', content: 'Первый текст' },
                    { id: 2, title: 'Порядок работы', category: 'alpha', content: 'Второй текст' },
                ],
            },
            ['reglaments'],
        );
        expect(analysis.storeDiffs[0].importOnly).toHaveLength(2);
        const saved = await getAllFromIndexedDB('reglaments');
        expect(saved.map((r) => r.content).sort()).toEqual(['Второй текст', 'Первый текст']);
    });

    it('регламенты с одним названием в разных категориях — разные записи', async () => {
        await saveToIndexedDB('reglaments', {
            id: 1,
            title: 'Сроки',
            category: 'alpha',
            content: 'A',
        });
        const { analysis } = await merge(
            { reglaments: [{ id: 1, title: 'Сроки', category: 'beta', content: 'B' }] },
            ['reglaments'],
            { perStorePolicy: { reglaments: 'keepLocal' } },
        );
        expect(analysis.storeDiffs[0].conflicts).toHaveLength(0);
        expect((await getAllFromIndexedDB('reglaments')).map((r) => r.category).sort()).toEqual([
            'alpha',
            'beta',
        ]);
    });

    it('id папок из разных баз не смешиваются', async () => {
        await saveToIndexedDB('bookmarkFolders', { id: 1, name: 'Работа' });
        await saveToIndexedDB('bookmarks', {
            id: 1,
            title: 'Портал',
            url: 'https://portal.test',
            folder: 1,
        });
        const { analysis } = await merge(
            {
                bookmarkFolders: [{ id: 1, name: 'Личное' }],
                bookmarks: [{ id: 1, title: 'Портал', url: 'https://portal.test', folder: 1 }],
            },
            ['bookmarkFolders', 'bookmarks'],
        );
        const diff = analysis.storeDiffs.find((d) => d.storeName === 'bookmarks');
        expect(diff.importOnly).toHaveLength(1);
        const folders = await getAllFromIndexedDB('bookmarkFolders');
        const personal = folders.find((f) => f.name === 'Личное');
        const bookmarks = await getAllFromIndexedDB('bookmarks');
        expect(bookmarks.map((b) => b.folder).sort()).toEqual([1, personal.id].sort());
    });

    it('записи с автоматическими номерами сравниваются по содержимому, а не по номеру', async () => {
        await saveToIndexedDB('appealArchive', { id: 1, text: 'Наше обращение' });
        const { analysis } = await merge(
            {
                appealArchive: [
                    { id: 1, text: 'Обращение коллеги' },
                    { id: 2, text: 'Наше обращение' },
                ],
            },
            ['appealArchive'],
            {
                perStorePolicy: { appealArchive: 'keepLocal' },
            },
        );
        const diff = analysis.storeDiffs[0];
        expect(diff.conflicts).toHaveLength(0);
        expect(diff.identical).toHaveLength(1);
        expect((await getAllFromIndexedDB('appealArchive')).map((r) => r.text).sort()).toEqual([
            'Наше обращение',
            'Обращение коллеги',
        ]);
    });

    it('снимки новой закладки привязываются к ней, а не к чужой записи с тем же номером', async () => {
        await saveToIndexedDB('bookmarks', {
            id: 5,
            title: 'Наша',
            url: 'https://ours.test',
            screenshotIds: [7],
        });
        await saveToIndexedDB('screenshots', {
            id: 7,
            parentType: 'bookmark',
            parentId: '5',
            blob: new NodeBlob(['наш'], { type: 'image/png' }),
        });
        await merge(
            {
                bookmarks: [
                    {
                        id: 5,
                        title: 'Из файла',
                        url: 'https://theirs.test',
                        screenshotIds: [7, 99],
                        descriptionHtml:
                            '<p>Текст</p><figure class="x" data-shot="7"><img alt=""></figure><figure data-shot="99"><img alt=""></figure>',
                    },
                ],
                screenshots: [
                    {
                        id: 7,
                        parentType: 'bookmark',
                        parentId: '5',
                        blob: { base64: b64('их'), type: 'image/png' },
                    },
                ],
            },
            ['bookmarks', 'screenshots'],
        );
        const ours = (await getAllFromIndexedDB('bookmarks')).find((b) => b.title === 'Наша');
        const theirs = (await getAllFromIndexedDB('bookmarks')).find((b) => b.title === 'Из файла');
        expect(ours.screenshotIds).toEqual([7]);
        const shots = await getAllFromIndexedDB('screenshots');
        expect(shots).toHaveLength(2);
        const newShot = shots.find((s) => s.id !== 7);
        expect(String(newShot.parentId)).toBe(String(theirs.id));
        expect(await newShot.blob.text()).toBe('их');
        // Снимка 99 нет ни в файле, ни у вас — ссылка на него убирается, а не ведёт к чужой картинке.
        expect(theirs.screenshotIds).toEqual([newShot.id]);
        expect(theirs.descriptionHtml).toContain(`data-shot="${newShot.id}"`);
        expect(theirs.descriptionHtml).not.toContain('data-shot="99"');
    });

    it('избранное из файла не путается с вашим избранным по совпавшему номеру', async () => {
        await saveToIndexedDB('bookmarks', { id: 5, title: 'Наша', url: 'https://ours.test' });
        await saveToIndexedDB('favorites', {
            id: 1,
            itemType: 'bookmark',
            originalItemId: '5',
            title: 'Наша',
        });
        const { analysis } = await merge(
            {
                bookmarks: [{ id: 5, title: 'Из файла', url: 'https://theirs.test' }],
                favorites: [
                    { id: 1, itemType: 'bookmark', originalItemId: '5', title: 'Из файла' },
                ],
            },
            ['bookmarks', 'favorites'],
        );
        expect(
            analysis.storeDiffs.find((d) => d.storeName === 'favorites').importOnly,
        ).toHaveLength(1);
        const theirs = (await getAllFromIndexedDB('bookmarks')).find((b) => b.title === 'Из файла');
        const favs = await getAllFromIndexedDB('favorites');
        expect(favs.map((f) => f.originalItemId).sort()).toEqual(['5', String(theirs.id)].sort());
    });

    it('вложение к записи из невыбранного раздела не пишется к чужому id, а показывается в предупреждениях', async () => {
        await saveToIndexedDB('bookmarks', {
            id: 3,
            title: 'Чужой номер',
            url: 'https://local.test',
        });
        const { analysis } = await merge(
            {
                bookmarks: [{ id: 3, title: 'Закладка из файла', url: 'https://file.test' }],
                pdfFiles: [
                    {
                        id: 1,
                        parentType: 'bookmark',
                        parentId: '3',
                        filename: 'doc.pdf',
                        blob: { base64: b64('pdf'), type: 'application/pdf' },
                    },
                ],
            },
            ['pdfFiles'],
        );
        expect(analysis.skipped).toHaveLength(1);
        expect(analysis.notes.some((n) => n.scope === 'bookmarks')).toBe(true);
        expect(await getAllFromIndexedDB('pdfFiles')).toEqual([]);
    });

    it('вложение к записи, которая уже есть у вас, привязывается к вашей записи', async () => {
        await saveToIndexedDB('bookmarks', { id: 40, title: 'Общая', url: 'https://shared.test' });
        await merge(
            {
                bookmarks: [{ id: 3, title: 'Общая', url: 'https://shared.test' }],
                pdfFiles: [
                    {
                        id: 1,
                        parentType: 'bookmark',
                        parentId: '3',
                        filename: 'doc.pdf',
                        blob: { base64: b64('pdf'), type: 'application/pdf' },
                    },
                ],
            },
            ['pdfFiles'],
        );
        const [pdf] = await getAllFromIndexedDB('pdfFiles');
        expect(pdf).toMatchObject({ parentId: '40', parentKey: 'bookmark:40' });
    });

    it('«Обе» для алгоритмов сохраняет главный алгоритм из файла копией, а выбор в строке учитывается', async () => {
        await saveToIndexedDB('algorithms', {
            section: 'all',
            data: {
                main: { id: 'main', title: 'Главный', steps: [{ title: 'Наш шаг' }] },
                program: [],
            },
        });
        const data = {
            algorithms: [
                {
                    section: 'all',
                    data: {
                        main: { id: 'main', title: 'Главный', steps: [{ title: 'Шаг коллеги' }] },
                        program: [],
                    },
                },
            ],
        };
        const analysis = await analyzeMergeData(payload(data), { stores: ['algorithms'] });
        const [conflict] = analysis.storeDiffs[0].conflicts;
        const [localId, incomingId] = conflictPairKey(conflict.local, conflict.incoming).split(
            '::',
        );
        const plan = buildMergePlan(analysis, {
            conflicts: { algorithms: [{ localId, incomingId, resolution: 'both' }] },
        });
        expect(plan.unresolved).toHaveLength(0);
        await applyMergePlan(plan);
        const [saved] = await getAllFromIndexedDB('algorithms');
        expect(saved.data.main.steps[0].title).toBe('Наш шаг');
        expect(saved.data.program).toHaveLength(1);
        expect(saved.data.program[0].steps[0].title).toBe('Шаг коллеги');
        expect(saved.data.program[0].title).toContain('копия из файла');
    });

    it('конфликт без решения ничего не меняет и отмечается в плане', async () => {
        await saveToIndexedDB('bookmarks', {
            id: 1,
            title: 'Портал',
            url: 'https://portal.test',
            description: 'Наше',
        });
        const { plan } = await merge(
            {
                bookmarks: [
                    { id: 9, title: 'Портал', url: 'https://portal.test', description: 'Их' },
                ],
            },
            ['bookmarks'],
        );
        expect(plan.unresolved).toHaveLength(1);
        expect((await getAllFromIndexedDB('bookmarks')).map((b) => b.description)).toEqual([
            'Наше',
        ]);
    });

    it('без раздела вложений изображения закладок не переносятся — об этом есть предупреждение', async () => {
        const analysis = await analyzeMergeData(
            payload({
                bookmarks: [
                    { id: 1, title: 'С картинкой', url: 'https://img.test', screenshotIds: [4] },
                ],
            }),
            { stores: ['bookmarks'] },
        );
        expect(analysis.notes.some((n) => n.scope === 'attachments')).toBe(true);
    });

    it('одинаковый снимок у той же записи распознаётся как совпадение', async () => {
        await saveToIndexedDB('bookmarks', {
            id: 8,
            title: 'Общая',
            url: 'https://shared.test',
            screenshotIds: [2],
        });
        await saveToIndexedDB('screenshots', {
            id: 2,
            parentType: 'bookmark',
            parentId: '8',
            blob: new NodeBlob(['same'], { type: 'image/png' }),
        });
        const analysis = await analyzeMergeData(
            payload({
                bookmarks: [
                    { id: 30, title: 'Общая', url: 'https://shared.test', screenshotIds: [61] },
                ],
                screenshots: [
                    {
                        id: 61,
                        parentType: 'bookmark',
                        parentId: '30',
                        blob: { base64: b64('same'), type: 'image/png' },
                    },
                ],
            }),
            { stores: ['bookmarks', 'screenshots'] },
        );
        const shots = analysis.storeDiffs.find((d) => d.storeName === 'screenshots');
        const bms = analysis.storeDiffs.find((d) => d.storeName === 'bookmarks');
        expect(shots.identical).toHaveLength(1);
        expect(bms.identical).toHaveLength(1);
    });
});

describe('relinkInlineShots', () => {
    it('перепривязывает известные снимки и убирает неизвестные', () => {
        const html =
            '<p>a</p><figure data-shot="3"><img></figure><figure data-shot="4"><img></figure>';
        const out = relinkInlineShots(html, (id) => ({ 3: 12 })[id]);
        expect(out).toBe('<p>a</p><figure data-shot="12"><img></figure>');
    });
});

describe('подписи интерфейса слияния', () => {
    it('кнопка объясняет, что осталось сделать', async () => {
        const { describeMergePrimaryAction } = await import('./db-merge.js');
        expect(describeMergePrimaryAction({ hasAnalysis: false })).toEqual({
            label: 'Объединить',
            disabled: true,
        });
        expect(
            describeMergePrimaryAction({ hasAnalysis: true, unresolved: 2, inserts: 5 }),
        ).toEqual({ label: 'Осталось решить: 2', disabled: true });
        expect(describeMergePrimaryAction({ hasAnalysis: true })).toEqual({
            label: 'Изменений нет',
            disabled: true,
        });
        expect(describeMergePrimaryAction({ hasAnalysis: true, inserts: 3, updates: 1 })).toEqual({
            label: 'Объединить · 4',
            disabled: false,
        });
        expect(
            describeMergePrimaryAction({ hasAnalysis: true, inserts: 3, busy: true }).disabled,
        ).toBe(true);
    });

    it('сводка показывает только разделы с изменениями', async () => {
        const { summarizeMergeAnalysisForUi } = await import('./db-merge.js');
        const s = summarizeMergeAnalysisForUi({
            storeDiffs: [
                {
                    storeName: 'bookmarks',
                    importOnly: [{}, {}],
                    conflicts: [{}],
                    identical: [{}],
                    localOnly: [],
                },
                {
                    storeName: 'reminders',
                    importOnly: [],
                    conflicts: [],
                    identical: [{}],
                    localOnly: [],
                },
            ],
            skipped: [],
            notes: [],
        });
        expect(s).toMatchObject({ add: 2, diff: 1, same: 2, skip: 0 });
        expect(s.rows.map((r) => r.storeName)).toEqual(['bookmarks']);
        expect(s.unchanged).toEqual(['Напоминания']);
    });
});
