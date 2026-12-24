import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { IDBFactory, IDBRequest } from 'fake-indexeddb';
import { Blob as NodeBlob } from 'node:buffer';
import { State } from '../app/state.js';
import { storeConfigs } from '../db/stores.js';
import { getAllFromIndexedDB, saveToIndexedDB } from '../db/indexeddb.js';
import {
    analyzeMergeData,
    applyMergePlan,
    buildMergePlan,
    preferenceKindsForScopes,
    setDbMergeDependencies,
} from './db-merge.js';

// Две вымышленные базы двух сотрудников: одинаковые номера — разные записи.
const b64 = (text) => Buffer.from(text).toString('base64');
const png = (text) => new NodeBlob([text], { type: 'image/png' });
const file = (text, type = 'image/png') => ({ base64: b64(text), type });

const OURS = {
    algorithms: [
        {
            section: 'all',
            data: {
                main: { id: 'main', title: 'Главный', steps: [{ title: 'Наш первый шаг' }] },
                program: [
                    { id: 'a1', title: 'Общий', steps: [{ title: 'Шаг наш', screenshotIds: [1] }] },
                    { id: 'same', title: 'Одинаковый', steps: [{ title: 'Одно и то же' }] },
                ],
                sectionTitles: { program: 'Программа' },
            },
        },
    ],
    bookmarkFolders: [
        { id: 1, name: 'Работа' },
        { id: 2, name: 'Наше' },
    ],
    bookmarks: [
        { id: 1, title: 'Портал', url: 'https://portal.test', folder: 1, description: 'Кратко' },
        { id: 2, title: 'Спорная', url: 'https://x.test', folder: 1, description: 'Наш вариант' },
        { id: 3, title: 'Только наша', url: 'https://ours.test', folder: 2 },
    ],
    links: [{ id: 1, title: 'Наша ссылка', link: 'e1cib/ours' }],
    reglaments: [{ id: 1, title: 'Порядок', category: 'c1', content: 'Наш порядок' }],
    screenshots: [{ id: 1, parentType: 'algorithm', parentId: 'a1', stepIndex: 0, blob: png('a1') }],
    favorites: [{ id: 1, itemType: 'link', originalItemId: '1', title: 'Наша ссылка' }],
    clientData: [{ id: 'current', notes: 'Наш звонок', timestamp: '2026-01-01T10:00:00.000Z' }],
    blacklistedClients: [
        { id: 1, inn: '7700000000', phone: '', organizationName: 'Ромашка', level: 1, notes: 'Первая' },
    ],
    trainingProgress: [
        { id: 'default', trackProgress: { t: { acknowledged: { s1: true } } }, updatedAt: '2026-01-02' },
    ],
    trainingUserCurriculum: [{ id: 'u1', title: 'Модуль', mode: 'textbook', steps: [{ id: 's', title: 'Наш', bodyHtml: 'a' }] }],
    trainingSrsCards: [{ id: 1, front: 'Что?', back: 'Это', repetitions: 1, sourceType: 'manual' }],
    clientAnalyticsFiles: [{ id: 1, fileName: 'a.txt', textSha256: 'sha-a', rawText: 'общий файл', uploadedAt: '2026-01-01' }],
    clientAnalyticsRecords: [
        { id: 1, sourceFileId: 1, sourceFileName: 'a.txt', inn: '1', question: 'Общий вопрос', uploadedAt: '2026-01-01' },
    ],
    clientAnalyticsFolders: [{ id: 1, name: 'Важные' }],
    clientAnalyticsTags: [{ id: 1, name: 'наш' }],
    clientAnalyticsCardMeta: [{ id: 'inn:1', folderId: 1, tagIds: [1] }],
    preferences: [
        { id: 'userGlobalPreferences', data: { theme: 'dark' } },
        { id: 'searchIndexStatus', built: true, version: 5 },
        { id: 'reglamentCategoryInfo', data: { c1: { title: 'Наша категория' } } },
        { id: 'notesSnippets', items: [{ key: 'итог', title: '', text: 'Наш итог' }] },
        {
            id: 'noviceDialogs',
            version: 2,
            sources: [{ name: 'чат 1', kind: 'clients' }],
            pairs: [{ q: 'вопрос наш', a: 'ответ наш' }],
            replies: ['реплика наша'],
            tips: [],
            rules: ['правило наше'],
            banned: [{ phrase: 'наверное', count: 3 }],
        },
        {
            id: 'noviceKnowledgeBase',
            version: 1,
            sources: [{ name: 'КБ', importedAt: '2026-01-01' }],
            articles: [
                { title: 'Статья', text: 'Старый текст статьи.', src: 'КБ' },
                { title: 'Наша статья', text: 'Наш текст.', src: 'Наше' },
            ],
        },
        { id: 'noviceLearning', version: 2, topics: { edo: 2 }, feedback: { 'reply|_|x': [1, 0, 5] } },
    ],
};

