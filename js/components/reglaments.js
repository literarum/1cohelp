'use strict';

/**
 * Компонент «Регламенты».
 * Модуль для работы с регламентами: CRUD операции, отображение, модальные окна.
 */

import { formatDate } from '../utils/datetime.js';
import { openBeside } from '../ui/modal-windows.js';
import { escapeHtml, linkify } from '../utils/html.js';
import { stripAppLinkTokens } from '../features/app-links.js';
import { mountRichTextEditor } from '../features/rich-text-engine.js';
import { exportReglamentPdf } from '../features/pdf-export.js';
import { renderRichTextInto, sanitizeBookmarkHtml } from '../features/bookmark-rich-text.js';
import { recordStoreEntityHistoryAfterSave } from '../history/store-record-history.js';
import { refreshModalEntityHistoryToolbar } from '../history/modal-entity-history.js';
import { formatTagsForInput, parseTagsFromUserString } from '../features/global-tags.js';
import { ui } from '../ui/kit/recipes.js';
import { EmptyState, Spinner } from '../ui/kit/feedback.js';
import { deleteAction, editAction, recordHtml } from '../ui/kit/record.js';
import { smartFilterItems } from '../features/smart-search.js';
import { htmlToLine } from '../utils/text.js';

// ========== Dependencies (будут инъектированы через setReglamentsDependencies) ==========
let State = null;
let categoryDisplayInfo = null;
let getFromIndexedDB = null;
let saveToIndexedDB = null;
let deleteFromIndexedDB = null;
let getAllFromIndexedDB = null;
let showNotification = null;
let applyCurrentView = null;
let isFavorite = null;
let getFavoriteButtonHTML = null;
let updateSearchIndex = null;
let getOrCreateModal = null;
let removeEscapeHandler = null;
let addEscapeHandler = null;
let toggleModalFullscreen = null;
let getVisibleModals = null;
let reglamentDetailModalConfig = null;
let reglamentModalConfigGlobal = null;
let handleViewToggleClick = null;
let showAppConfirm = null;
let CATEGORY_INFO_KEY = null;

/**
 * Устанавливает зависимости модуля регламентов
 * @param {Object} deps - Объект с зависимостями
 */
export function setReglamentsDependencies(deps) {
    if (deps.State) State = deps.State;
    if (deps.categoryDisplayInfo) categoryDisplayInfo = deps.categoryDisplayInfo;
    if (deps.getFromIndexedDB) getFromIndexedDB = deps.getFromIndexedDB;
    if (deps.saveToIndexedDB) saveToIndexedDB = deps.saveToIndexedDB;
    if (deps.deleteFromIndexedDB) deleteFromIndexedDB = deps.deleteFromIndexedDB;
    if (deps.getAllFromIndexedDB) getAllFromIndexedDB = deps.getAllFromIndexedDB;
    if (deps.showNotification) showNotification = deps.showNotification;
    if (deps.applyCurrentView) applyCurrentView = deps.applyCurrentView;
    if (deps.isFavorite) isFavorite = deps.isFavorite;
    if (deps.getFavoriteButtonHTML) getFavoriteButtonHTML = deps.getFavoriteButtonHTML;
    if (deps.updateSearchIndex) updateSearchIndex = deps.updateSearchIndex;
    if (deps.getOrCreateModal) getOrCreateModal = deps.getOrCreateModal;
    if (deps.removeEscapeHandler) removeEscapeHandler = deps.removeEscapeHandler;
    if (deps.addEscapeHandler) addEscapeHandler = deps.addEscapeHandler;
    if (deps.toggleModalFullscreen) toggleModalFullscreen = deps.toggleModalFullscreen;
    if (deps.getVisibleModals) getVisibleModals = deps.getVisibleModals;
    if (deps.reglamentDetailModalConfig)
        reglamentDetailModalConfig = deps.reglamentDetailModalConfig;
    if (deps.reglamentModalConfigGlobal)
        reglamentModalConfigGlobal = deps.reglamentModalConfigGlobal;
    if (deps.handleViewToggleClick) handleViewToggleClick = deps.handleViewToggleClick;
    if (deps.showAppConfirm) showAppConfirm = deps.showAppConfirm;
    if (deps.CATEGORY_INFO_KEY !== undefined) CATEGORY_INFO_KEY = deps.CATEGORY_INFO_KEY;
}

// ========== loadCategoryInfo / saveCategoryInfo (для настроек категорий) ==========

export async function loadCategoryInfo() {
    if (!State?.db) {
        console.warn('DB not ready, using default categories.');
        return;
    }
    try {
        const savedInfo = await getFromIndexedDB?.('preferences', CATEGORY_INFO_KEY);
        if (savedInfo && typeof savedInfo.data === 'object' && categoryDisplayInfo) {
            Object.assign(categoryDisplayInfo, savedInfo.data);
        }
    } catch (error) {
        console.error('Error loading reglament category info:', error);
    }
}

export async function saveCategoryInfo() {
    if (!State?.db) {
        console.error('Cannot save category info: DB not ready.');
        showNotification?.('Ошибка сохранения настроек категорий: База данных недоступна', 'error');
        return false;
    }
    try {
        await saveToIndexedDB('preferences', { id: CATEGORY_INFO_KEY, data: categoryDisplayInfo });
        populateReglamentCategoryDropdowns();
        console.log('Reglament category info saved successfully.');
        showNotification?.('Настройки категорий регламентов сохранены.', 'success');
        return true;
    } catch (error) {
        console.error('Error saving reglament category info:', error);
        showNotification?.('Ошибка сохранения настроек категорий', 'error');
        return false;
    }
}

// ========== Utility Functions ==========

/**
 * Заполняет выпадающие списки категорий регламентов
 */
export function populateReglamentCategoryDropdowns() {
    const selects = document.querySelectorAll('#reglamentCategory, #editReglamentCategory');
    selects.forEach((select) => {
        if (!select) return;

        const currentValue = select.value;
        select.innerHTML = '<option value="">Выберите категорию</option>';

        const fragment = document.createDocumentFragment();
        const categoriesForSelect =
            categoryDisplayInfo && typeof categoryDisplayInfo === 'object'
                ? categoryDisplayInfo
                : {};
        const sortedCategories = Object.entries(categoriesForSelect).sort(([, a], [, b]) =>
            a.title.localeCompare(b.title),
        );

        sortedCategories.forEach(([id, info]) => {
            const option = document.createElement('option');
            option.value = id;
            option.textContent = info.title;
            fragment.appendChild(option);
        });
        select.appendChild(fragment);

        if (currentValue) {
            select.value = currentValue;
        }
    });
}

// ========== Data Access Functions ==========

/**
 * Загружает регламенты из IndexedDB
 * @returns {Promise<boolean>} true если успешно
 */
