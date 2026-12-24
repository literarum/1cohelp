'use strict';

import { ui } from './kit/recipes.js';
import { escapeHtml } from '../utils/html.js';
import { pushEscape } from '../services/hotkeys.js';
import { HOTKEYS, HOTKEY_GROUPS, hotkeyTexts } from '../services/hotkeys-registry.js';

/**
 * Модуль инициализации UI компонентов
 * Вынесено из script.js
 */

// ============================================================================
// ЗАВИСИМОСТИ
// ============================================================================

let _State = null;
let setActiveTab = null;
let getVisibleModals = null;
let _toggleModalFullscreen = null;
let _showNotification = null;
let _renderFavoritesPage = null;
let _updateVisibleTabs = null;
let _showBlacklistWarning = null;
let _hotkeysModalConfig = null;
let initBackgroundSystems = null;

export function setUIInitDependencies(deps) {
    if (deps.State !== undefined) _State = deps.State;
    if (deps.setActiveTab !== undefined) setActiveTab = deps.setActiveTab;
    if (deps.getVisibleModals !== undefined) getVisibleModals = deps.getVisibleModals;
    if (deps.toggleModalFullscreen !== undefined)
        _toggleModalFullscreen = deps.toggleModalFullscreen;
    if (deps.showNotification !== undefined) _showNotification = deps.showNotification;
    if (deps.renderFavoritesPage !== undefined) _renderFavoritesPage = deps.renderFavoritesPage;
    if (deps.updateVisibleTabs !== undefined) _updateVisibleTabs = deps.updateVisibleTabs;
    if (deps.showBlacklistWarning !== undefined) _showBlacklistWarning = deps.showBlacklistWarning;
    if (deps.hotkeysModalConfig !== undefined) _hotkeysModalConfig = deps.hotkeysModalConfig;
    if (deps.initBackgroundSystems !== undefined)
        initBackgroundSystems = deps.initBackgroundSystems;
}

// ============================================================================
// ОСНОВНЫЕ ФУНКЦИИ ИНИЦИАЛИЗАЦИИ
// ============================================================================

/**
 * Инициализирует основной UI приложения
 */
export function initUI() {
    if (typeof setActiveTab === 'function') {
        setActiveTab('main');
    } else if (typeof window.setActiveTab === 'function') {
        window.setActiveTab('main');
    } else {
        console.error('initUI: Функция setActiveTab не найдена!');
    }

    if (typeof initBackgroundSystems === 'function') {
        try {
            initBackgroundSystems();
        } catch (e) {
            console.error('[initUI] Ошибка инициализации фоновых систем:', e);
        }
    }
}

/**
 * Инициализирует взаимодействия с шагами алгоритма
 * @param {HTMLElement} stepElement - элемент шага
 */
export function initStepInteractions(stepElement) {
    const header = stepElement.querySelector('.step-header');
    const titleInput = stepElement.querySelector('.step-title');
    const titlePreview = stepElement.querySelector('.step-title-preview');

    if (!header || !titleInput || !titlePreview) {
        console.warn(
            'initStepInteractions: Не найдены все необходимые элементы в шаге для инициализации.',
            stepElement,
        );
        return;
    }

    const updateTitlePreview = () => {
        const stepNumberLabel = stepElement.querySelector('.step-number-label');
        const stepNumber = stepNumberLabel ? stepNumberLabel.textContent.replace('Шаг ', '') : '';
        titlePreview.value = titleInput.value || `Шаг ${stepNumber}`;
    };

    titleInput.addEventListener('input', updateTitlePreview);
    updateTitlePreview();

    header.addEventListener('click', (event) => {
        if (event.target.closest('.step-drag-handle, .delete-step')) {
            return;
        }
        stepElement.classList.toggle('is-collapsed');
    });
}

/**
 * Инициализирует кнопки сворачивания/разворачивания всех шагов
 * @param {HTMLElement} container - контейнер с шагами
 * @param {string} stepsContainerSelector - селектор контейнера шагов
 */
