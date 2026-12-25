import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { State } from '../app/state.js';
import { CALL_SEPARATOR } from './client-notes-calls.js';
import * as bl from './blacklist.js';
import { escapeHtml } from '../utils/html.js';

vi.mock('../history/store-record-history.js', () => ({
    recordStoreEntityHistoryAfterSave: vi.fn(async () => {}),
}));
vi.mock('../history/modal-entity-history.js', () => ({
    refreshModalEntityHistoryToolbar: vi.fn(async () => {}),
}));

const INN = '7707083893';
const INN2 = '500100732259';
let db;
let notes;
let showNotification;
let updateSearchIndex;
const $ = (s) => document.querySelector(s);
const names = () =>
    [...document.querySelectorAll('#blacklistTableContainer tr[data-entry-id]')].map((tr) =>
        tr.querySelector('td').textContent.trim(),
    );
const row = (o) => ({
    organizationName: 'ООО «Ромашка»',
    inn: INN,
    phone: null,
    notes: null,
    level: 1,
    dateAdded: '2026-01-01T00:00:00.000Z',
    ...o,
});

beforeEach(async () => {
    db = await new Promise((resolve, reject) => {
        const r = new IDBFactory().open('blacklist-test', 1);
        r.onupgradeneeded = () => {
            const s = r.result.createObjectStore('blacklistedClients', {
                keyPath: 'id',
                autoIncrement: true,
            });
            s.createIndex('inn', 'inn');
            r.result
                .createObjectStore('clientAnalyticsRecords', { keyPath: 'id', autoIncrement: true })
                .createIndex('inn', 'inn');
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
    });
    State.db = db;
    State.lastKnownInnCounts = new Map();
    State.activeToadNotifications = new Map();
    State.allBlacklistEntriesCache = [];
    State.blacklistEntryModalInstance = null;
    State.currentBlacklistSort = { criteria: 'date', direction: 'desc' };
    notes = { add: vi.fn(), dismissImportant: vi.fn() };
    showNotification = vi.fn();
    updateSearchIndex = vi.fn().mockResolvedValue();
    bl.setBlacklistDependencies({
        NotificationService: notes,
        showNotification,
        updateSearchIndex,
        escapeHtml,
        getVisibleModals: () => [],
        showAppConfirm: vi.fn().mockResolvedValue(true),
    });
    document.body.innerHTML =
        '<input id="blacklistSearchInput"><button id="clearBlacklistSearchBtn"></button><div id="blacklistTableContainer"></div>';
});
afterEach(() => {
    db.close();
    State.db = null;
    document.body.replaceChildren();
});

describe('чёрный список: предупреждение по заметкам', () => {
    it('ИНН из списка — предупреждение, чужой ИНН — нет', async () => {
        await bl.addBlacklistEntryDB(row({ level: 2 }));
        await bl.checkForBlacklistedInn(`ИНН ${INN2}`);
        expect(notes.add).not.toHaveBeenCalled();
        await bl.checkForBlacklistedInn(`ИНН ${INN}`);
        expect(notes.add).toHaveBeenCalledTimes(1);
        expect(notes.add.mock.calls[0][0]).toContain('Уровень 2');
    });

    it('повторная проверка того же текста не дублирует предупреждение', async () => {
        await bl.addBlacklistEntryDB(row());
        await bl.checkForBlacklistedInn(`ИНН ${INN}`);
        await bl.checkForBlacklistedInn(`ИНН ${INN} не входит`);
        expect(notes.add).toHaveBeenCalledTimes(1);
    });

    it('третий уровень — особое предупреждение, которое не исчезает само', async () => {
        await bl.addBlacklistEntryDB(row({ level: 3 }));
        await bl.checkForBlacklistedInn(INN);
        expect(notes.add).toHaveBeenCalledWith(
            expect.any(String),
            'hyper-alert',
            expect.objectContaining({ autoDismissDelay: 0 }),
        );
    });

    it('линия Ctrl+Enter: предупреждение по прошлому обращению снимается и не возвращается', async () => {
        await bl.addBlacklistEntryDB(row());
        await bl.checkForBlacklistedInn(`1) ${INN}`);
        const id = notes.add.mock.calls[0][2].id;
        for (const tail of ['', '\n2) ', '\n2) новый вопрос'])
            await bl.checkForBlacklistedInn(`1) ${INN}\n\n${CALL_SEPARATOR}${tail}`);
        expect(notes.dismissImportant).toHaveBeenCalledWith(id);
        expect(notes.add).toHaveBeenCalledTimes(1);
    });

    it('без базы данных не падает', async () => {
        State.db = null;
        await bl.checkForBlacklistedInn(INN);
        expect(await bl.isInnBlacklisted(INN)).toBe(false);
        expect(await bl.getBlacklistEntriesByInn(INN)).toEqual([]);
    });
});

describe('чёрный список: записи', () => {
    const fill = async ({ id = '', name = 'ООО «Лютик»', inn = INN2, level = '2' }) => {
        await bl.showBlacklistEntryModal(id || null);
        const m = State.blacklistEntryModalInstance;
        m.orgNameInput.value = name;
        m.innInput.value = inn;
        m.form.querySelector(`input[name="blacklistLevel"][value="${level}"]`).checked = true;
        await bl.handleSaveBlacklistEntry({ preventDefault() {} });
        return m;
    };

    it('добавление: запись в базе, окно закрыто, поиск обновлён', async () => {
        const m = await fill({});
        const [rec] = await bl.getAllBlacklistEntriesDB();
        expect(rec).toMatchObject({ organizationName: 'ООО «Лютик»', inn: INN2, level: 2 });
        expect(rec.dateAdded).toBeTruthy();
        expect(m.modal.classList.contains('hidden')).toBe(true);
        expect(updateSearchIndex).toHaveBeenCalledWith(
            'blacklistedClients',
            rec.id,
            expect.anything(),
            'add',
            null,
        );
        expect(names()).toEqual(['ООО «Лютик»']);
    });

    it.each([{ name: '  ' }, { inn: '123' }])('неверные данные %j не сохраняются', async (bad) => {
        const m = await fill(bad);
        expect(await bl.getAllBlacklistEntriesDB()).toEqual([]);
        expect(m.modal.classList.contains('hidden')).toBe(false);
        expect(m.saveBtn.disabled).toBe(false);
    });

    it('правка сохраняет дату добавления', async () => {
        const id = await bl.addBlacklistEntryDB(row());
        await fill({ id, name: 'ООО «Василёк»', inn: INN });
        expect(await bl.getAllBlacklistEntriesDB()).toEqual([
            expect.objectContaining({
                id,
                organizationName: 'ООО «Василёк»',
                dateAdded: '2026-01-01T00:00:00.000Z',
            }),
        ]);
    });

    it('удаление убирает запись из базы, списка и поиска', async () => {
        const id = await bl.addBlacklistEntryDB(row());
        await bl.loadBlacklistedClients();
        expect(names()).toHaveLength(1);
        await bl.deleteBlacklistEntry(id);
        expect(await bl.getAllBlacklistEntriesDB()).toEqual([]);
        expect(names()).toEqual([]);
        expect(updateSearchIndex).toHaveBeenCalledWith(
            'blacklistedClients',
            id,
            expect.anything(),
            'delete',
        );
    });

    it('сортировка и поиск, в том числе е/ё и телефон без разделителей', async () => {
        await bl.addBlacklistEntryDB(
            row({ organizationName: 'Берёзка', level: 1, dateAdded: '2026-03-01T00:00:00Z' }),
        );
        await bl.addBlacklistEntryDB(
            row({ organizationName: 'Дуб', level: 3, dateAdded: '2026-01-01T00:00:00Z' }),
        );
        await bl.addBlacklistEntryDB(
            row({
                organizationName: 'Клён',
                level: 2,
                dateAdded: '2026-02-01T00:00:00Z',
                phone: '+7 (000) 123-45-67',
            }),
        );
        await bl.loadBlacklistedClients();
        expect(names()).toEqual(['Берёзка', 'Клён', 'Дуб']);
        State.currentBlacklistSort = { criteria: 'level', direction: 'desc' };
        bl.sortAndRenderBlacklist();
        expect(names()).toEqual(['Дуб', 'Клён', 'Берёзка']);
        for (const [q, want] of [
            ['березка', 'Берёзка'],
            ['0001234567', 'Клён'],
        ]) {
            $('#blacklistSearchInput').value = q;
            await bl.handleBlacklistSearchInput();
            expect(names()).toEqual([want]);
        }
    });

    it('разметка в названии показывается текстом', async () => {
        await bl.addBlacklistEntryDB(row({ organizationName: '<img src=x onerror=alert(1)>' }));
        await bl.loadBlacklistedClients();
        expect($('#blacklistTableContainer img')).toBeNull();
    });
});