export async function loadReglaments() {
    if (!State?.db) {
        console.warn(
            '[loadReglaments - CORRECTED] База данных не инициализирована. Загрузка регламентов невозможна.',
        );
        return false;
    }

    try {
        const reglaments = await getAllFromIndexedDB('reglaments');
        if (!reglaments || reglaments.length === 0) {
            console.log(
                "[loadReglaments - CORRECTED] Хранилище 'reglaments' пусто или не содержит данных. Дефолтные регламенты НЕ создаются.",
            );
        } else {
            console.log(
                `[loadReglaments - CORRECTED] В базе найдено ${reglaments.length} регламентов.`,
            );
        }
        return true;
    } catch (error) {
        console.error(
            '[loadReglaments - CORRECTED] Ошибка при доступе к хранилищу регламентов:',
            error,
        );
        return false;
    }
}

/**
 * Получает все регламенты из IndexedDB
 * @returns {Promise<Array>} Массив регламентов
 */
export async function getAllReglaments() {
    try {
        const reglaments = await getAllFromIndexedDB('reglaments');
        return reglaments || [];
    } catch (error) {
        console.error('Ошибка при получении всех регламентов:', error);
        return [];
    }
}

/**
 * Получает регламенты по категории
 * @param {string} category - ID категории
 * @returns {Promise<Array>} Массив регламентов категории
 */
export function getReglamentsByCategory(category) {
    return new Promise((resolve, reject) => {
        if (!State?.db) {
            console.error('База данных не инициализирована для getReglamentsByCategory');
            return reject('База данных не готова');
        }
        try {
            const transaction = State.db.transaction('reglaments', 'readonly');
            const store = transaction.objectStore('reglaments');
            const index = store.index('category');
            const request = index.getAll(category);

            request.onsuccess = (event) => {
                resolve(event.target.result || []);
            };
            request.onerror = (event) => {
                console.error("Ошибка запроса к индексу 'category':", event.target.error);
                reject(event.target.error);
            };
        } catch (error) {
            console.error('Ошибка при создании транзакции или доступе к хранилищу/индексу:', error);
            reject(error);
        }
    });
}

// ========== Render Functions ==========

const CATEGORY_TONES = { red: 'red', blue: 'blue', orange: 'orange', gray: 'gray' };
/** Сколько регламентов категории видно сразу; остальные — по кнопке «Показать все». */
const GROUP_PREVIEW = 6;
let reglamentQuery = '';
let groupsRenderId = 0;

/** Запись регламента: одинаковая в общем списке, в категории и в поиске. */
function createReglamentElement(reglament) {
    const el = document.createElement('div');
    const text = htmlToLine(stripAppLinkTokens(reglament.content || ''));
    const info = categoryDisplayInfo?.[reglament.category];
    el.className = 'reglament-item view-item rec';
    el.dataset.id = reglament.id;
    el.innerHTML = recordHtml({
        icon: `fas ${info?.icon || 'fa-file-lines'}`,
        tone: CATEGORY_TONES[info?.color] || 'gray',
        heading: 'h4',
        title: reglament.title,
        text: text.slice(0, 240),
        actions:
            editAction('edit-reglament-inline') +
            deleteAction('delete-reglament-inline') +
            getFavoriteButtonHTML(
                reglament.id,
                'reglament',
                'reglaments',
                reglament.title,
                text.slice(0, 100) + '...',
                isFavorite('reglament', String(reglament.id)),
            ),
        actionsClass: 'reglament-actions',
        action: 'view',
    });
    return el;
}

/**
 * Группа регламентов одной категории: заголовок открывает категорию целиком.
 * @param {string} categoryId
 * @param {{title: string}} info
 */
function createCategoryElement(categoryId, info) {
    const group = document.createElement('section');
    group.className = 'reglament-group rec-group';
    group.dataset.category = categoryId;
    group.innerHTML = `
        <div class="rec-group-head">
            <button type="button" class="rec-group-title" data-open-category title="Открыть категорию">
                <span>${escapeHtml(info.title)}</span><span class="rec-count"></span><i class="fas fa-chevron-right" aria-hidden="true"></i>
            </button>
            <button type="button" class="rec-link" data-add-to-category>Добавить</button>
        </div>
        <div class="rec-box"></div>`;
    return group;
}

/**
 * Рисует категории с их регламентами. Заголовки появляются сразу, записи — после чтения базы.
 */
export function renderReglamentCategories() {
    const grid = document.getElementById('reglamentCategoryGrid');
    if (!grid) {
        console.error('Category grid container (#reglamentCategoryGrid) not found.');
        return;
    }
    const ids = Object.keys(categoryDisplayInfo || {});
    const shown = [...grid.children].map((el) => el.dataset.category).filter(Boolean);
    if (ids.join('\n') !== shown.join('\n'))
        grid.replaceChildren(
            ...ids.map((id) => createCategoryElement(id, categoryDisplayInfo[id])),
        );
    void fillReglamentGroups(grid);
}

async function fillReglamentGroups(grid) {
    if (!State?.db) return;
    const renderId = ++groupsRenderId;
    let all;
    try {
        all = (await getAllReglaments()) || [];
    } catch (error) {
        console.error('Не удалось прочитать регламенты:', error);
        return;
    }
    if (renderId !== groupsRenderId) return;
    const found = reglamentQuery
        ? smartFilterItems(
              all,
              reglamentQuery,
              (r) => [
                  { text: String(r.title || ''), weight: 3 },
                  htmlToLine(stripAppLinkTokens(r.content || '')),
              ],
              { cacheKey: 'reglaments' },
          ).items
        : all;
    grid.querySelector('.rec-nothing')?.remove();
    // Категорию могли убрать или не передать при загрузке базы — такие регламенты не прячем.
    const known = categoryDisplayInfo || {};
    const lost = (r) => !Object.hasOwn(known, r.category);
    let other = grid.querySelector('[data-category=""]');
    if (all.some(lost)) {
        if (!other) {
            other = createCategoryElement('', { title: 'Без категории' });
            for (const b of other.querySelectorAll('button')) {
                b.removeAttribute('data-open-category');
                b.removeAttribute('title');
            }
            other.querySelector('.fa-chevron-right').remove();
            other.querySelector('.rec-link').remove();
            grid.append(other);
        }
    } else other?.remove();
    for (const group of grid.querySelectorAll('.reglament-group')) {
        const items = found.filter(
            group === other ? lost : (r) => r.category === group.dataset.category,
        );
        const box = group.querySelector('.rec-box');
        group.hidden = !!reglamentQuery && !items.length;
        group.querySelector('.rec-count').textContent = items.length;
        const visible = reglamentQuery || group === other ? items : items.slice(0, GROUP_PREVIEW);
        box.replaceChildren(...visible.map(createReglamentElement));
        group.querySelector('.rec-more')?.remove();
        if (!items.length) {
            box.innerHTML = '<p class="rec-note">Пока пусто.</p>';
        } else if (visible.length < items.length) {
            const more = document.createElement('button');
            more.type = 'button';
            more.className = 'rec-link rec-more';
            more.dataset.openCategory = '';
            more.textContent = `Показать все (${items.length})`;
            group.append(more);
        }
    }
    if (reglamentQuery && !found.length) {
        const nothing = EmptyState.create({
            icon: 'fa-magnifying-glass',
            title: 'Ничего не нашлось',
            text: 'Попробуйте другое слово или очистите поиск.',
        });
        nothing.classList.add('rec-nothing');
        grid.append(nothing);
    }
}