const THEIRS = {
    algorithms: [
        {
            section: 'all',
            data: {
                main: { id: 'main', title: 'Главный', steps: [{ title: 'Их первый шаг', screenshotIds: [3] }] },
                program: [
                    {
                        id: 'a1',
                        title: 'Общий',
                        steps: [{ title: 'Шаг их, см. [закладку](#app/bookmark/bookmarks/1)', screenshotIds: [1] }],
                    },
                    { id: 'same', title: 'Одинаковый', steps: [{ title: 'Одно и то же', screenshotIds: [2] }] },
                    { id: 'n1', title: 'Их новый', steps: [{ title: 'Их шаг', screenshotIds: [4] }] },
                ],
                sectionTitles: { program: 'Программа' },
            },
        },
    ],
    bookmarkFolders: [
        { id: 1, name: 'Их папка' },
        { id: 2, name: 'Работа' },
    ],
    bookmarks: [
        {
            id: 1,
            title: 'Их закладка',
            url: 'https://theirs.test',
            folder: 1,
            descriptionHtml: '<p><a href="#app/link/links/1">их ссылка</a></p><figure data-shot="5"><img></figure>',
            screenshotIds: [5],
        },
        { id: 2, title: 'Портал', url: 'https://portal.test', folder: '2', description: 'Кратко и ещё подробности', screenshotIds: [6] },
        { id: 3, title: 'Спорная', url: 'https://x.test', folder: 2, description: 'Их вариант', screenshotIds: [7] },
    ],
    links: [{ id: 1, title: 'Их ссылка', link: 'e1cib/theirs' }],
    reglaments: [
        { id: 1, title: 'Порядок', category: 'c1', content: 'Их порядок' },
        { id: 2, title: 'Их регламент', category: 'c2', content: 'Текст' },
    ],
    screenshots: [
        { id: 1, parentType: 'algorithm', parentId: 'a1', stepIndex: 0, blob: file('a1') },
        { id: 2, parentType: 'algorithm', parentId: 'same', stepIndex: 0, blob: file('same-shot') },
        { id: 3, parentType: 'algorithm', parentId: 'main', stepIndex: 0, blob: file('main-shot') },
        { id: 4, parentType: 'algorithm', parentId: 'n1', stepIndex: 0, blob: file('n1-shot') },
        { id: 5, parentType: 'bookmark', parentId: '1', blob: file('bm-new') },
        { id: 6, parentType: 'bookmark', parentId: '2', blob: file('bm-portal') },
        { id: 7, parentType: 'bookmark', parentId: '3', blob: file('bm-spor') },
    ],
    pdfFiles: [
        { id: 1, parentType: 'reglament', parentId: '2', parentKey: 'reglament:2', name: 'их.pdf', blob: file('pdf', 'application/pdf') },
    ],
    favorites: [{ id: 1, itemType: 'link', originalItemId: '1', title: 'Их ссылка' }],
    reminders: [
        { id: 1, title: 'Позвонить', dueAt: '2026-05-01', contextType: 'bookmark', contextId: '99', status: 'open' },
    ],
    clientData: [{ id: 'current', notes: 'Их звонок', timestamp: '2026-01-03T10:00:00.000Z' }],
    appealArchive: [{ id: 1, notes: 'Архив их', archivedAt: '2026-01-01' }],
    blacklistedClients: [
        { id: 1, inn: '7700000000', phone: '', organizationName: 'Ромашка', level: 3, notes: 'Вторая' },
        { id: 2, inn: '7800000000', phone: '', organizationName: 'Лютик', notes: 'Их' },
    ],
    trainingProgress: [
        { id: 'default', trackProgress: { t: { acknowledged: { s2: true } } }, updatedAt: '2026-01-01' },
    ],
    trainingUserCurriculum: [{ id: 'u1', title: 'Модуль', mode: 'textbook', steps: [{ id: 's', title: 'Их', bodyHtml: 'b' }] }],
    trainingSrsCards: [
        { id: 1, front: 'Что?', back: 'Это', repetitions: 4, sourceType: 'manual' },
        { id: 2, front: 'Кто?', back: 'Он', sourceType: 'manual' },
    ],
    clientAnalyticsFiles: [
        { id: 1, fileName: 'b.txt', textSha256: 'sha-b', rawText: 'их файл', uploadedAt: '2026-02-01' },
        { id: 2, fileName: 'a.txt', textSha256: 'sha-a', rawText: 'общий файл', uploadedAt: '2026-02-02' },
    ],
    clientAnalyticsRecords: [
        { id: 1, sourceFileId: 1, sourceFileName: 'b.txt', inn: '', question: 'Их вопрос', uploadedAt: '2026-02-01' },
        { id: 2, sourceFileId: 2, sourceFileName: 'a.txt', inn: '1', question: 'Общий вопрос', uploadedAt: '2026-02-02' },
    ],
    clientAnalyticsFolders: [{ id: 1, name: 'Прочие' }],
    clientAnalyticsTags: [{ id: 1, name: 'их' }],
    clientAnalyticsCardMeta: [
        { id: 'inn:1', folderId: 1, tagIds: [1] },
        { id: 'rec:1', folderId: 1, tagIds: [1] },
    ],
    preferences: [
        { id: 'userGlobalPreferences', data: { theme: 'light' } },
        { id: 'searchIndexStatus', built: true, version: 9 },
        { id: 'reglamentCategoryInfo', data: { c1: { title: 'Наша категория' }, c2: { title: 'Их категория' } } },
        { id: 'notesSnippets', items: [{ key: 'итог', title: '', text: 'Их итог' }] },
        {
            id: 'noviceDialogs',
            version: 2,
            sources: [{ name: 'чат 2', kind: 'staff' }],
            pairs: [{ q: 'вопрос их', a: 'ответ их' }],
            replies: ['реплика их'],
            tips: [{ text: 'памятка их' }],
            rules: ['правило их'],
            banned: [{ phrase: 'наверное', count: 5 }],
        },
        {
            id: 'noviceKnowledgeBase',
            version: 1,
            sources: [{ name: 'КБ', importedAt: '2026-03-01' }],
            articles: [
                { title: 'Статья', text: 'Новый текст статьи.', src: 'КБ' },
                { title: 'Их статья', text: 'Их текст.', src: 'Их' },
            ],
        },
        { id: 'noviceLearning', version: 2, topics: { edo: 1, kkt: 4 }, feedback: { 'reply|_|y': [2, 0, 6] } },
        { id: 'bookmarkSavedFilters', items: [{ id: 'f', name: 'Их фильтр', folder: '1', search: '' }] },
    ],
};

