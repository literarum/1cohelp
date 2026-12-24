'use strict';

/**
 * Модуль управления переполнением вкладок
 * Содержит функции для адаптивного отображения вкладок с выпадающим меню
 */

import { State } from '../app/state.js';
import { NavigationSource } from './contextual-back-navigation.js';

// ============================================================================
// ЗАВИСИМОСТИ (устанавливаются через setTabsOverflowDependencies)
// ============================================================================

let deps = {
    setActiveTab: null,
};

/**
 * Устанавливает зависимости для модуля Tabs Overflow
 * @param {Object} dependencies - Объект с зависимостями
 */
export function setTabsOverflowDependencies(dependencies) {
    deps = { ...deps, ...dependencies };
    console.log('[TabsOverflow] Зависимости установлены');
}

// ============================================================================
// КОНСТАНТЫ
// ============================================================================

let lastVisibleTabsSignature = '';
const MAX_UPDATE_VISIBLE_TABS_RETRIES = 5;
const LAYOUT_ERROR_MARGIN = 2;
/** Свободного места не больше этой доли — вкладки распределяются по всей строке. */
const FILL_MAX_FREE = 0.3;
/** Допуск (px) при сравнении границ вкладок (субпиксельный рендер) */
const LAYOUT_TOLERANCE_PX = 2;

// ============================================================================
// ОСНОВНЫЕ ФУНКЦИИ
// ============================================================================

/**
 * Обновляет видимость вкладок на основе доступной ширины
 */