/** После правки или удаления: общий список показывает то, что лежит в базе. */
function refreshReglamentGroups() {
    const grid = document.getElementById('reglamentCategoryGrid');
    if (grid) void fillReglamentGroups(grid);
}

const EMPTY_CATEGORY_HTML =
    '<div class="py-6 text-gray-500 dark:text-gray-400 col-span-full text-center">В этой категории пока нет регламентов. <br> Вы можете <button class="bg-transparent text-primary hover:underline font-medium px-1 py-0.5 rounded" data-action="add-reglament-from-empty">добавить регламент</button> в эту категорию.</div>';

/**
 * Показывает регламенты для выбранной категории
 * @param {string} categoryId - ID категории
 */
export async function showReglamentsForCategory(categoryId) {
    const reglamentsContainer = document.getElementById('reglamentsContainer');
    const reglamentsListDiv = document.getElementById('reglamentsList');
    const currentCategoryTitleEl = document.getElementById('currentCategoryTitle');
    const categoryGridElement = document.getElementById('reglamentCategoryGrid');

    if (
        !reglamentsContainer ||
        !reglamentsListDiv ||
        !currentCategoryTitleEl ||
        !categoryGridElement
    ) {
        console.error('Ошибка: Не найдены ключевые элементы для отображения регламентов.');
        showNotification('Ошибка интерфейса регламентов', 'error');
        return;
    }

    const title = categoryDisplayInfo?.[categoryId]?.title || categoryId;
    currentCategoryTitleEl.textContent = title;

    categoryGridElement.classList.add('hidden');
    reglamentsListDiv.classList.remove('hidden');
    reglamentsListDiv.dataset.currentCategory = categoryId;

    reglamentsContainer.innerHTML =
        '<div class="text-center py-6 text-gray-500 dark:text-gray-400 col-span-full">Загрузка регламентов...</div>';

    if (reglamentsListDiv._reglamentActionHandler) {
        reglamentsListDiv.removeEventListener('click', reglamentsListDiv._reglamentActionHandler);
    }
    reglamentsListDiv._reglamentActionHandler = handleReglamentAction;
    reglamentsListDiv.addEventListener('click', reglamentsListDiv._reglamentActionHandler);

    try {
        const reglaments = await getReglamentsByCategory(categoryId);
        reglamentsContainer.innerHTML = '';

        if (!reglaments || reglaments.length === 0) {
            reglamentsContainer.innerHTML = EMPTY_CATEGORY_HTML;
            applyCurrentView('reglamentsContainer');
            return;
        }

        reglamentsContainer.replaceChildren(...reglaments.map(createReglamentElement));
        applyCurrentView('reglamentsContainer');
    } catch (error) {
        console.error(`Ошибка при загрузке регламентов для категории ${categoryId}:`, error);
        reglamentsContainer.innerHTML =
            '<div class="text-center py-6 text-red-500 col-span-full">Не удалось загрузить регламенты.</div>';
        showNotification('Ошибка загрузки регламентов', 'error');
    } finally {
        reglamentsListDiv.scrollTop = 0;
    }
}

// ========== Action Handlers ==========

/**
 * Обработчик действий с регламентами (просмотр, редактирование, удаление)
 * @param {Event} event - Событие клика
 */
export async function handleReglamentAction(event) {
    const target = event.target;

    if (target.closest('.toggle-favorite-btn')) {
        console.log('[handleReglamentAction] Click on favorite button detected, returning early.');
        return;
    }

    const addTrigger = target.closest('button[data-action="add-reglament-from-empty"]');
    if (addTrigger) {
        event.preventDefault();
        const reglamentsListDiv = document.getElementById('reglamentsList');
        const currentCategoryId = reglamentsListDiv?.dataset.currentCategory;
        showAddReglamentModal(currentCategoryId);
        return;
    }

    const reglamentItem = target.closest('.reglament-item[data-id]');
    if (!reglamentItem) return;

    const reglamentId = parseInt(reglamentItem.dataset.id);

    const actionButton = target.closest('button[data-action]');

    if (actionButton) {
        const action = actionButton.dataset.action;

        if (action === 'edit') {
            editReglament(reglamentId);
        } else if (action === 'delete') {
            const title = reglamentItem.querySelector('h4')?.title || `ID ${reglamentId}`;
            const confirmed = showAppConfirm
                ? await showAppConfirm({
                      title: 'Удаление регламента',
                      message: `Вы уверены, что хотите удалить регламент "${title}"?`,
                      confirmText: 'Удалить',
                      cancelText: 'Отмена',
                      tone: 'danger',
                  })
                : confirm(`Вы уверены, что хотите удалить регламент "${title}"?`);
            if (confirmed) {
                deleteReglamentFromList(reglamentId, reglamentItem);
            }
        }
    } else {
        showReglamentDetail(reglamentId);
    }
}

/**
 * Удаляет регламент из списка и IndexedDB
 * @param {number|string} reglamentId - ID регламента
 * @param {HTMLElement} reglamentItemElement - DOM-элемент регламента
 */
export async function deleteReglamentFromList(reglamentId, reglamentItemElement) {
    const numericId = parseInt(reglamentId, 10);
    if (isNaN(numericId)) {
        console.error('deleteReglamentFromList: Передан невалидный ID регламента:', reglamentId);
        if (typeof showNotification === 'function') {
            showNotification('Ошибка: Неверный ID регламента для удаления.', 'error');
        }
        return;
    }

    let reglamentToDelete = null;

    try {
        try {
            reglamentToDelete = await getFromIndexedDB('reglaments', numericId);
        } catch (fetchError) {
            console.warn(
                `Не удалось получить данные регламента ${numericId} перед удалением (для индекса):`,
                fetchError,
            );
        }

        await deleteFromIndexedDB('reglaments', numericId);
        console.log(`Регламент с ID ${numericId} успешно удален из IndexedDB.`);

        if (reglamentItemElement && reglamentItemElement.parentNode) {
            const parentContainer = reglamentItemElement.parentNode;
            reglamentItemElement.remove();
            console.log(`DOM-элемент регламента ${numericId} удален.`);

            if (
                parentContainer.id === 'reglamentsContainer' &&
                parentContainer.children.length === 0
            ) {
                parentContainer.innerHTML = EMPTY_CATEGORY_HTML;
                if (typeof applyCurrentView === 'function') {
                    applyCurrentView('reglamentsContainer');
                }
            }
        } else {
            console.warn(
                `DOM-элемент регламента ${numericId} не был предоставлен или уже удален. Список может потребовать полной перерисовки.`,
            );
            const reglamentsListDiv = document.getElementById('reglamentsList');
            const currentCategoryId = reglamentsListDiv?.dataset.currentCategory;
            if (currentCategoryId) {
                await showReglamentsForCategory(currentCategoryId);
            }
        }

        refreshReglamentGroups();
        if (typeof showNotification === 'function') {
            showNotification('Регламент успешно удален.', 'success');
        }

        if (reglamentToDelete && typeof updateSearchIndex === 'function') {
            await updateSearchIndex('reglaments', numericId, reglamentToDelete, 'delete');
            console.log(`Поисковый индекс обновлен (удаление) для регламента ID ${numericId}.`);
        } else if (typeof updateSearchIndex !== 'function') {
            console.warn('Функция updateSearchIndex не найдена. Поисковый индекс не обновлен.');
        } else if (!reglamentToDelete) {
            console.warn(
                `Данные удаленного регламента (reglamentToDelete) отсутствуют для ID ${numericId}. Поисковый индекс может быть не обновлен корректно.`,
            );
        }
    } catch (error) {
        console.error(`Ошибка при удалении регламента ID ${numericId}:`, error);
        if (typeof showNotification === 'function') {
            showNotification(
                'Ошибка при удалении регламента: ' + (error.message || 'Неизвестная ошибка'),
                'error',
            );
        }
        const reglamentsListDiv = document.getElementById('reglamentsList');
        const currentCategoryId = reglamentsListDiv?.dataset.currentCategory;
        if (currentCategoryId) {
            await showReglamentsForCategory(currentCategoryId);
        }
    }
}

