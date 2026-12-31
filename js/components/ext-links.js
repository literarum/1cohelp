'use strict';

/**
 * Компонент «Внешние ресурсы».
 * Содержит функции для работы с внешними ссылками.
 */

import { deleteAction, editAction, recordHtml } from '../ui/kit/record.js';
import { linkify } from '../utils/html.js';
import { getAllFromIndexedDB } from '../db/indexeddb.js';
import { folderColorStyle } from '../utils/folder-colors.js';
import { NotificationService } from '../services/notification.js';
import { EmptyState } from '../ui/kit/feedback.js';

// Цвета категорий: палитра + произвольный #rrggbb (js/utils/folder-colors.js), отрисовка через --fc

// ============================================================================
// ЗАВИСИМОСТИ
// ============================================================================

let isFavorite = null;
let getFavoriteButtonHTML = null;
let showNotification = null;
let State = null;
let applyCurrentView = null;
let _debounce = null;
let _filterExtLinks = null;
let _setupClearButton = null;
let _showAddEditExtLinkModal = null;
let _showOrganizeExtLinkCategoriesModal = null;
let _handleExtLinkAction = null;
let _handleViewToggleClick = null;

/**
 * Устанавливает зависимости для компонента внешних ссылок
 */
export function setExtLinksDependencies(deps) {
    if (deps.isFavorite !== undefined) isFavorite = deps.isFavorite;
    if (deps.getFavoriteButtonHTML !== undefined)
        getFavoriteButtonHTML = deps.getFavoriteButtonHTML;
    if (deps.showNotification !== undefined) showNotification = deps.showNotification;
    if (deps.State !== undefined) State = deps.State;
    if (deps.applyCurrentView !== undefined) applyCurrentView = deps.applyCurrentView;
    if (deps.debounce !== undefined) _debounce = deps.debounce;
    if (deps.filterExtLinks !== undefined) _filterExtLinks = deps.filterExtLinks;
    if (deps.setupClearButton !== undefined) _setupClearButton = deps.setupClearButton;
    if (deps.showAddEditExtLinkModal !== undefined)
        _showAddEditExtLinkModal = deps.showAddEditExtLinkModal;
    if (deps.showOrganizeExtLinkCategoriesModal !== undefined)
        _showOrganizeExtLinkCategoriesModal = deps.showOrganizeExtLinkCategoriesModal;
    if (deps.handleExtLinkAction !== undefined) _handleExtLinkAction = deps.handleExtLinkAction;
    if (deps.handleViewToggleClick !== undefined)
        _handleViewToggleClick = deps.handleViewToggleClick;
}

// ============================================================================
// ОСНОВНЫЕ ФУНКЦИИ
// ============================================================================

/**
 * Получает все внешние ссылки из базы данных
 */
export async function getAllExtLinks() {
    try {
        console.log("[getAllExtLinks] Вызов getAllFromIndexedDB('extLinks')...");
        const links = await getAllFromIndexedDB('extLinks');
        console.log(`[getAllExtLinks] Получено ${links?.length ?? 0} внешних ссылок.`);
        return links || [];
    } catch (error) {
        console.error('Ошибка в функции getAllExtLinks при получении внешних ссылок:', error);
        if (typeof showNotification === 'function') {
            showNotification('Не удалось получить список внешних ресурсов', 'error');
        } else if (NotificationService && NotificationService.add) {
            NotificationService.add('Не удалось получить список внешних ресурсов', 'error');
        }
        return [];
    }
}

/**
 * Создает DOM элемент внешней ссылки
 */
export function createExtLinkElement(link, categoryMap = {}) {
    if (!link || typeof link !== 'object' || typeof link.id === 'undefined') {
        console.warn('createExtLinkElement: передан невалидный объект link.', link);
        return null;
    }

    const linkElement = document.createElement('div');
    linkElement.dataset.id = String(link.id);
    linkElement.dataset.category = link.category || '';

    let categoryData = null;
    if (link.category !== null && link.category !== undefined) {
        categoryData = categoryMap[link.category] || categoryMap[String(link.category)] || null;

        if (!categoryData && typeof link.category === 'string') {
            const legacyKey = link.category.toLowerCase();
            const legacyKeyToNameMap = {
                docs: 'документация',
                gov: 'гос. сайты',
                gos: 'гос.сайты',
                tools: 'инструменты',
                other: 'прочее',
            };
            const targetName = legacyKeyToNameMap[legacyKey] || legacyKey;
            const normalizedTargetName = targetName.replace(/\s+/g, '').toLowerCase();

            for (const key in categoryMap) {
                const candidateName = String(categoryMap[key].name || '').toLowerCase();
                const normalizedCandidateName = candidateName.replace(/\s+/g, '');
                if (
                    candidateName === targetName ||
                    normalizedCandidateName === normalizedTargetName
                ) {
                    categoryData = categoryMap[key];
                    break;
                }
            }
        }
    }

    if (categoryData && !categoryData.color) {
        const normalizedName = String(categoryData.name || '')
            .toLowerCase()
            .replace(/\s+/g, '');
        if (normalizedName.includes('гос.сайты') || normalizedName.includes('госсайты')) {
            categoryData.color = 'blue';
        }
    }

    const categoryDisplayName = categoryData
        ? categoryData.name
        : link.category != null
          ? `Категория (ID: ${link.category})`
          : '';
    let host = '';
    let cardClickOpensUrl = false;
    let urlForHref = '#';
    try {
        let fixedUrl = String(link.url).trim();
        if (fixedUrl && !fixedUrl.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:)/i) && fixedUrl.includes('.')) {
            if (!fixedUrl.startsWith('//')) {
                fixedUrl = 'https://' + fixedUrl;
            }
        }
        urlForHref = new URL(fixedUrl).href;
        host = new URL(urlForHref).hostname.replace(/^www\./, '');
        cardClickOpensUrl = true;
    } catch {
        cardClickOpensUrl = false;
    }

    // Используем зависимости или глобальные функции
    const isFavFunc = isFavorite || window.isFavorite;
    const getFavBtnFunc = getFavoriteButtonHTML || window.getFavoriteButtonHTML;

    const isFav = typeof isFavFunc === 'function' ? isFavFunc('extLink', String(link.id)) : false;
    const favButtonHTML =
        typeof getFavBtnFunc === 'function'
            ? getFavBtnFunc(link.id, 'extLink', 'extLinks', link.title, link.description, isFav)
            : '';

    const color = categoryData?.color;
    linkElement.className = 'ext-link-item view-item rec';
    linkElement.innerHTML = recordHtml({
        icon: 'fas fa-globe',
        tone: color ? 'var(--fc)' : 'cyan',
        title: link.title,
        textHtml: link.description ? linkify(link.description) : '',
        meta: [
            cardClickOpensUrl
                ? { icon: 'fas fa-arrow-up-right-from-square', text: host, title: String(link.url) }
                : { icon: 'fas fa-triangle-exclamation', text: 'Адрес записан с ошибкой', tone: 'red' },
            categoryDisplayName && {
                icon: 'fas fa-folder',
                text: categoryDisplayName,
                title: categoryData ? '' : `Категория ${link.category} не найдена в списке`,
            },
        ],
        actions: editAction() + deleteAction() + favButtonHTML,
        actionsClass: 'ext-link-actions',
        action: 'open-link',
    });
    if (color) linkElement.setAttribute('style', folderColorStyle(color));

    linkElement.dataset.url = cardClickOpensUrl ? urlForHref : '';
    return linkElement;
}

