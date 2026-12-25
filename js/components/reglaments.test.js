import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { State } from '../app/state.js';
import * as store from '../db/indexeddb.js';
import * as reg from './reglaments.js';

vi.mock('../history/store-record-history.js', () => ({
    recordStoreEntityHistoryAfterSave: vi.fn(async () => {}),
}));
vi.mock('../history/modal-entity-history.js', () => ({
    refreshModalEntityHistoryToolbar: vi.fn(async () => {}),
}));

let db;
let showNotification;
let updateSearchIndex;
let confirm;
const $ = (s) => document.querySelector(s);
const flush = () => new Promise((r) => setTimeout(r, 30));
const titles = () => [...document.querySelectorAll('.reglament-item h4')].map((h) => h.title);
const add = (o) =>
    store.saveToIndexedDB('reglaments', {
        title: 'Возврат',
        category: 'a',
        content: 'Порядок',
        ...o,
    });

beforeEach(async () => {
    db = await new Promise((resolve, reject) => {
        const r = new IDBFactory().open('reglaments-test', 1);
        r.onupgradeneeded = () => {
            r.result
                .createObjectStore('reglaments', { keyPath: 'id', autoIncrement: true })
                .createIndex('category', 'category');
            r.result.createObjectStore('preferences', { keyPath: 'id' });
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
    });
    State.db = db;
    showNotification = vi.fn();
    updateSearchIndex = vi.fn().mockResolvedValue();
    confirm = vi.fn().mockResolvedValue(true);
    reg.setReglamentsDependencies({
        State,
        categoryDisplayInfo: {
            b: { title: 'Яблоко', icon: 'fa-b', color: 'red' },
            a: { title: 'Арбуз', icon: 'fa-a', color: 'blue' },
        },
        CATEGORY_INFO_KEY: 'cats',
        getFromIndexedDB: store.getFromIndexedDB,
        saveToIndexedDB: store.saveToIndexedDB,
        deleteFromIndexedDB: store.deleteFromIndexedDB,
        getAllFromIndexedDB: store.getAllFromIndexedDB,
        showNotification,
        updateSearchIndex,
        showAppConfirm: confirm,
        applyCurrentView: vi.fn(),
        isFavorite: () => false,
        getFavoriteButtonHTML: () => '',
        getVisibleModals: () => [],
        addEscapeHandler: vi.fn(),
        removeEscapeHandler: vi.fn(),
        getOrCreateModal: (id, cls, html, setup) => {
            let m = document.getElementById(id);
            const isNew = !m;
            if (isNew) {
                m = document.createElement('div');
                m.id = id;
                m.className = cls;
                m.innerHTML = html;
                document.body.append(m);
            }
            setup?.(m, isNew);
            return m;
        },
    });
    document.body.innerHTML =
        '<div id="reglamentCategoryGrid"></div><div id="reglamentsList" class="hidden"><h3 id="currentCategoryTitle"></h3><div id="reglamentsContainer"></div></div>';
});
afterEach(() => {
    db.close();
    State.db = null;
    document.body.replaceChildren();
});

const save = async (fields) => {
    const f = $('#reglamentForm');
    for (const [k, v] of Object.entries(fields)) f.elements[k].value = v;
    f._reglamentEditor?.setContent({
        text: fields.reglamentContent ?? f.elements.reglamentContent.value,
        html: '',
    });
    f.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
};

describe('регламенты', () => {
    it('категории: список, выбор по алфавиту, сохранение настроек', async () => {
        reg.renderReglamentCategories();
        expect($('#reglamentCategoryGrid').children).toHaveLength(2);
        document.body.insertAdjacentHTML('beforeend', '<select id="reglamentCategory"></select>');
        expect(await reg.saveCategoryInfo()).toBe(true);
        expect([...$('#reglamentCategory').options].map((o) => o.value)).toEqual(['', 'a', 'b']);
        expect((await store.getFromIndexedDB('preferences', 'cats')).data.a.title).toBe('Арбуз');
    });

    it('показывает только выбранную категорию, разметка в названии — текст', async () => {
        await add({ title: '<img src=x onerror=alert(1)>' });
        await add({ title: 'Другая', category: 'b' });
        await reg.showReglamentsForCategory('a');
        expect($('#currentCategoryTitle').textContent).toBe('Арбуз');
        expect(titles()).toEqual(['<img src=x onerror=alert(1)>']);
        expect($('#reglamentsContainer img')).toBeNull();
    });

    it('добавление: запись, теги, поиск, обновлённый список, чистая форма', async () => {
        await reg.showReglamentsForCategory('a');
        expect($('#reglamentsContainer').textContent).toContain('пока нет регламентов');
        await reg.showAddReglamentModal('a');
        await save({
            reglamentTitle: 'Новый',
            reglamentCategory: 'a',
            reglamentContent: 'Шаги',
            reglamentTags: 'фнс, срочно',
        });
        const [rec] = await reg.getAllReglaments();
        expect(rec).toMatchObject({ title: 'Новый', category: 'a', content: 'Шаги' });
        expect(rec.tags).toHaveLength(2);
        expect(titles()).toEqual(['Новый']);
        expect(updateSearchIndex).toHaveBeenCalledWith(
            'reglaments',
            rec.id,
            expect.anything(),
            'add',
            null,
        );
        expect($('#reglamentModal').classList.contains('hidden')).toBe(true);
        expect($('#reglamentTitle').value).toBe('');
    });

    it('без обязательных полей не сохраняет и оставляет окно', async () => {
        await reg.showAddReglamentModal('a');
        await save({ reglamentTitle: ' ', reglamentCategory: 'a', reglamentContent: 'Шаги' });
        expect(await reg.getAllReglaments()).toEqual([]);
        expect(showNotification).toHaveBeenCalledWith(expect.any(String), 'error');
        expect($('#saveReglamentBtn').disabled).toBe(false);
    });

    it('правка меняет ту же запись и сохраняет дату добавления', async () => {
        const id = await add({ dateAdded: '2026-01-01T00:00:00.000Z' });
        await reg.editReglament(id);
        expect($('#reglamentTitle').value).toBe('Возврат');
        await save({ reglamentTitle: 'Возврат 2' });
        expect(await reg.getAllReglaments()).toEqual([
            expect.objectContaining({
                id,
                title: 'Возврат 2',
                content: 'Порядок',
                dateAdded: '2026-01-01T00:00:00.000Z',
            }),
        ]);
    });

    it('удаление — только после подтверждения', async () => {
        const id = await add({});
        await reg.showReglamentsForCategory('a');
        confirm.mockResolvedValueOnce(false);
        $('[data-action="delete"]').click();
        await flush();
        expect(await reg.getAllReglaments()).toHaveLength(1);
        $('[data-action="delete"]').click();
        await flush();
        expect(await reg.getAllReglaments()).toEqual([]);
        expect($('#reglamentsContainer').textContent).toContain('пока нет регламентов');
        expect(updateSearchIndex).toHaveBeenCalledWith(
            'reglaments',
            id,
            expect.anything(),
            'delete',
        );
    });

    it('без базы: загрузка возвращает false, категория показывает ошибку', async () => {
        State.db = null;
        expect(await reg.loadReglaments()).toBe(false);
        expect(await reg.saveCategoryInfo()).toBe(false);
        await reg.showReglamentsForCategory('a');
        expect($('#reglamentsContainer').textContent).toContain('Не удалось загрузить');
    });
});