// ========== Modal Functions ==========

/**
 * Показывает модальное окно деталей регламента
 * @param {number|string} reglamentId - ID регламента
 */
export async function showReglamentDetail(reglamentId) {
    if (typeof reglamentId !== 'number' && typeof reglamentId !== 'string') {
        console.error('showReglamentDetail: Invalid reglamentId provided:', reglamentId);
        showNotification('Ошибка: Неверный ID регламента.', 'error');
        return;
    }
    const numericId = parseInt(reglamentId, 10);
    if (isNaN(numericId)) {
        console.error('showReglamentDetail: Could not parse reglamentId to number:', reglamentId);
        showNotification('Ошибка: Неверный формат ID регламента.', 'error');
        return;
    }

    const modalId = 'reglamentDetailModal';
    const modalClassName =
        ui('overlay nested');

    const modalHTML = `
        <div class="flex items-center justify-center min-h-full">
            <div class="bg-white dark:bg-gray-800 rounded-lg shadow-xl w-[95%] max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
                <div class="flex-shrink-0 px-6 py-4 border-b border-gray-200 dark:border-gray-700">
                    <div class="flex justify-between items-center">
                        <h2 class="text-xl font-bold text-gray-800 dark:text-gray-100" id="reglamentDetailTitle">Детали регламента</h2>
                        <div class="flex items-center">
                            <div class="fav-btn-placeholder-modal-reglament mr-1"></div>
                            <button id="exportReglamentToPdfBtn" type="button" class="${ui('btn ghost icon', 'inline-block align-middle')}" title="Экспорт в PDF">
                                <i class="fas fa-file-pdf"></i>
                            </button>
                            <button id="toggleFullscreenReglamentDetailBtn" type="button" class="${ui('btn ghost icon', 'inline-block align-middle')}" title="Развернуть на весь экран">
                                <i class="fas fa-expand"></i>
                            </button>
                            <button class="${ui('btn plain none', 'close-detail-modal ml-1')}" aria-label="Закрыть">
                                <i class="fas fa-times text-xl"></i>
                            </button>
                        </div>
                    </div>
                </div>
                <div class="flex-1 overflow-y-auto p-6" id="reglamentDetailContent">
                    <p class="text-center text-gray-500 dark:text-gray-400">Загрузка данных...</p>
                </div>
                <div class="flex-shrink-0 px-6 py-4">
                    <div class="flex flex-col sm:flex-row justify-between items-center gap-3">
                        <span class="text-xs text-gray-500 dark:text-gray-400 text-center sm:text-left" id="reglamentDetailMeta"></span>
                        <div class="flex items-center gap-2 flex-shrink-0">
                            <button type="button" id="editReglamentFromDetailBtn" class="${ui('btn', 'text-sm font-medium inline-flex items-center')}">
                                <i class="fas fa-edit mr-1.5"></i> Редактировать
                            </button>
                            <button type="button" class="${ui('btn neutral', 'close-detail-modal text-sm font-medium')}">
                                Закрыть
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>`;

    const setupDetailModal = (modalElement, _isNew) => {
        const editButton = modalElement.querySelector('#editReglamentFromDetailBtn');
        if (editButton) {
            if (editButton._clickHandler) {
                editButton.removeEventListener('click', editButton._clickHandler);
            }
            editButton._clickHandler = () => {
                const currentId = modalElement.dataset.currentReglamentId;
                if (currentId) {
                    modalElement.classList.add('hidden');
                    removeEscapeHandler(modalElement);
                    if (getVisibleModals().filter((m) => m.id !== modalId).length === 0) {
                        document.body.classList.remove('modal-open');
                    }
                    editReglament(parseInt(currentId, 10));
                } else {
                    console.error(
                        'Не найден ID регламента для редактирования в dataset модального окна',
                    );
                    showNotification(
                        'Ошибка: Не удалось определить ID для редактирования.',
                        'error',
                    );
                }
            };
            editButton.addEventListener('click', editButton._clickHandler);
        } else {
            console.error(
                'Кнопка редактирования #editReglamentFromDetailBtn не найдена в модальном окне деталей',
            );
        }

        const fullscreenBtn = modalElement.querySelector('#toggleFullscreenReglamentDetailBtn');
        if (fullscreenBtn) {
            if (fullscreenBtn._fullscreenToggleHandler) {
                fullscreenBtn.removeEventListener('click', fullscreenBtn._fullscreenToggleHandler);
            }
            fullscreenBtn._fullscreenToggleHandler = () => {
                if (typeof toggleModalFullscreen === 'function') {
                    toggleModalFullscreen(
                        reglamentDetailModalConfig.modalId,
                        reglamentDetailModalConfig.buttonId,
                        reglamentDetailModalConfig.classToggleConfig,
                        reglamentDetailModalConfig.innerContainerSelector,
                        reglamentDetailModalConfig.contentAreaSelector,
                    );
                } else {
                    console.error('Функция toggleModalFullscreen не найдена!');
                    showNotification(
                        'Ошибка: Функция переключения полноэкранного режима недоступна.',
                        'error',
                    );
                }
            };
            fullscreenBtn.addEventListener('click', fullscreenBtn._fullscreenToggleHandler);
            console.log(
                `Fullscreen listener attached to ${reglamentDetailModalConfig.buttonId} for ${reglamentDetailModalConfig.modalId}.`,
            );
        } else {
            console.error(
                'Кнопка #toggleFullscreenReglamentDetailBtn не найдена в модальном окне деталей регламента!',
            );
        }

        const exportBtn = modalElement.querySelector('#exportReglamentToPdfBtn');
        if (exportBtn) {
            exportBtn.addEventListener('click', async () => {
                const id = Number(modalElement.dataset.currentReglamentId);
                const reglament = id ? await getFromIndexedDB('reglaments', id) : null;
                if (reglament) await exportReglamentPdf(reglament);
            });
        }

        // Обработчики для кнопок закрытия
        const closeModalHandler = (e) => {
            if (e) {
                e.preventDefault();
                e.stopPropagation();
            }
            modalElement.classList.add('hidden');
            if (typeof removeEscapeHandler === 'function') {
                removeEscapeHandler(modalElement);
            }
            if (getVisibleModals().filter((m) => m.id !== modalId).length === 0) {
                document.body.classList.remove('modal-open');
            }
        };
        modalElement.querySelectorAll('.close-detail-modal').forEach((btn) => {
            btn.removeEventListener('click', closeModalHandler);
            btn.addEventListener('click', closeModalHandler);
        });
    };

    const modal = getOrCreateModal(modalId, modalClassName, modalHTML, setupDetailModal);
    // Окно уже показывает другой регламент — он остаётся рядом отдельным окном.
    openBeside(modal, numericId);
    const titleElement = modal.querySelector('#reglamentDetailTitle');
    const contentElement = modal.querySelector('#reglamentDetailContent');
    const metaElement = modal.querySelector('#reglamentDetailMeta');
    const editButton = modal.querySelector('#editReglamentFromDetailBtn');

    const favoriteButtonContainer = modal.querySelector('.fav-btn-placeholder-modal-reglament');

    if (titleElement) titleElement.textContent = 'Загрузка регламента...';
    if (contentElement)
        contentElement.innerHTML =
            '<p class="text-center text-gray-500 dark:text-gray-400">Загрузка данных...</p>';
    if (metaElement) metaElement.textContent = '';
    if (editButton) editButton.disabled = true;
    modal.dataset.currentReglamentId = String(numericId);

    modal.classList.remove('hidden');
    document.body.classList.add('modal-open');

    try {
        const reglament = await getFromIndexedDB('reglaments', numericId);

        if (!reglament) {
            if (titleElement) titleElement.textContent = 'Ошибка';
            if (contentElement)
                contentElement.innerHTML = `<p class="text-red-500 text-center font-semibold">Регламент с ID ${numericId} не найден.</p>`;
            showNotification('Регламент не найден', 'error');
            if (editButton) editButton.disabled = true;
            return;
        }

        if (favoriteButtonContainer) {
            const isFav = isFavorite('reglament', String(reglament.id));
            const favButtonHTML = getFavoriteButtonHTML(
                reglament.id,
                'reglament',
                'reglaments',
                reglament.title,
                stripAppLinkTokens(reglament.content || '').substring(0, 100) + '...',
                isFav,
            );
            favoriteButtonContainer.innerHTML = favButtonHTML;
        }

        if (titleElement) titleElement.textContent = reglament.title || 'Без заголовка';

        if (contentElement) {
            try {
                contentElement.innerHTML = '';
                if (reglament.contentHtml) {
                    // Оформленный текст — тем же видом, что и в редакторе (единый движок).
                    const view = document.createElement('div');
                    view.className = 'reglament-rich-view text-sm';
                    renderRichTextInto(view, {
                        html: reglament.contentHtml,
                        text: reglament.content,
                        empty: 'Содержимое отсутствует.',
                    });
                    contentElement.appendChild(view);
                } else {
                    const preElement = document.createElement('pre');
                    preElement.className = 'whitespace-pre-wrap break-words text-sm font-sans';
                    preElement.style.fontSize = '102%';
                    // Ссылки (https://…, почта и внутренние ссылки приложения) — кликабельные.
                    if (reglament.content) preElement.innerHTML = linkify(reglament.content);
                    else preElement.textContent = 'Содержимое отсутствует.';
                    contentElement.appendChild(preElement);
                }
            } catch (error) {
                console.error('Error setting reglament content:', error);
                contentElement.textContent = 'Ошибка отображения содержимого.';
            }
        }

        if (metaElement) {
            const categoryInfo = reglament.category
                ? categoryDisplayInfo?.[reglament.category]
                : null;
            const categoryName = categoryInfo
                ? categoryInfo.title
                : reglament.category || 'Без категории';
            const dateAdded = formatDate(reglament.dateAdded, 'Неизвестно');
            const dateUpdated = formatDate(reglament.dateUpdated, null);

            let metaParts = [
                `ID: ${reglament.id}`,
                `Категория: ${categoryName}`,
                `Добавлен: ${dateAdded}`,
            ];
            if (dateUpdated && dateUpdated !== dateAdded) {
                metaParts.push(`Обновлен: ${dateUpdated}`);
            }
            metaElement.textContent = metaParts.join(' | ');
        }

        if (editButton) editButton.disabled = false;
    } catch (error) {
        console.error(`Error fetching or displaying reglament ${numericId}:`, error);
        if (titleElement) titleElement.textContent = 'Ошибка загрузки';
        if (contentElement)
            contentElement.innerHTML = `<p class="text-red-500 text-center font-semibold">Не удалось загрузить регламент.</p>`;
        showNotification('Ошибка при загрузке регламента', 'error');
        if (editButton) editButton.disabled = true;
    }
}