export function updateVisibleTabs() {
    const tabsNav = document.querySelector('nav.flex.flex-wrap');
    const moreTabsBtn = document.getElementById('moreTabsBtn');
    const moreTabsDropdown = document.getElementById('moreTabsDropdown');
    const moreTabsContainer = moreTabsBtn ? moreTabsBtn.parentNode : null;

    if (
        !tabsNav ||
        !moreTabsBtn ||
        !moreTabsDropdown ||
        !moreTabsContainer ||
        (moreTabsContainer && moreTabsContainer.nodeName === 'NAV')
    ) {
        console.warn(
            '[updateVisibleTabs v8_FIXED] Aborted: Required DOM elements not found or invalid parent for moreTabsBtn.',
        );
        if (moreTabsContainer && document.body.contains(moreTabsContainer)) {
            moreTabsContainer.classList.add('hidden');
        }
        State.updateVisibleTabsRetryCount = 0;
        return;
    }

    if (
        tabsNav.offsetWidth === 0 &&
        State.updateVisibleTabsRetryCount < MAX_UPDATE_VISIBLE_TABS_RETRIES
    ) {
        State.updateVisibleTabsRetryCount++;
        console.debug(
            `[updateVisibleTabs] tabsNav.offsetWidth is 0, retry ${State.updateVisibleTabsRetryCount}/${MAX_UPDATE_VISIBLE_TABS_RETRIES}.`,
        );
        requestAnimationFrame(updateVisibleTabs);
        return;
    } else if (
        tabsNav.offsetWidth === 0 &&
        State.updateVisibleTabsRetryCount >= MAX_UPDATE_VISIBLE_TABS_RETRIES
    ) {
        console.debug(
            '[updateVisibleTabs] Element not visible yet (offsetWidth=0). Will recalculate on resize.',
        );
        if (moreTabsContainer && document.body.contains(moreTabsContainer)) {
            moreTabsContainer.classList.add('hidden');
        }
        State.updateVisibleTabsRetryCount = 0;
        return;
    }

    State.updateVisibleTabsRetryCount = 0;

    // Пересчёт раскладки вкладок дорог (сброс классов + чтение rect каждой вкладки). Если ширина панели,
    // набор доступных вкладок и подписи не менялись с прошлого раза — результат прежний, пропускаем.
    const signature = (() => {
        const tabs = tabsNav.querySelectorAll('.tab-btn:not(#moreTabsBtn)');
        // Масштаб меняет ширину вкладок при прежней ширине панели — учитываем и его.
        const rootSize = getComputedStyle(document.documentElement).fontSize;
        let sig = `${tabsNav.offsetWidth}|${window.innerWidth}|${rootSize}|${tabs.length}|`;
        for (const t of tabs) {
            sig += `${t.id}${t.classList.contains('hidden') ? 'h' : 'v'}${(t.textContent || '').length},`;
        }
        return sig;
    })();
    if (signature === lastVisibleTabsSignature && moreTabsDropdown.dataset.tabsLaidOut === '1') {
        return;
    }
    lastVisibleTabsSignature = signature;

    moreTabsDropdown.innerHTML = '';
    tabsNav.classList.remove('tabs-fill');
    if (moreTabsContainer) {
        moreTabsContainer.classList.add('hidden');
    }

    const allPotentialTabs = Array.from(tabsNav.querySelectorAll('.tab-btn:not(#moreTabsBtn)'));
    allPotentialTabs.forEach((tab) => {
        tab.classList.remove('overflow-tab');
        tab.style.display = '';
    });

    const visibleTabs = allPotentialTabs.filter((tab) => {
        const style = window.getComputedStyle(tab);
        return style.display !== 'none' && !tab.classList.contains('hidden');
    });

    if (!visibleTabs.length) {
        if (moreTabsContainer) {
            moreTabsContainer.classList.add('hidden');
        }
        return;
    }

    const navWidth = tabsNav.offsetWidth;

    let moreTabsWidth = 0;
    if (moreTabsContainer) {
        const wasMoreButtonHidden = moreTabsContainer.classList.contains('hidden');
        if (wasMoreButtonHidden) moreTabsContainer.classList.remove('hidden');
        moreTabsWidth = moreTabsContainer.offsetWidth;
        if (wasMoreButtonHidden) moreTabsContainer.classList.add('hidden');
    }

    const availableWidth = navWidth - moreTabsWidth - LAYOUT_ERROR_MARGIN;

    // Определяем максимум вкладок по реальной раскладке: граница — до кнопки «...»,
    // первая вкладка на второй строке или выходящая за границу уходит в overflow.
    const navRect = tabsNav.getBoundingClientRect();
    const boundaryX = navRect.left + availableWidth + LAYOUT_TOLERANCE_PX;
    const firstTabRect = visibleTabs[0].getBoundingClientRect();
    // Середина первой строки: вторая может начинаться вплотную к ней, без зазора.
    const firstRowBottom = firstTabRect.top + firstTabRect.height / 2;

    // Всё помещается без кнопки «…» — место под неё не резервируем.
    const lastTabRect = visibleTabs[visibleTabs.length - 1].getBoundingClientRect();
    const allFit =
        lastTabRect.top < firstRowBottom &&
        lastTabRect.right <= navRect.left + navWidth + LAYOUT_TOLERANCE_PX;
    const freeShare = (navRect.left + navWidth - lastTabRect.right) / navWidth;

    let firstOverflowIndex = -1;
    for (let i = 0; !allFit && i < visibleTabs.length; i++) {
        const rect = visibleTabs[i].getBoundingClientRect();
        if (rect.top >= firstRowBottom) {
            firstOverflowIndex = i;
            break;
        }
        if (rect.right > boundaryX) {
            firstOverflowIndex = i;
            break;
        }
    }

    if (firstOverflowIndex !== -1) {
        if (moreTabsContainer) {
            moreTabsContainer.classList.remove('hidden');
        }
        const dropdownFragment = document.createDocumentFragment();

        for (let i = firstOverflowIndex; i < visibleTabs.length; i++) {
            const tab = visibleTabs[i];
            tab.style.display = 'none';
            tab.classList.add('overflow-tab');

            const dropdownItem = document.createElement('a');
            dropdownItem.href = '#';
            dropdownItem.className =
                'block px-4 py-2.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-md transition-all duration-150 overflow-dropdown-item cursor-pointer';
            const icon = tab.querySelector('i');
            const text = tab.textContent.trim();
            dropdownItem.innerHTML = `${icon ? icon.outerHTML + ' ' : ''}${text}`;
            dropdownItem.dataset.tabId = tab.id.replace('Tab', '');
            dropdownItem.addEventListener('click', (e) => {
                e.preventDefault();
                if (deps.setActiveTab) {
                    deps.setActiveTab(dropdownItem.dataset.tabId, false, {
                        navigationSource: NavigationSource.TAB_BAR,
                    });
                }
                if (moreTabsDropdown) moreTabsDropdown.classList.add('hidden');
            });
            dropdownFragment.appendChild(dropdownItem);
        }
        moreTabsDropdown.appendChild(dropdownFragment);
    }
    // Остаток строки делится между вкладками: пустого места справа (в том числе перед «…») нет.
    tabsNav.classList.toggle('tabs-fill', firstOverflowIndex !== -1 || freeShare <= FILL_MAX_FREE);
    moreTabsDropdown.dataset.tabsLaidOut = '1';
}

/**
 * Обработчик клика по кнопке "Ещё" (вызывается при открытии/закрытии меню)
 */
function toggleMoreTabsDropdown() {
    const dropdown = document.getElementById('moreTabsDropdown');
    if (!dropdown) return;

    // Перед открытием синхронизируем overflow-пункты,
    // чтобы меню не было пустым из-за устаревшего состояния.
    const isHidden = dropdown.classList.contains('hidden');
    if (isHidden) {
        updateVisibleTabs();
    }

    dropdown.classList.toggle('hidden');
}

/**
 * Глобальный обработчик (document, capture): по клику на #moreTabsBtn открывает/закрывает меню.
 * Не зависит от nav — срабатывает всегда, как только setupTabsOverflow вызван.
 */
function documentMoreTabsCapture(e) {
    if (!e.target || typeof e.target.closest !== 'function') return;
    if (!e.target.closest('#moreTabsBtn')) return;
    e.stopPropagation();
    e.preventDefault();
    toggleMoreTabsDropdown();
}

const DOC_MORE_TABS_INIT_KEY = 'tabsOverflowDocumentListener_v1';