/**
 * Рендерит список внешних ссылок
 */
export async function renderExtLinks(links, categoryInfoMap = {}) {
    const extLinksContainer = document.getElementById('extLinksContainer');
    if (!extLinksContainer) {
        console.error('Контейнер #extLinksContainer не найден для рендеринга.');
        return;
    }

    const resolvedCategoryMap = { ...(categoryInfoMap || {}) };

    // Подтягиваем категории из БД, если в карточках есть category, но map пустой/неполный.
    const linksWithCategory = (links || []).filter(
        (link) =>
            link && link.category !== null && link.category !== undefined && link.category !== '',
    );
    const hasMissingCategory = linksWithCategory.some((link) => {
        const key = String(link.category);
        return !resolvedCategoryMap[key] && !resolvedCategoryMap[link.category];
    });
    if (hasMissingCategory) {
        try {
            const categories = await getAllFromIndexedDB('extLinkCategories');
            (categories || []).forEach((cat) => {
                if (!cat || typeof cat.id === 'undefined') return;
                resolvedCategoryMap[cat.id] = {
                    name: cat.name || 'Без названия',
                    color: cat.color || 'gray',
                };
            });
            if (State) {
                State.extLinkCategoryInfo = { ...resolvedCategoryMap };
            }
        } catch (error) {
            console.warn('renderExtLinks: не удалось догрузить категории внешних ресурсов:', error);
        }
    }
    extLinksContainer.innerHTML = '';

    if (!links || links.length === 0) {
        extLinksContainer.innerHTML =
            EmptyState.html({ icon: 'fa-globe', title: 'Здесь будут нужные сайты', text: 'Добавьте кабинеты, справочники и сервисы, которые открываете каждый день.' });
    } else {
        const fragment = document.createDocumentFragment();
        for (const link of links) {
            const linkElement = createExtLinkElement(link, resolvedCategoryMap);
            if (linkElement) {
                fragment.appendChild(linkElement);
            }
        }
        extLinksContainer.appendChild(fragment);
    }

    if (typeof applyCurrentView === 'function') {
        applyCurrentView('extLinksContainer');
    }
}

// ============================================================================
// ФУНКЦИИ-ДЕЛЕГАТЫ (пока используют window.*)
// ============================================================================

export function initExternalLinksSystem() {
    if (typeof window.initExternalLinksSystem === 'function') {
        return window.initExternalLinksSystem();
    }
    console.warn('[ext-links.js] initExternalLinksSystem не определена в window.');
}

/**
 * Загружает категории внешних ссылок и инициализирует State.extLinkCategoryInfo
 */
export async function loadExtLinks() {
    if (!State || !State.db) {
        console.debug('loadExtLinks: База данных не инициализирована.');
        if (State) {
            State.extLinkCategoryInfo = {};
        }
        return;
    }

    try {
        const categories = await getAllFromIndexedDB('extLinkCategories');

        // Инициализируем State.extLinkCategoryInfo как объект, если его нет
        if (!State.extLinkCategoryInfo) {
            State.extLinkCategoryInfo = {};
        }

        // Заполняем State.extLinkCategoryInfo данными из БД
        if (categories && categories.length > 0) {
            categories.forEach((cat) => {
                if (cat && typeof cat.id !== 'undefined') {
                    State.extLinkCategoryInfo[cat.id] = {
                        name: cat.name || 'Без названия',
                        color: cat.color || 'gray',
                    };
                }
            });
            console.log(`loadExtLinks: Загружено ${categories.length} категорий внешних ссылок.`);
        } else {
            console.log(
                'loadExtLinks: Категории внешних ссылок не найдены. State.extLinkCategoryInfo пуст.',
            );
        }
    } catch (error) {
        console.error('Ошибка при загрузке категорий внешних ссылок:', error);
        if (State && !State.extLinkCategoryInfo) {
            State.extLinkCategoryInfo = {};
        }
    }
}