export function initCollapseAllButtons(container, stepsContainerSelector) {
    const titleElement = container.querySelector('.text-xl.font-bold');
    if (!titleElement) return;

    let controlsContainer = titleElement.parentElement.querySelector('.collapse-controls');
    if (!controlsContainer) {
        controlsContainer = document.createElement('div');
        controlsContainer.className = 'collapse-controls flex items-center gap-2 ml-4';
        titleElement.parentElement.insertBefore(controlsContainer, titleElement.nextSibling);
    }

    controlsContainer.innerHTML = `
        <button type="button" class="${ui('btn neutral xs', 'text-xs')}" data-action="collapse-all">Свернуть все</button>
        <button type="button" class="${ui('btn neutral xs', 'text-xs')}" data-action="expand-all">Развернуть все</button>
    `;

    controlsContainer.addEventListener('click', (event) => {
        const action = event.target.dataset.action;
        if (action === 'collapse-all' || action === 'expand-all') {
            const stepsContainer = container.querySelector(stepsContainerSelector);
            if (stepsContainer) {
                const steps = stepsContainer.querySelectorAll('.edit-step');
                steps.forEach((step) => {
                    step.classList.toggle('is-collapsed', action === 'collapse-all');
                });
            }
        }
    });
}

/** Список сочетаний строится из реестра — он не может разойтись с тем, что работает. */
function renderHotkeysHelp(root) {
    if (!root || root.childElementCount) return;
    const code = (t) => `<code class="hotkey-code">${escapeHtml(t)}</code>`;
    root.innerHTML = HOTKEY_GROUPS.map(({ id, title, icon }) => {
        const rows = Object.entries(HOTKEYS)
            .filter(([, h]) => h.group === id && !h.hidden)
            .map(([key, h]) => {
                const combos = hotkeyTexts(key).map(code).join(` ${h.between || '/'} `);
                return `<li>${combos} — ${escapeHtml(h.label)}</li>`;
            });
        return `<section class="min-w-0">
            <h3 class="text-base font-semibold mb-2 border-b border-gray-300 dark:border-gray-600 pb-1 flex items-center">
                <i class="fas ${icon} w-5 text-center text-primary mr-2" aria-hidden="true"></i>${escapeHtml(title)}
            </h3>
            <ul class="space-y-2 list-inside">${rows.join('')}</ul>
        </section>`;
    }).join('');
}

/**
 * Инициализирует модальное окно горячих клавиш
 */
export function initHotkeysModal() {
    const showHotkeysBtn = document.getElementById('showHotkeysBtn');
    const hotkeysModal = document.getElementById('hotkeysModal');
    const closeHotkeysModalBtn = document.getElementById('closeHotkeysModalBtn');
    const okHotkeysModalBtn = document.getElementById('okHotkeysModalBtn');

    if (!showHotkeysBtn || !hotkeysModal || !closeHotkeysModalBtn || !okHotkeysModalBtn) {
        console.warn(
            'Не найдены обязательные элементы для модального окна горячих клавиш ' +
                '(#showHotkeysBtn, #hotkeysModal, #closeHotkeysModalBtn, #okHotkeysModalBtn). ' +
                'Функциональность может быть нарушена.',
        );
        return;
    }

    let offEscape = null;

    const openModal = () => {
        if (!hotkeysModal) return;
        renderHotkeysHelp(hotkeysModal.querySelector('#hotkeysList'));
        hotkeysModal.classList.remove('hidden');
        document.body.classList.add('modal-open');
        offEscape?.();
        offEscape = pushEscape(closeModalInternal, { element: hotkeysModal });
    };

    const closeModalInternal = () => {
        if (!hotkeysModal) return;
        hotkeysModal.classList.add('hidden');
        const visibleModals = typeof getVisibleModals === 'function' ? getVisibleModals() : [];
        if (visibleModals.length === 0) {
            document.body.classList.remove('overflow-hidden');
        }
        offEscape?.();
        offEscape = null;
    };

    if (!showHotkeysBtn.dataset.listenerAttached) {
        showHotkeysBtn.addEventListener('click', openModal);
        showHotkeysBtn.dataset.listenerAttached = 'true';
    }

    if (!closeHotkeysModalBtn.dataset.listenerAttached) {
        closeHotkeysModalBtn.addEventListener('click', closeModalInternal);
        closeHotkeysModalBtn.dataset.listenerAttached = 'true';
    }
    if (!okHotkeysModalBtn.dataset.listenerAttached) {
        okHotkeysModalBtn.addEventListener('click', closeModalInternal);
        okHotkeysModalBtn.dataset.listenerAttached = 'true';
    }

    // Fullscreen для модалки горячих клавиш вешается централизованно в initFullscreenToggles (modals-manager.js).

    console.log('Модальное окно горячих клавиш инициализировано.');
}