const all = Object.keys({ ...OURS, ...THEIRS });
const run = async (options = {}) => {
    const analysis = await analyzeMergeData(
        JSON.stringify({ schemaVersion: '1.7', data: THEIRS }),
        { stores: all, prefKinds: ['data'], ...options },
    );
    const lossless = Object.fromEntries(all.map((s) => [s, 'lossless']));
    const plan = buildMergePlan(analysis, { perStorePolicy: lossless });
    await applyMergePlan(plan);
    return { analysis, plan };
};
const dump = async () => {
    const out = {};
    for (const { name } of storeConfigs) out[name] = await getAllFromIndexedDB(name);
    return out;
};
const pref = (db, id) => db.preferences.find((p) => p.id === id);

describe('слияние двух разных баз: ничего не теряется', () => {
    beforeEach(async () => {
        vi.stubGlobal('Blob', NodeBlob);
        vi.stubGlobal('IDBRequest', IDBRequest);
        for (const m of ['log', 'warn', 'error']) vi.spyOn(console, m).mockImplementation(() => {});
        State.db = await new Promise((resolve, reject) => {
            const request = new IDBFactory().open('merge-two-bases', 1);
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
        setDbMergeDependencies({ storeConfigs, showNotification: vi.fn() });
        for (const [store, rows] of Object.entries(OURS))
            for (const row of rows) await saveToIndexedDB(store, row);
    });
    afterEach(() => {
        State.db?.close();
        State.db = null;
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('решения не требуются: каждое различие сохраняется само', async () => {
        const { plan } = await run();
        expect(plan.unresolved).toEqual([]);
    });

    it('закладки: дополненное описание объединяется, разные тексты сохраняются обе', async () => {
        await run();
        const db = await dump();
        const portal = db.bookmarks.filter((b) => b.title === 'Портал');
        expect(portal).toHaveLength(1);
        expect(portal[0].description).toBe('Кратко и ещё подробности');
        expect(portal[0].screenshotIds).toHaveLength(1);
        expect(
            db.bookmarks.filter((b) => b.title === 'Спорная').map((b) => b.description).sort(),
        ).toEqual(['Их вариант', 'Наш вариант']);
        // Папка из файла с тем же номером — другая папка (в том числе когда номер записан строкой).
        const work = db.bookmarkFolders.find((f) => f.name === 'Работа').id;
        expect(db.bookmarks.filter((b) => b.folder === work)).toHaveLength(3);
    });

    it('снимки: у копии свои, у существующей записи новые добавляются в её список', async () => {
        await run();
        const db = await dump();
        for (const bm of db.bookmarks.filter((b) => b.screenshotIds?.length))
            for (const id of bm.screenshotIds) {
                const shot = db.screenshots.find((s) => s.id === id);
                expect(shot, `${bm.title}: снимок ${id}`).toBeTruthy();
                expect(String(shot.parentId)).toBe(String(bm.id));
            }
        const data = db.algorithms[0].data;
        const items = [
            ['main', data.main],
            ...data.program.map((x) => [x.id, x]),
        ];
        for (const [id, item] of items)
            item.steps.forEach((step, i) =>
                (step.screenshotIds || []).forEach((sid) => {
                    const shot = db.screenshots.find((s) => s.id === sid);
                    expect(shot, `${id}/${i}`).toMatchObject({ parentId: id, stepIndex: i });
                }),
            );
        const texts = await Promise.all(db.screenshots.map((s) => s.blob.text()));
        for (const t of ['a1', 'same-shot', 'main-shot', 'n1-shot', 'bm-new', 'bm-portal', 'bm-spor'])
            expect(texts, t).toContain(t);
        expect(data.program.find((x) => x.id === 'same').steps[0].screenshotIds).toHaveLength(1);
        expect(data.program.find((x) => x.id === 'n1').steps[0].screenshotIds).toHaveLength(1);
    });

    it('алгоритмы: главный и отличающиеся сохраняются обе, одинаковый не дублируется', async () => {
        await run();
        const { program, main, sectionTitles } = (await dump()).algorithms[0].data;
        expect(main.steps[0].title).toBe('Наш первый шаг');
        expect(program.filter((x) => x.title === 'Одинаковый')).toHaveLength(1);
        const steps = JSON.stringify(program);
        for (const t of ['Шаг наш', 'Шаг их', 'Их шаг', 'Их первый шаг']) expect(steps).toContain(t);
        expect(sectionTitles).toEqual({ program: 'Программа' });
    });

    it('избранное и внутренние ссылки ведут к своим записям', async () => {
        await run();
        const db = await dump();
        const theirLink = db.links.find((l) => l.title === 'Их ссылка');
        const fav = db.favorites.find((f) => f.title === 'Их ссылка');
        expect(fav.originalItemId).toBe(String(theirLink.id));
        const theirs = db.bookmarks.find((b) => b.title === 'Их закладка');
        expect(theirs.descriptionHtml).toContain(`#app/link/links/${theirLink.id}`);
        expect(JSON.stringify(db.algorithms[0].data.program)).toContain(
            `#app/bookmark/bookmarks/${theirs.id}`,
        );
        const pdfParent = db.reglaments.find((r) => r.title === 'Их регламент').id;
        expect(db.pdfFiles[0].parentKey).toBe(`reglament:${pdfParent}`);
        // Напоминание без записи-родителя не пропадает.
        expect(db.reminders[0]).toMatchObject({ title: 'Позвонить', contextType: 'free' });
        const folder = db.bookmarkFolders.find((f) => f.name === 'Их папка').id;
        expect(pref(db, 'bookmarkSavedFilters').items[0].folder).toBe(String(folder));
    });

    it('клиентская аналитика: общий файл не удваивается, карточки держатся за свои записи', async () => {
        await run();
        const db = await dump();
        expect(db.clientAnalyticsFiles).toHaveLength(2);
        expect(db.clientAnalyticsRecords).toHaveLength(2);
        const theirs = db.clientAnalyticsRecords.find((r) => r.question === 'Их вопрос');
        const theirFile = db.clientAnalyticsFiles.find((f) => f.textSha256 === 'sha-b');
        expect(theirs.sourceFileId).toBe(theirFile.id);
        const tag = db.clientAnalyticsTags.find((t) => t.name === 'их').id;
        const card = db.clientAnalyticsCardMeta.find((m) => m.id === `rec:${theirs.id}`);
        expect(card.tagIds).toEqual([tag]);
        expect(db.clientAnalyticsCardMeta.find((m) => m.id === 'inn:1').tagIds).toEqual([1, tag]);
    });

    it('единственные в своём роде записи складываются, а не выбираются', async () => {
        await run();
        const db = await dump();
        expect(db.clientData[0].notes).toBe('Наш звонок');
        expect(db.appealArchive.map((r) => r.notes).sort()).toEqual(['Архив их', 'Их звонок']);
        const toad = db.blacklistedClients.filter((b) => b.inn === '7700000000');
        expect(toad).toHaveLength(1);
        expect(toad[0]).toMatchObject({ level: 3, notes: 'Первая\nВторая' });
        expect(db.trainingProgress[0].trackProgress.t.acknowledged).toEqual({ s1: true, s2: true });
        expect(db.trainingUserCurriculum.map((t) => t.steps[0].title).sort()).toEqual(['Их', 'Наш']);
        expect(db.trainingSrsCards.find((c) => c.front === 'Что?').repetitions).toBe(4);
        expect(db.trainingSrsCards).toHaveLength(2);
    });

    it('память помощника, фразы и категории обеих баз складываются; оформление остаётся вашим', async () => {
        await run();
        const db = await dump();
        const d = pref(db, 'noviceDialogs');
        expect(d.pairs).toHaveLength(2);
        expect(d.replies).toHaveLength(2);
        expect(d.rules).toHaveLength(2);
        expect(d.tips).toHaveLength(1);
        expect(d.sources).toHaveLength(2);
        expect(d.banned).toEqual([{ phrase: 'наверное', count: 5 }]);
        const kb = pref(db, 'noviceKnowledgeBase');
        expect(kb.articles.map((a) => a.title).sort()).toEqual(['Их статья', 'Наша статья', 'Статья']);
        const updated = kb.articles.find((a) => a.title === 'Статья');
        expect(updated.text).toBe('Новый текст статьи.');
        expect(updated.history[0].was).toContain('Старый текст');
        expect(pref(db, 'noviceLearning').topics).toEqual({ edo: 2, kkt: 4 });
        expect(Object.keys(pref(db, 'noviceLearning').feedback)).toHaveLength(2);
        expect(pref(db, 'reglamentCategoryInfo').data.c2.title).toBe('Их категория');
        expect(pref(db, 'notesSnippets').items.map((s) => s.key)).toEqual(['итог', 'итог-2']);
        expect(pref(db, 'userGlobalPreferences').data.theme).toBe('dark');
        expect(pref(db, 'searchIndexStatus').version).toBe(5);
    });

    it('повторное слияние того же файла ничего не добавляет', async () => {
        await run();
        const before = await dump();
        const { analysis, plan } = await run();
        const extra = Object.entries(plan.perStore)
            .filter(([name]) => name !== 'algorithms')
            .flatMap(([name, p]) => [...p.toInsert, ...p.toUpdate].map(() => name));
        expect(extra).toEqual([]);
        expect(analysis.storeDiffs.filter((d) => d.importOnly.length).map((d) => d.storeName)).toEqual([]);
        const after = await dump();
        const strip = (db) => JSON.stringify(db, (k, v) => (k === 'blob' ? undefined : v));
        expect(strip(after)).toBe(strip(before));
    });

    it('разделы окна: память помощника и оформление включаются отдельно', () => {
        expect(preferenceKindsForScopes(['knowledge'])).toEqual(['data']);
        expect(preferenceKindsForScopes(['preferences', 'knowledge'])).toEqual(['data', 'look']);
        expect(preferenceKindsForScopes(['algorithms'])).toEqual([]);
    });
});