/**
 * Показывает модальное окно добавления/редактирования регламента
 * @param {string|null} currentCategoryId - ID текущей категории
 */
export async function showAddReglamentModal(currentCategoryId = null) {
    const modalId = 'reglamentModal';
    const modalClassName =
        ui('overlay');
    const modalHTML = `
                <div class="bg-white dark:bg-gray-800 rounded-lg shadow-xl w-[95%] max-w-5xl h-[90vh] flex flex-col overflow-hidden p-2 modal-inner-container">
                    <div class="flex-shrink-0 px-6 py-4 border-b border-gray-200 dark:border-gray-700">
                        <div class="flex justify-between items-center">
                            <h2 class="text-xl font-bold" id="reglamentModalTitle">Добавить регламент</h2>
                            <div class="flex items-center gap-1">
                                <button type="button" id="reglamentModalUndoBtn" disabled class="${ui('btn ghost icon', 'inline-block align-middle')}" title="Предыдущая сохранённая версия (Ctrl+Shift+U)" aria-label="Откат к предыдущей сохранённой версии"><i class="fas fa-undo" aria-hidden="true"></i></button>
                                <button type="button" id="reglamentModalRedoBtn" disabled class="${ui('btn ghost icon', 'inline-block align-middle')}" title="Следующая сохранённая версия (Ctrl+Shift+R)" aria-label="Повтор отменённой версии"><i class="fas fa-redo" aria-hidden="true"></i></button>
                                <button id="toggleFullscreenReglamentBtn" type="button" class="${ui('btn ghost icon', 'inline-block align-middle')}" title="Развернуть на весь экран">
                                    <i class="fas fa-expand"></i>
                                </button>
                                <button class="${ui('btn ghost icon', 'close-modal inline-block align-middle')}" aria-label="Закрыть">
                                    <i class="fas fa-times text-xl"></i>
                                </button>
                            </div>
                        </div>
                    </div>
                    <div class="flex-1 overflow-y-auto p-6 modal-content-area">
                        <form id="reglamentForm" class="h-full flex flex-col">
                            <input type="hidden" id="reglamentId" name="reglamentId">
                            <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                                <div>
                                    <label class="block text-sm font-medium mb-1" for="reglamentTitle">Название</label>
                                    <input type="text" id="reglamentTitle" name="reglamentTitle" required class="${ui('field muted', 'w-full text-base')}">
                                </div>
                                <div>
                                    <label class="block text-sm font-medium mb-1" for="reglamentCategory">Категория</label>
                                    <select id="reglamentCategory" name="reglamentCategory" required class="${ui('field muted', 'w-full text-base')}">
                                        <option value="">Выберите категорию</option>
                                    </select>
                                </div>
                            </div>
                            <div class="mb-4 flex-1 flex flex-col">
                                <label class="block text-sm font-medium mb-1" for="reglamentContent">Содержание</label>
                                <textarea id="reglamentContent" name="reglamentContent" required class="${ui('field muted', 'w-full flex-1 text-base resize-none')}"></textarea>
                            </div>
                            <div class="mb-4">
                                <label class="block text-sm font-medium mb-1" for="reglamentTags">Теги (через запятую)</label>
                                <input type="text" id="reglamentTags" name="reglamentTags" autocomplete="off" class="${ui('field muted', 'w-full text-base')}" placeholder="например: фнс, срочно" />
                                <p class="text-xs text-gray-500 dark:text-gray-400 mt-1">В глобальном поиске: <span class="font-mono">#тег</span></p>
                            </div>
                        </form>
                    </div>
                    <div class="flex-shrink-0 px-6 py-4">
                        <div class="flex justify-end">
                            <button type="button" class="${ui('btn neutral', 'cancel-modal mr-2')}">
                                Отмена
                            </button>
                            <button type="submit" form="reglamentForm" id="saveReglamentBtn" class="${ui('btn')}">
                                <i class="fas fa-save mr-1"></i> Сохранить
                            </button>
                        </div>
                    </div>
                </div>
            `;

    const setupModalSpecifics = (modalElement, isNew) => {
        const form = modalElement.querySelector('#reglamentForm');
        const titleInput = form.elements.reglamentTitle;
        const categorySelect = form.elements.reglamentCategory;
        const contentTextarea = form.elements.reglamentContent;
        const idInput = form.elements.reglamentId;
        const saveButton = modalElement.querySelector('#saveReglamentBtn');
        const modalTitleEl = modalElement.querySelector('#reglamentModalTitle');
        // Содержание — в едином редакторе форматирования; в форме остаются обычный текст
        // (reglamentContent — поиск, превью карточек) и разметка (reglamentContentHtml).
        try {
            mountRichTextEditor(contentTextarea, {
                htmlName: 'reglamentContentHtml',
                editorId: 'reglamentContentEditor',
                ariaLabel: 'Содержание регламента',
                toolbarLabel: 'Форматирование регламента',
                placeholder: 'Текст регламента: порядок действий, формулировки, исключения',
                storeKey: '_reglamentEditor',
                className: 'reglament-rich-editor',
            });
        } catch (editorError) {
            console.warn('[reglaments] редактор форматирования не подключён:', editorError);
        }

        if (!form.dataset.submitHandlerAttached) {
            form.addEventListener('submit', async (e) => {
                e.preventDefault();
                if (saveButton) {
                    saveButton.disabled = true;
                    saveButton.innerHTML =
                        `${Spinner.html({ class: 'mr-1' })} Сохранение...`;
                }

                const title = titleInput.value.trim();
                const category = categorySelect.value;
                const content = contentTextarea.value.trim();
                const reglamentId = idInput.value;
                const tagsList = parseTagsFromUserString(
                    form.elements.reglamentTags && form.elements.reglamentTags.value
                        ? form.elements.reglamentTags.value
                        : '',
                );

                if (!title || !category || !content) {
                    if (typeof showNotification === 'function') {
                        showNotification(
                            'Пожалуйста, заполните все обязательные поля (Название, Категория, Содержание)',
                            'error',
                        );
                    } else {
                        alert('Пожалуйста, заполните все обязательные поля.');
                    }
                    if (saveButton) {
                        saveButton.disabled = false;
                        saveButton.innerHTML = `<i class="fas fa-save mr-1"></i> ${
                            reglamentId ? 'Сохранить изменения' : 'Сохранить'
                        }`;
                    }
                    return;
                }

                const newData = { title, category, content };
                const contentHtml = sanitizeBookmarkHtml(
                    form.elements.reglamentContentHtml?.value || '',
                );
                if (contentHtml) newData.contentHtml = contentHtml;
                if (tagsList.length > 0) newData.tags = tagsList;
                const isEditing = !!reglamentId;
                let oldData = null;
                let finalId = null;
                const timestamp = new Date().toISOString();

                try {
                    if (isEditing) {
                        newData.id = parseInt(reglamentId, 10);
                        finalId = newData.id;
                        try {
                            oldData = await getFromIndexedDB('reglaments', newData.id);
                            newData.dateAdded = oldData?.dateAdded || timestamp;
                        } catch (fetchError) {
                            console.warn(
                                `Не удалось получить старые данные регламента (${newData.id}):`,
                                fetchError,
                            );
                            newData.dateAdded = timestamp;
                        }
                        newData.dateUpdated = timestamp;
                    } else {
                        newData.dateAdded = timestamp;
                    }

                    const savedResult = await saveToIndexedDB('reglaments', newData);
                    if (!isEditing) {
                        finalId = savedResult;
                        newData.id = finalId;
                    }

                    if (isEditing && oldData) {
                        try {
                            const newFromDb = await getFromIndexedDB('reglaments', finalId);
                            await recordStoreEntityHistoryAfterSave({
                                storeName: 'reglaments',
                                recordId: finalId,
                                oldRecord: oldData,
                                newRecord: newFromDb,
                            });
                        } catch (histErr) {
                            console.warn('[reglaments] entity history:', histErr);
                        }
                    }

                    console.log(
                        `Регламент ${finalId} ${isEditing ? 'обновлен' : 'добавлен'} успешно.`,
                    );

                    if (typeof updateSearchIndex === 'function') {
                        updateSearchIndex(
                            'reglaments',
                            finalId,
                            newData,
                            isEditing ? 'update' : 'add',
                            oldData,
                        )
                            .then(() =>
                                console.log(
                                    `Обновление индекса для регламента (${finalId}) успешно завершено.`,
                                ),
                            )
                            .catch((indexError) => {
                                console.error(
                                    `Ошибка фонового обновления поискового индекса для регламента ${finalId}:`,
                                    indexError,
                                );
                                if (typeof showNotification === 'function') {
                                    showNotification(
                                        'Ошибка обновления поискового индекса.',
                                        'warning',
                                    );
                                }
                            });
                    } else {
                        console.warn('Функция updateSearchIndex недоступна.');
                    }

                    if (typeof showNotification === 'function') {
                        showNotification(
                            isEditing ? 'Регламент успешно обновлен' : 'Регламент успешно добавлен',
                            'success',
                        );
                    }

                    refreshReglamentGroups();
                    const reglamentsListDiv = document.getElementById('reglamentsList');
                    if (reglamentsListDiv && !reglamentsListDiv.classList.contains('hidden')) {
                        const displayedCategoryId = reglamentsListDiv.dataset.currentCategory;
                        if (displayedCategoryId === category) {
                            console.log(`Обновление списка регламентов для категории ${category}.`);
                            await showReglamentsForCategory(category);
                        }
                    }

                    modalElement.classList.add('hidden');
                    if (typeof removeEscapeHandler === 'function') {
                        removeEscapeHandler(modalElement);
                    }
                    form.reset();
                    idInput.value = '';
                    if (modalTitleEl) modalTitleEl.textContent = 'Добавить регламент';
                    if (saveButton) {
                        saveButton.innerHTML = '<i class="fas fa-save mr-1"></i> Сохранить';
                    }
                    if (getVisibleModals().length === 0) {
                        document.body.classList.remove('modal-open');
                    }
                } catch (error) {
                    console.error(
                        `Ошибка при ${isEditing ? 'обновлении' : 'добавлении'} регламента:`,
                        error,
                    );
                    if (typeof showNotification === 'function') {
                        showNotification(
                            `Ошибка сохранения регламента: ${error.message || error}`,
                            'error',
                        );
                    }
                } finally {
                    if (saveButton) {
                        saveButton.disabled = false;
                    }
                }
            });
            form.dataset.submitHandlerAttached = 'true';
            console.log('Обработчик submit для регламента привязан.');
        }

        const fullscreenBtn = modalElement.querySelector('#toggleFullscreenReglamentBtn');
        if (fullscreenBtn && !fullscreenBtn.dataset.fullscreenListenerAttached) {
            fullscreenBtn.addEventListener('click', () => {
                if (typeof toggleModalFullscreen === 'function') {
                    toggleModalFullscreen(
                        reglamentModalConfigGlobal.modalId,
                        reglamentModalConfigGlobal.buttonId,
                        reglamentModalConfigGlobal.classToggleConfig,
                        reglamentModalConfigGlobal.innerContainerSelector,
                        reglamentModalConfigGlobal.contentAreaSelector,
                    );
                } else {
                    console.error('Функция toggleModalFullscreen не найдена!');
                    if (typeof showNotification === 'function') {
                        showNotification(
                            'Ошибка: Функция переключения полноэкранного режима недоступна.',
                            'error',
                        );
                    }
                }
            });
            fullscreenBtn.dataset.fullscreenListenerAttached = 'true';
            console.log('Обработчик fullscreen для регламента привязан.');
        } else if (!fullscreenBtn && isNew) {
            console.error(
                'Кнопка #toggleFullscreenReglamentBtn не найдена в новом модальном окне регламента.',
            );
        }

        // Обработчики для кнопок закрытия
        const closeModalHandler = (e) => {
            if (e) {
                e.preventDefault();
                e.stopPropagation();
            }
            modalElement.classList.add('hidden');
            if (typeof removeEscapeHandler === 'function') {
                removeEscapeHandler(modalElement);
            }
            form.reset();
            idInput.value = '';
            if (modalTitleEl) modalTitleEl.textContent = 'Добавить регламент';
            if (saveButton) {
                saveButton.innerHTML = '<i class="fas fa-save mr-1"></i> Сохранить';
            }
            if (getVisibleModals().length === 0) {
                document.body.classList.remove('modal-open');
            }
        };
        modalElement.querySelectorAll('.close-modal, .cancel-modal').forEach((btn) => {
            btn.removeEventListener('click', closeModalHandler);
            btn.addEventListener('click', closeModalHandler);
        });
    };

    try {
        const modal = getOrCreateModal(modalId, modalClassName, modalHTML, setupModalSpecifics);
        const categorySelect = modal.querySelector('#reglamentCategory');
        const titleInput = modal.querySelector('#reglamentTitle');
        const form = modal.querySelector('#reglamentForm');
        const idInput = modal.querySelector('#reglamentId');
        const saveBtn = modal.querySelector('#saveReglamentBtn');
        const modalTitleEl = modal.querySelector('#reglamentModalTitle');

        if (!categorySelect || !titleInput || !form || !idInput || !saveBtn || !modalTitleEl) {
            console.error(
                'Не удалось найти все необходимые элементы в модальном окне регламента после getOrCreateModal.',
            );
            if (typeof showNotification === 'function') {
                showNotification('Ошибка инициализации окна добавления регламента.', 'error');
            }
            return;
        }

        form.reset();
        idInput.value = '';
        modalTitleEl.textContent = 'Добавить регламент';
        saveBtn.disabled = false;
        saveBtn.innerHTML = '<i class="fas fa-save mr-1"></i> Сохранить';
        saveBtn.setAttribute('form', 'reglamentForm');

        if (categorySelect) {
            while (categorySelect.options.length > 1) {
                categorySelect.remove(1);
            }
            try {
                populateReglamentCategoryDropdowns();
                console.log('Список категорий регламента обновлен в showAddReglamentModal.');

                if (currentCategoryId) {
                    const optionExists = categorySelect.querySelector(
                        `option[value="${currentCategoryId}"]`,
                    );
                    if (optionExists) {
                        categorySelect.value = currentCategoryId;
                        console.log(`Установлена категория по умолчанию: ${currentCategoryId}`);
                    } else {
                        console.warn(
                            `Переданный ID категории ${currentCategoryId} не найден в списке.`,
                        );
                        categorySelect.value = '';
                    }
                } else {
                    categorySelect.value = '';
                }
            } catch (error) {
                console.error('Ошибка при заполнении категорий регламента:', error);
                if (typeof showNotification === 'function') {
                    showNotification('Не удалось загрузить список категорий.', 'error');
                }
            }
        }

        modal.classList.remove('hidden');
        document.body.classList.add('modal-open');

        if (typeof addEscapeHandler === 'function') {
            addEscapeHandler(modal);
        } else {
            console.warn('Функция addEscapeHandler не найдена.');
        }

        if (titleInput) {
            titleInput.focus();
        }

        refreshModalEntityHistoryToolbar('reglamentModal').catch(() => {});
    } catch (error) {
        console.error('Ошибка при показе модального окна добавления регламента:', error);
        if (typeof showNotification === 'function') {
            showNotification(
                `Не удалось открыть окно добавления регламента: ${error.message || error}`,
                'error',
            );
        }
    }
}