function attachDocumentMoreTabsListener() {
    if (document[DOC_MORE_TABS_INIT_KEY]) return;
    document.addEventListener('click', documentMoreTabsCapture, true);
    document.addEventListener('keydown', (event) => {
        const dropdown = document.getElementById('moreTabsDropdown');
        if (event.key !== 'Escape' || !dropdown || dropdown.classList.contains('hidden')) return;
        const trigger = document.getElementById('moreTabsBtn');
        // A command palette/dialog may open above this menu without a pointer click.
        // Its focused controls own Escape; do not intercept their close handlers.
        if (!dropdown.contains(document.activeElement) && document.activeElement !== trigger) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        dropdown.classList.add('hidden');
        trigger?.focus();
    }, true);
    document[DOC_MORE_TABS_INIT_KEY] = true;
}

// Привязка по клику «…» при первой возможности, чтобы меню работало независимо от порядка инициализации
if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', attachDocumentMoreTabsListener);
    } else {
        attachDocumentMoreTabsListener();
    }
}

/**
 * Настраивает обработчики событий для системы переполнения вкладок
 */
export function setupTabsOverflow() {
    attachDocumentMoreTabsListener();

    const tabsNav = document.querySelector('nav.flex.flex-wrap');
    if (!tabsNav) {
        console.warn('[setupTabsOverflow v15_FIXED] Setup skipped: tabsNav not found.');
        return;
    }

    const initKey = 'tabsOverflowInitialized_v15_FIXED';
    if (tabsNav.dataset[initKey] === 'true') {
        return;
    }

    console.log('[setupTabsOverflow v15_FIXED] Performing INITIAL setup of event listeners...');

    if (document._clickOutsideTabsHandler) {
        document.removeEventListener('click', document._clickOutsideTabsHandler, true);
    }
    document.addEventListener('click', clickOutsideTabsHandler, true);
    document._clickOutsideTabsHandler = clickOutsideTabsHandler;

    if (window.ResizeObserver) {
        if (tabsNav._resizeObserverInstance) {
            tabsNav._resizeObserverInstance.disconnect();
        }
        const observer = new ResizeObserver(handleTabsResize);
        observer.observe(tabsNav);
        tabsNav._resizeObserverInstance = observer;
    } else {
        if (window._handleTabsResizeHandler) {
            window.removeEventListener('resize', window._handleTabsResizeHandler);
        }
        window.addEventListener('resize', handleTabsResize);
        window._handleTabsResizeHandler = handleTabsResize;
    }

    // Шрифт приложения шире или уже запасного: после его загрузки ширины вкладок другие.
    document.fonts?.ready?.then(() => {
        lastVisibleTabsSignature = '';
        updateVisibleTabs();
    });

    tabsNav.dataset[initKey] = 'true';
    console.log(`[setupTabsOverflow v15_FIXED] Initial setup complete. Flag ${initKey} set.`);
}

/**
 * Обработчик клика по кнопке "Ещё"
 * @param {Event} e - Событие клика
 */
export function handleMoreTabsBtnClick(e) {
    e.stopPropagation();
    e.preventDefault();
    const currentDropdown = document.getElementById('moreTabsDropdown');
    if (currentDropdown) {
        currentDropdown.classList.toggle('hidden');
    } else {
        console.error('[handleMoreTabsBtnClick v10.1 - FINAL] Не удалось найти #moreTabsDropdown.');
    }
}

/**
 * Обработчик клика вне выпадающего меню
 * @param {Event} e - Событие клика
 */
export function clickOutsideTabsHandler(e) {
    const currentDropdown = document.getElementById('moreTabsDropdown');
    const currentMoreBtn = document.getElementById('moreTabsBtn');

    if (!currentDropdown || currentDropdown.classList.contains('hidden')) {
        return;
    }

    const isClickOnMoreBtnOrChild = currentMoreBtn && currentMoreBtn.contains(e.target);
    const isClickInsideDropdown = currentDropdown.contains(e.target);

    if (isClickOnMoreBtnOrChild) {
        console.log(
            `[DEBUG clickOutsideHandler v10.1 - FINAL] Click ON/INSIDE moreTabsBtn. No action taken by this handler. Dropdown state: ${
                currentDropdown.classList.contains('hidden') ? 'hidden' : 'visible'
            }. Target:`,
            e.target,
        );
        return;
    }

    if (!isClickInsideDropdown) {
        console.log(
            `[DEBUG clickOutsideHandler v10.1 - FINAL] Hiding dropdown due to click OUTSIDE of dropdown and button. Target:`,
            e.target,
        );
        currentDropdown.classList.add('hidden');
    } else {
        console.log(
            `[DEBUG clickOutsideHandler v10.1 - FINAL] Click INSIDE dropdown. Not hiding via this handler. Target:`,
            e.target,
        );
    }
}

/**
 * Обработчик изменения размера окна
 */
export function handleTabsResize() {
    clearTimeout(State.tabsResizeTimeout);
    State.tabsResizeTimeout = setTimeout(() => {
        const currentDropdown = document.getElementById('moreTabsDropdown');
        if (currentDropdown && !currentDropdown.classList.contains('hidden')) {
            currentDropdown.classList.add('hidden');
        }
        updateVisibleTabs();
    }, 250);
}
