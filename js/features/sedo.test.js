import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map();
vi.mock('../db/indexeddb.js', () => ({
    getFromIndexedDB: vi.fn(async (_s, id) => structuredClone(store.get(id))),
    saveToIndexedDB: vi.fn(async (_s, rec) => void store.set(rec.id, structuredClone(rec))),
    deleteFromIndexedDB: vi.fn(async (_s, id) => void store.delete(id)),
}));
vi.mock('../services/notification.js', () => ({ showNotification: vi.fn() }));

const { SEDO_CONFIG_KEY } = await import('../constants.js');
const { showNotification } = await import('../services/notification.js');
const db = await import('../db/indexeddb.js');
const sedo = await import('./sedo.js');

const $ = (s) => document.querySelector(s);
const flush = () => new Promise((r) => setTimeout(r, 0));
const open = async () => {
    sedo.initSedoTypesSystem();
    await flush();
};

beforeEach(async () => {
    store.clear();
    vi.clearAllMocks();
    document.body.innerHTML = '<div id="sedoTypesContent"></div>';
    await open();
});
afterEach(() => document.body.replaceChildren());

describe('раздел СЭДО', () => {
    it('встроенные данные не содержат адресов внутренних страниц', () => {
        const files = ['js/features/sedo.js', 'script.js', 'index.html'];
        const inner = ['track', 'confluence'].map((host) => `${host}.astral`);
        for (const file of files) {
            const text = readFileSync(file, 'utf8');
            for (const host of inner) expect(text.includes(host), `${file}: ${host}`).toBe(false);
        }
    });

    it('без правок показывает встроенные таблицы', async () => {
        expect(await sedo.loadSedoData()).toEqual(sedo.DEFAULT_SEDO_DATA);
        expect(document.querySelectorAll('.sedo-table-container')).toHaveLength(
            sedo.DEFAULT_SEDO_DATA.tables.length,
        );
    });

    it('сохранение вне режима правки ничего не меняет', async () => {
        await sedo.saveSedoChanges();
        expect(store.size).toBe(0);
        expect(await sedo.loadSedoData()).toEqual(sedo.DEFAULT_SEDO_DATA);
    });

    it('запись без признака правок не подменяет встроенные данные', async () => {
        store.set(SEDO_CONFIG_KEY, {
            id: SEDO_CONFIG_KEY,
            tables: [{ title: 'Старое', items: [] }],
        });
        expect(await sedo.loadSedoData()).toEqual(sedo.DEFAULT_SEDO_DATA);
    });

    it('сбой базы не ломает раздел', async () => {
        db.getFromIndexedDB.mockRejectedValueOnce(new Error('нет базы'));
        expect((await sedo.loadSedoData()).tables.length).toBeGreaterThan(0);
    });

    it('сохранение без изменений не меняет ни одной ячейки', async () => {
        sedo.toggleSedoEditMode(true);
        await sedo.saveSedoChanges();
        const saved = store.get(SEDO_CONFIG_KEY);
        expect(saved.userHasCustomSedo).toBe(true);
        const norm = (t) =>
            t.items.map((i) =>
                Object.fromEntries(
                    Object.entries(i)
                        .map(([k, v]) => [k, String(v).trim()])
                        .filter(([, v]) => v),
                ),
            );
        expect(saved.tables.map(norm)).toEqual(sedo.DEFAULT_SEDO_DATA.tables.map(norm));
    });

    it('правка ячейки и названия сохраняется, пустая строка убирается', async () => {
        sedo.toggleSedoEditMode(true);
        const box = $('.sedo-table-container');
        box.querySelector('input[data-field="title"]').value = 'Новое название';
        const rows = box.querySelectorAll('tbody tr');
        rows[0].querySelectorAll('td')[1].textContent = 'Проверочная строка';
        rows[1].querySelectorAll('td').forEach((td) => (td.textContent = ' '));
        await sedo.saveSedoChanges();
        const [t] = (await sedo.loadSedoData()).tables;
        expect(t.title).toBe('Новое название');
        expect(t.items[0].name).toBe('Проверочная строка');
        expect(t.items).toHaveLength(rows.length - 1);
        expect(showNotification).toHaveBeenCalledWith(expect.any(String), 'success');
        expect($('#sedoTypesContent').dataset.isEditing).toBe('false');
    });

    it('ошибка записи: сообщение, окно правки остаётся', async () => {
        sedo.toggleSedoEditMode(true);
        db.saveToIndexedDB.mockRejectedValueOnce(new Error('диск полон'));
        await sedo.saveSedoChanges();
        expect(showNotification).toHaveBeenCalledWith(expect.any(String), 'error');
        expect($('#sedoTypesContent').dataset.isEditing).toBe('true');
    });

    it('«Отмена» возвращает прежние данные, «Вернуть по умолчанию» удаляет правки', async () => {
        const before = $('#sedoTypesInfoContainer').textContent;
        sedo.toggleSedoEditMode(true);
        $('.sedo-table-container td').textContent = 'черновик';
        $('#cancelSedoTypesBtn').click();
        expect($('#sedoTypesInfoContainer').textContent).toBe(before);

        sedo.toggleSedoEditMode(true);
        $('.sedo-table-container td').textContent = 'правка';
        await sedo.saveSedoChanges();
        sedo.toggleSedoEditMode(true);
        [...document.querySelectorAll('button')]
            .find((b) => /по умолчанию/.test(b.textContent))
            .click();
        await flush();
        expect(store.has(SEDO_CONFIG_KEY)).toBe(false);
        expect($('#sedoTypesInfoContainer').textContent).toBe(before);
    });

    it('поиск оставляет только подходящие строки и не меняет данные', () => {
        const item = sedo.DEFAULT_SEDO_DATA.tables[0].items[0];
        const found = sedo.filterSedoData(String(item.name).toUpperCase());
        expect(found.tables[0].items.some((i) => i.name === item.name)).toBe(true);
        expect(found.tables[0].items.length).toBeLessThan(
            sedo.DEFAULT_SEDO_DATA.tables[0].items.length,
        );
        expect(sedo.filterSedoData('').tables).toEqual(sedo.DEFAULT_SEDO_DATA.tables);
        const input = $('#sedoSearchInput');
        input.value = 'йцукенфыва';
        sedo.handleSedoSearch();
        expect(document.querySelectorAll('.sedo-table-container tbody tr')).toHaveLength(0);
        expect($('#clearSedoSearchBtn').classList.contains('hidden')).toBe(false);
    });

    it('разметка в данных показывается текстом', async () => {
        const data = structuredClone(sedo.DEFAULT_SEDO_DATA);
        data.tables[0].items[0].name = '<img src=x onerror=alert(1)>';
        sedo.renderSedoTypesContent(data, false);
        expect($('.sedo-table-container img')).toBeNull();
        expect($('.sedo-table-container').textContent).toContain('<img src=x');
    });
});