/**
 * Открывает модальное окно редактирования регламента
 * @param {number} id - ID регламента для редактирования
 */
export async function editReglament(id) {
    try {
        const reglament = await getFromIndexedDB('reglaments', id);
        if (!reglament) {
            if (typeof showNotification === 'function') {
                showNotification('Регламент не найден', 'error');
            } else {
                console.error('Регламент не найден, и функция showNotification недоступна.');
            }
            return;
        }

        await showAddReglamentModal(reglament.category);

        const modal = document.getElementById('reglamentModal');
        if (!modal) {
            console.error(
                'Окно регламента не найдено после вызова showAddReglamentModal в editReglament.',
            );
            return;
        }

        const form = modal.querySelector('#reglamentForm');
        const titleInput = modal.querySelector('#reglamentTitle');
        const categorySelect = modal.querySelector('#reglamentCategory');
        const contentTextarea = modal.querySelector('#reglamentContent');
        const idInput = modal.querySelector('#reglamentId');
        const saveButton = modal.querySelector('#saveReglamentBtn');
        const modalTitle = modal.querySelector('#reglamentModalTitle');

        if (
            !form ||
            !titleInput ||
            !categorySelect ||
            !contentTextarea ||
            !idInput ||
            !saveButton ||
            !modalTitle
        ) {
            console.error(
                'Не все элементы найдены в модальном окне для редактирования регламента.',
            );
            if (typeof showNotification === 'function') {
                showNotification(
                    'Ошибка интерфейса: не найдены элементы окна редактирования.',
                    'error',
                );
            }
            modal.classList.add('hidden');
            if (typeof removeEscapeHandler === 'function') {
                removeEscapeHandler(modal);
            }
            return;
        }

        modalTitle.textContent = 'Редактировать регламент';
        saveButton.innerHTML = '<i class="fas fa-save mr-1"></i> Сохранить изменения';
        saveButton.disabled = false;

        idInput.value = reglament.id;
        titleInput.value = reglament.title || '';
        contentTextarea.value = reglament.content || '';
        form._reglamentEditor?.setContent({
            text: reglament.content || '',
            html: reglament.contentHtml || '',
        });
        const regTags = modal.querySelector('#reglamentTags');
        if (regTags) regTags.value = formatTagsForInput(reglament.tags);

        if (categorySelect.querySelector(`option[value="${reglament.category}"]`)) {
            categorySelect.value = reglament.category;
        } else {
            console.warn(
                `Категория ID ${reglament.category} для регламента ${id} не найдена в списке при редактировании.`,
            );
            categorySelect.value = '';
        }
        titleInput.focus();

        refreshModalEntityHistoryToolbar('reglamentModal').catch(() => {});
    } catch (error) {
        console.error('Ошибка при загрузке или отображении регламента для редактирования:', error);
        if (typeof showNotification === 'function') {
            showNotification(
                `Ошибка открытия окна редактирования: ${error.message || error}`,
                'error',
            );
        }
    }
}

