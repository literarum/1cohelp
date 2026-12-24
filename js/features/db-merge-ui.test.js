import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    createDbMergeUi,
    describeSection,
    differingParts,
    plainValue,
    recordName,
} from './db-merge-ui.js';
import { conflictPairKey, mergeFieldLabel } from './db-merge.js';

const HTML = `<div id="dbMergeModal"><button class="db-merge-close-btn"></button>
<div id="dbMergeStepContainer"></div><input type="file" id="dbMergeFileInput">
<footer class="db-merge-footer hidden"><p id="dbMergeRiskHint"></p>
<button id="dbMergeCancelBtn"></button><button id="dbMergeStartBtn"></button></footer></div>`;

const ANALYSIS = {
    notes: [],
    skipped: [],
    storeDiffs: [
        {
            storeName: 'bookmarks',
            importOnly: [{ id: 7, title: 'Новая закладка' }],
            localOnly: [{ id: 1, title: 'Моя' }],
            identical: [],
            conflicts: [
                {
                    auto: 'combine',
                    local: { id: 2, title: 'Отчёт', description: 'Было' },
                    incoming: { id: 5, title: 'Отчёт', description: 'Стало <b>иначе</b>' },
                },
            ],
        },
    ],
};

const setup = (over = {}) => {
    document.body.innerHTML = HTML;
    const root = document.getElementById('dbMergeModal');
    const api = {
        scopeStores: { bookmarks: ['bookmarkFolders', 'bookmarks'] },
        conflictPairKey,
        fieldLabel: mergeFieldLabel,
        diffFields: (_s, a, b) => [
            { key: 'description', local: a.description, incoming: b.description },
            { key: 'folderId', local: 3, incoming: 4 },
        ],
        renderAttachments: () => () => {},
        history: () => [],
        notify: vi.fn(),
        analyze: vi.fn(async () => ANALYSIS),
        buildPlan: vi.fn(() => ({})),
        apply: vi.fn(async (_p, cb) => cb({ phase: 'apply', applyPercent: 50 })),
        backupDisabled: () => false,
        backup: vi.fn(async () => ({ ok: true, outcome: true })),
        totals: () => ({ inserts: 1, updates: 1 }),
        report: () => 'отчёт',
        reload: vi.fn(),
        ...over,
    };
    const ui = createDbMergeUi(root, api);
    ui.open();
    const file = (text = '{"exportDate":"2026-01-05T10:00:00Z","data":{}}') => ({
        name: 'base.json',
        text: async () => text,
    });
    return { root, api, ui, file, $: (id) => root.querySelector(`#${id}`) };
};

describe('окно «Объединить базы»', () => {
    beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}));
    afterEach(() => vi.restoreAllMocks());

    it('после выбора файла описывает результат словами, без кодов', async () => {
        const { root, ui, file, $ } = setup();
        await ui.readFile(file());
        const text = root.textContent;
        expect(text).toContain('Добавится 1 закладка');
        expect(text).toContain('1 запись отличается — сохраним всё');
        expect(text).not.toMatch(/[≠#]|undefined|null|bookmarks/);
        expect($('dbMergeStartBtn').disabled).toBe(false);
        root.querySelector('[data-toggle="bookmarks"]').click();
        const details = root.querySelector('.dbm-details').textContent;
        expect(details).toContain('Новая закладка');
        expect(details).toContain('Стало иначе');
        expect(details).not.toContain('folderId');
    });

    it('по умолчанию сохраняет всё, а точечный выбор передаёт ядру', async () => {
        const { root, api, ui, file, $ } = setup();
        await ui.readFile(file());
        root.querySelector('[data-toggle="bookmarks"]').click();
        root.querySelector('[data-choice="local"]').click();
        $('dbMergeStartBtn').click();
        await vi.waitFor(() => expect(root.textContent).toContain('Базы объединены'));
        const [, resolutions] = api.buildPlan.mock.calls[0];
        expect(resolutions.perStorePolicy).toEqual({ bookmarks: 'lossless' });
        expect(resolutions.conflicts.bookmarks).toHaveLength(1);
        expect(resolutions.conflicts.bookmarks[0].resolution).toBe('local');
        // «Оформление» по умолчанию не переносится, остальное — да.
        const scopes = api.analyze.mock.calls.at(-1)[1];
        expect(scopes).toContain('knowledge');
        expect(scopes).toContain('clientData');
        expect(scopes).not.toContain('preferences');
        $('dbMergeStartBtn').click();
        expect(api.reload).toHaveBeenCalledTimes(1);
    });

    it('закрытие после слияния тоже перезапускает приложение', async () => {
        const { root, api, ui, file, $ } = setup();
        await ui.readFile(file());
        $('dbMergeStartBtn').click();
        await vi.waitFor(() => expect(root.textContent).toContain('Базы объединены'));
        root.querySelector('.db-merge-close-btn').click();
        expect(api.reload).toHaveBeenCalled();
    });

    it('отказ от копии и ошибка записи возвращают к обзору без изменений', async () => {
        const denied = setup({ backup: async () => ({ ok: false, outcome: 'aborted_by_user' }) });
        await denied.ui.readFile(denied.file());
        denied.$('dbMergeStartBtn').click();
        await vi.waitFor(() => expect(denied.api.notify).toHaveBeenCalled());
        expect(denied.api.apply).not.toHaveBeenCalled();
        const failed = setup({
            apply: async () => {
                throw new Error('QuotaExceeded');
            },
        });
        await failed.ui.readFile(failed.file());
        failed.$('dbMergeStartBtn').click();
        await vi.waitFor(() => expect(failed.api.notify).toHaveBeenCalled());
        expect(failed.api.notify.mock.calls[0][0]).not.toContain('Quota');
        expect(failed.$('dbMergeStartBtn').textContent).toBe('Объединить');
    });

    it('чужой файл объясняется простыми словами', async () => {
        const { root, ui, file } = setup({
            analyze: async () => {
                throw new Error('JSON parse');
            },
        });
        await ui.readFile(file('не база'));
        expect(root.querySelector('[role="alert"]').textContent).toContain('Это не похоже на файл');
    });

    it('подписи: числа, даты, HTML и безымянные записи', () => {
        const forms = ['закладка', 'закладки', 'закладок'];
        expect(describeSection({ add: 3, diff: 0, same: 1 }, forms)).toBe('Добавятся 3 закладки');
        expect(describeSection({ add: 0, diff: 0, same: 5 }, forms)).toBe(
            'Всё из файла у вас уже есть',
        );
        const long = 'слово '.repeat(60);
        const [a, b] = differingParts(`${long}конец`, `${long}другой конец`);
        expect(a).toMatch(/^….*конец$/);
        expect(b).toContain('другой');
        expect(plainValue(['а', 'б'])).toBe('а, б');
        expect(plainValue({ a: 1 })).toBeNull();
        expect(plainValue('')).toBe('пусто');
        expect(recordName('screenshots', { id: 12 })).toBe('Картинка');
    });
});