// ========== System Initialization ==========

/**
 * Инициализирует систему регламентов
 */
export function initReglamentsSystem() {
    const addReglamentBtnOriginal = document.getElementById('addReglamentBtn');
    const categoryGrid = document.getElementById('reglamentCategoryGrid');
    const reglamentsListDiv = document.getElementById('reglamentsList');
    const backToCategoriesBtn = document.getElementById('backToCategories');
    const globalReglamentActionsBar = document.getElementById('globalReglamentActionsBar');

    if (!categoryGrid || !reglamentsListDiv || !globalReglamentActionsBar) {
        console.error(
            'Критически важные элементы для системы регламентов не найдены. Инициализация прервана.',
        );
        return;
    }

    if (!categoryGrid.dataset.sectionId) {
        categoryGrid.dataset.sectionId = 'reglamentCategoryGrid';
    }
    if (!categoryGrid.dataset.defaultView) {
        categoryGrid.dataset.defaultView = 'cards';
    }
    const reglamentsContainer = document.getElementById('reglamentsContainer');
    if (reglamentsContainer) {
        if (!reglamentsContainer.dataset.sectionId) {
            reglamentsContainer.dataset.sectionId = 'reglamentsContainer';
        }
        if (!reglamentsContainer.dataset.defaultView) {
            reglamentsContainer.dataset.defaultView = 'list';
        }
    }

    if (addReglamentBtnOriginal) {
        addReglamentBtnOriginal.addEventListener('click', () => {
            const currentCategoryId =
                reglamentsListDiv && !reglamentsListDiv.classList.contains('hidden')
                    ? reglamentsListDiv.dataset.currentCategory
                    : null;
            showAddReglamentModal(currentCategoryId);
        });
    } else {
        console.error('Кнопка #addReglamentBtn не найдена!');
    }

    renderReglamentCategories();
    if (typeof applyCurrentView === 'function') {
        applyCurrentView('reglamentCategoryGrid');
    }

    populateReglamentCategoryDropdowns();

    categoryGrid.addEventListener('click', (event) => {
        const categoryId = event.target.closest('.reglament-group')?.dataset.category;
        if (event.target.closest('[data-open-category]')) void showReglamentsForCategory(categoryId);
        else if (event.target.closest('[data-add-to-category]')) void showAddReglamentModal(categoryId);
        else void handleReglamentAction(event);
    });
    const searchInput = document.getElementById('reglamentSearchInput');
    searchInput?.addEventListener('input', () => {
        reglamentQuery = searchInput.value.trim();
        // Поиск идёт по всем категориям: из открытой категории возвращаемся к общему списку.
        if (!reglamentsListDiv.classList.contains('hidden')) backToCategoriesBtn?.click();
        else void fillReglamentGroups(categoryGrid);
    });

    if (backToCategoriesBtn) {
        backToCategoriesBtn.addEventListener('click', () => {
            if (reglamentsListDiv) {
                reglamentsListDiv.classList.add('hidden');
                delete reglamentsListDiv.dataset.currentCategory;
            }
            categoryGrid.classList.remove('hidden');
            void fillReglamentGroups(categoryGrid);

            if (typeof applyCurrentView === 'function') {
                applyCurrentView('reglamentCategoryGrid');
            }

            const reglamentsContainer = document.getElementById('reglamentsContainer');
            if (reglamentsContainer) reglamentsContainer.innerHTML = '';
            const currentCategoryTitle = document.getElementById('currentCategoryTitle');
            if (currentCategoryTitle) currentCategoryTitle.textContent = '';
        });
    } else {
        console.error('Кнопка #backToCategories не найдена!');
    }

    const viewTogglesInGlobalBar = globalReglamentActionsBar.querySelectorAll('.view-toggle');
    viewTogglesInGlobalBar.forEach((button) => {
        if (button._clickHandlerReglaments) {
            button.removeEventListener('click', button._clickHandlerReglaments);
        }
        button._clickHandlerReglaments = (event) => {
            handleViewToggleClick(event);
        };
        button.addEventListener('click', button._clickHandlerReglaments);
    });
    console.log('Система регламентов инициализирована.');
}
