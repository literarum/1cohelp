'use strict';

/**
 * Модуль обработки горячих клавиш и навигации
 * Вынесено из script.js (Этап 5)
 */

import { isHeaderTimerShown } from './header-timer-visibility.js';
import { confirmCriticalDeletion } from './critical-confirm.js';
import {
    closeClientAnalyticsClearAllModal,
    closeClientAnalyticsDetailModal,
} from '../features/client-analytics.js';
import { performAlgorithmRedo, performAlgorithmUndo } from '../history/algorithm-history-bridge.js';
import {
    MODAL_IDS_WITH_HISTORY,
    performClientDataHistoryStep,
    performModalEntityRedo,
    performModalEntityUndo,
} from '../history/modal-entity-history.js';
import { bindHotkey, listenKeys, pushEscape, setTopWindowProbe } from '../services/hotkeys.js';

let showNoInnModal = null;
let showNotification = null;
let forceReloadAppRef = null;

let State = null;
let CLIENT_NOTES_MAX_FONT_SIZE = null;
let CLIENT_NOTES_MIN_FONT_SIZE = null;
let CLIENT_NOTES_FONT_SIZE_STEP = null;
let applyClientNotesFontSize = null;
let saveUserPreferences = null;
let getTopmostModal = null;
let getVisibleModals = null;
let requestCloseModal = null;
/** @type {((modal: HTMLElement) => void) | null} */
let closeSettingsStackModal = null;
let removeEscapeHandler = null;
let showAddModal = null;
let showAddEditCibLinkModal = null;
let showAddExtLinkModal = null;
let showAddReglamentModal = null;
let showAddBookmarkModal = null;
let setActiveTab = null;
let exportAllData = null;
let exportClientDataToTxt = null;
let clearClientData = null;
let toggleActiveSectionView = null;
let toggleTimer = null;
let resetTimer = null;
let adjustTimerDuration = null;
let showAppConfirm = null;
let hasBlockingModalsOpen = null;

/** @type {((e: MouseEvent) => void) | null} */
let noInnLinkClickCapture = null;
let openCommandPalette = null;
let openEngineeringCockpit = null;

export function setHotkeysDependencies(deps) {
    if (deps.showNoInnModal !== undefined) showNoInnModal = deps.showNoInnModal;
    if (deps.showNotification !== undefined) showNotification = deps.showNotification;
    if (deps.forceReloadApp !== undefined) forceReloadAppRef = deps.forceReloadApp;

        if (deps.State !== undefined) State = deps.State;
    if (deps.CLIENT_NOTES_MAX_FONT_SIZE !== undefined)
        CLIENT_NOTES_MAX_FONT_SIZE = deps.CLIENT_NOTES_MAX_FONT_SIZE;
    if (deps.CLIENT_NOTES_MIN_FONT_SIZE !== undefined)
        CLIENT_NOTES_MIN_FONT_SIZE = deps.CLIENT_NOTES_MIN_FONT_SIZE;
    if (deps.CLIENT_NOTES_FONT_SIZE_STEP !== undefined)
        CLIENT_NOTES_FONT_SIZE_STEP = deps.CLIENT_NOTES_FONT_SIZE_STEP;
    if (deps.applyClientNotesFontSize !== undefined)
        applyClientNotesFontSize = deps.applyClientNotesFontSize;
    if (deps.saveUserPreferences !== undefined) saveUserPreferences = deps.saveUserPreferences;
    if (deps.getTopmostModal !== undefined) getTopmostModal = deps.getTopmostModal;
    if (deps.getVisibleModals !== undefined) getVisibleModals = deps.getVisibleModals;
    if (deps.requestCloseModal !== undefined) requestCloseModal = deps.requestCloseModal;
    if (deps.closeSettingsStackModal !== undefined)
        closeSettingsStackModal = deps.closeSettingsStackModal;
    if (deps.removeEscapeHandler !== undefined) removeEscapeHandler = deps.removeEscapeHandler;
    if (deps.showAddModal !== undefined) showAddModal = deps.showAddModal;
    if (deps.showAddEditCibLinkModal !== undefined)
        showAddEditCibLinkModal = deps.showAddEditCibLinkModal;
    if (deps.showAddExtLinkModal !== undefined) showAddExtLinkModal = deps.showAddExtLinkModal;
    if (deps.showAddReglamentModal !== undefined)
        showAddReglamentModal = deps.showAddReglamentModal;
    if (deps.showAddBookmarkModal !== undefined) showAddBookmarkModal = deps.showAddBookmarkModal;
    if (deps.setActiveTab !== undefined) setActiveTab = deps.setActiveTab;
    if (deps.exportAllData !== undefined) exportAllData = deps.exportAllData;
    if (deps.exportClientDataToTxt !== undefined)
        exportClientDataToTxt = deps.exportClientDataToTxt;
    if (deps.clearClientData !== undefined) clearClientData = deps.clearClientData;
    if (deps.toggleActiveSectionView !== undefined)
        toggleActiveSectionView = deps.toggleActiveSectionView;
    if (deps.toggleTimer !== undefined) toggleTimer = deps.toggleTimer;
    if (deps.resetTimer !== undefined) resetTimer = deps.resetTimer;
    if (deps.adjustTimerDuration !== undefined) adjustTimerDuration = deps.adjustTimerDuration;
    if (deps.showAppConfirm !== undefined) showAppConfirm = deps.showAppConfirm;
    if (deps.hasBlockingModalsOpen !== undefined)
        hasBlockingModalsOpen = deps.hasBlockingModalsOpen;
    if (deps.openCommandPalette !== undefined) openCommandPalette = deps.openCommandPalette;
    if (deps.openEngineeringCockpit !== undefined)
        openEngineeringCockpit = deps.openEngineeringCockpit;
}

/**
 * Обработчик клика по ссылке "Клиент не знает ИНН" (делегирование событий)
 */
export function handleNoInnLinkEvent(event) {
    const link = event.target.closest('a#noInnLink') || event.target.closest('a[id^="noInnLink_"]');
    if (link) {
        event.preventDefault();
        if (typeof showNoInnModal === 'function') {
            showNoInnModal();
        } else {
            console.error('Функция showNoInnModal не определена');
        }
    }
}

/**
 * Обработчик прямого клика по ссылке "Клиент не знает ИНН"
 */
export function handleNoInnLinkClick(event) {
    event.preventDefault();
    if (typeof showNoInnModal === 'function') {
        showNoInnModal();
    } else {
        console.error('Функция showNoInnModal не определена!');
        if (typeof showNotification === 'function') {
            showNotification('Функция для обработки этого действия не найдена.', 'error');
        }
    }
}

/**
 * Навигация "назад" внутри приложения (например, из списка регламентов к категориям)
 */
export function navigateBackWithinApp() {

    const reglamentsListDiv = document.getElementById('reglamentsList');
    const backToCategoriesBtn = document.getElementById('backToCategories');

    if (
        reglamentsListDiv &&
        !reglamentsListDiv.classList.contains('hidden') &&
        backToCategoriesBtn
    ) {
        backToCategoriesBtn.click();
        return true;
    }

    if (typeof showNotification === 'function') {
        showNotification("Нет действия 'назад' для текущего экрана.", 'info');
    }
    return false;
}

const SEARCH_CLEAR_BUTTONS = {
    searchInput: 'clearSearchInputBtn',
    linkSearchInput: 'clearLinkSearchInputBtn',
    extLinkSearchInput: 'clearExtLinkSearchBtn',
    bookmarkSearchInput: 'clearBookmarkSearchBtn',
    blacklistSearchInput: 'clearBlacklistSearchBtn',
    sedoSearchInput: 'clearSedoSearchBtn',
    'shablony-search-input': 'shablony-search-clear-btn',
};

const focusedSearchField = () => {
    const ae = document.activeElement;
    return ae && ae.tagName === 'INPUT' && /search/i.test(ae.id || '') ? ae : null;
};

function onSearchEscape() {
    const field = focusedSearchField();
    // Поле уже пустое: очищать нечего — Escape уходит дальше по цепочке (закрыть окно, которое
    // впереди). Иначе после закрытия окна фокус возвращался в поиск и следующие Escape
    // «застревали» в пустом поле: остальные открытые окна больше не закрывались.
    if (!String(field.value || '').length) {
        field.blur();
        return false;
    }
    const btn = document.getElementById(SEARCH_CLEAR_BUTTONS[field.id] || '');
    if (btn) btn.click();
    else {
        field.value = '';
        field.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
    }
    return true;
}

/** @type {(() => void)[]} отписки прошлой настройки */
let offHotkeys = [];

/**
 * Назначает действия сочетаниям из js/services/hotkeys-registry.js, слой Esc для полей поиска
 * и общий обработчик Esc/Backspace для окон без собственного слоя.
 */
export function setupHotkeys() {
    offHotkeys.forEach((off) => off());
    const bind = (id, run, when) => offHotkeys.push(bindHotkey(id, run, { when }));
    offHotkeys = [];

    setTopWindowProbe(topWindow);
    offHotkeys.push(
        pushEscape(onSearchEscape, {
            element: focusedSearchField,
            isOpen: focusedSearchField,
            level: 'field',
        }),
        listenKeys(handleGlobalHotkey),
    );

    bind('nav.main', () => setActiveTab?.('main'));
    bind('nav.favorites', () => setActiveTab?.('favorites'));
    bind('nav.search', () => {
        const searchInput = document.getElementById('searchInput');
        searchInput?.focus();
        searchInput?.select();
    });
    bind('nav.palette', () => openCommandPalette?.());

    bind('data.save', saveInTopWindow);
    bind('data.favorite', () => {
        const btn = topWindow()?.querySelector('.toggle-favorite-btn');
        if (isOnScreen(btn)) btn.click();
    });
    bind('data.add', addToCurrentSection);
    // Ctrl+Shift+R без открытой истории остаётся браузеру.
    bind('data.undo', () => stepHistory('undo'), historyTarget);
    bind('data.redo', () => stepHistory('redo'), historyTarget);
    // Выгрузка — после обработки нажатия: она надолго занимает поток.
    bind('data.export', () => setTimeout(() => void exportAllData?.(), 0));
    bind('data.import', () => document.getElementById('importFileInput')?.click());

    bind('ui.settings', () => {
        if (document.getElementById('customizeUIModal')?.classList.contains('hidden'))
            document.getElementById('customizeUIBtn')?.click();
    });
    bind('ui.theme', () => document.getElementById('themeToggle')?.click());
    bind('ui.view', switchView);
    bind('ui.help', () => document.getElementById('showHotkeysBtn')?.click());
    bind('ui.engineering', () => openEngineeringCockpit?.());
    bind('ui.reload', () => {
        if (typeof forceReloadAppRef === 'function') forceReloadAppRef();
        else window.location.reload();
    });
    // Ctrl/Cmd+R при открытой форме: своё окно вместо диалога браузера. Кнопку перезагрузки
    // браузера перехватить нельзя — для неё остаётся beforeunload.
    bind('ui.reloadGuard', confirmReload, () => hasBlockingModalsOpen?.());

    bind('notes.export', () => exportClientDataToTxt?.());
    bind('notes.clear', () => void clearNotesWithConfirm());
    bind('notes.fontUp', () => changeNotesFont(1), isClientNotesVisible);
    bind('notes.fontDown', () => changeNotesFont(-1), isClientNotesVisible);

    bind('timer.toggle', () => toggleTimer?.(), isHeaderTimerShown);
    bind('timer.reset', () => resetTimer?.({}), isHeaderTimerShown);
    bind('timer.plus', () => adjustTimerDuration?.(5), isHeaderTimerShown);
    bind('timer.minus', () => adjustTimerDuration?.(-5), isHeaderTimerShown);
    bind('timer.plusBig', () => adjustTimerDuration?.(30), isHeaderTimerShown);
    bind('timer.minusBig', () => adjustTimerDuration?.(-30), isHeaderTimerShown);

    if (noInnLinkClickCapture) {
        document.removeEventListener('click', noInnLinkClickCapture, true);
    }
    noInnLinkClickCapture = (event) => handleNoInnLinkEvent(event);
    document.addEventListener('click', noInnLinkClickCapture, true);
}

// ---------------------------------------------------------------- действия

/** Окно, которое видно сверху. */
function topWindow() {
    if (typeof getVisibleModals !== 'function' || typeof getTopmostModal !== 'function') return null;
    return getTopmostModal(getVisibleModals());
}

const isOnScreen = (el) =>
    !!el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0);

// offsetParent заставляет браузер пересчитать стили: спрашиваем только при самом сочетании.
function isClientNotesVisible() {
    const clientNotes = document.getElementById('clientNotes');
    return !!clientNotes && clientNotes.offsetParent !== null;
}

function saveInTopWindow() {
    const modal = topWindow();
    if (!modal) return;
    const btn = [
        '#saveAlgorithmBtn',
        '#saveNewAlgorithmBtn',
        '#saveBookmarkBtn',
        '#saveCibLinkBtn',
        '#saveReglamentBtn',
        '#saveUISettingsBtn',
        '#saveExtLinkBtn',
        '#saveBlacklistEntryBtn',
    ]
        .map((selector) => modal.querySelector(selector))
        .find((el) => el && !el.disabled && isOnScreen(el));
    btn?.click();
}

function addToCurrentSection() {
    const section = State?.currentSection;
    switch (section) {
        case 'program':
        case 'skzi':
        case 'webReg':
        case 'lk1c':
            return void showAddModal?.(section);
        case 'links':
            return void showAddEditCibLinkModal?.();
        case 'extLinks':
            return void showAddExtLinkModal?.();
        case 'reglaments':
            return void showAddReglamentModal?.();
        case 'bookmarks':
            return void showAddBookmarkModal?.();
        case 'main':
            return void showNotification?.(
                'Добавление элементов в главный алгоритм не предусмотрено.',
                'info',
            );
        default:
            showNotification?.('Добавление для текущей секции не поддерживается.', 'warning');
    }
}

/** Чья история сейчас перед глазами: открытое окно записи или заметки. */
function historyTarget() {
    const id = topWindow()?.id;
    if (id === 'editModal' || MODAL_IDS_WITH_HISTORY.includes(id)) return id;
    const notes = document.getElementById('clientNotesPanel');
    return notes && notes.offsetParent !== null ? 'notes' : null;
}

function stepHistory(direction) {
    const target = historyTarget();
    const undo = direction === 'undo';
    if (target === 'editModal') return undo ? performAlgorithmUndo() : performAlgorithmRedo();
    if (target === 'notes') return performClientDataHistoryStep(direction);
    return undo ? performModalEntityUndo(target) : performModalEntityRedo(target);
}

function switchView() {
    const shots = document.getElementById('screenshotViewerModal');
    if (!shots || shots.classList.contains('hidden')) return void toggleActiveSectionView?.();
    const grid = shots.querySelector('#screenshotViewToggleGrid');
    const list = shots.querySelector('#screenshotViewToggleList');
    (grid?.classList.contains('bg-primary') ? list : grid)?.click();
}

async function confirmReload() {
    const message =
        'Вы уверены, что хотите перезагрузить страницу? Несохранённые изменения в открытой форме будут потеряны.';
    const ok =
        typeof showAppConfirm === 'function'
            ? await showAppConfirm({
                  title: 'Перезагрузка страницы',
                  message,
                  confirmText: 'Перезагрузить',
                  cancelText: 'Отмена',
                  tone: 'primary',
              })
            : window.confirm(message);
    if (ok) window.location.reload();
}

async function clearNotesWithConfirm() {
    const clientNotes = document.getElementById('clientNotes');
    if (!clientNotes) return;
    if (clientNotes.value.trim() === '') {
        showNotification?.('Поле данных по обращению уже пусто.', 'info');
        return;
    }
    const confirmed = await confirmCriticalDeletion({
        title: 'Очистить данные по обращению?',
        what: 'Будет очищено поле «Информация по обращению».',
        consequences: ['Набранный текст текущего обращения пропадёт.'],
        confirmLabel: 'Да, очистить обращение',
        ackText: 'Я понимаю, что данные текущего обращения будут удалены.',
    });
    if (confirmed) clearClientData?.();
}

function changeNotesFont(direction) {
    if (!State?.userPreferences) return;
    const current = State.userPreferences.clientNotesFontSize || 100;
    const next = Math.min(
        CLIENT_NOTES_MAX_FONT_SIZE,
        Math.max(CLIENT_NOTES_MIN_FONT_SIZE, current + direction * CLIENT_NOTES_FONT_SIZE_STEP),
    );
    if (next === current) return;
    State.userPreferences.clientNotesFontSize = next;
    applyClientNotesFontSize?.();
    saveUserPreferences?.()?.catch((err) =>
        console.error('Не удалось сохранить настройку размера шрифта:', err),
    );
}

// ---------------------------------------------------------------- Esc и Backspace без своего слоя

const isOpen = (el) => !!el && !el.classList.contains('hidden');

/** Снять запрет прокрутки страницы, когда закрылось последнее окно. */
function releaseScrollLater() {
    requestAnimationFrame(() => {
        if (typeof getVisibleModals !== 'function') return;
        if (getVisibleModals().some((m) => m.id !== 'screenshotLightbox')) return;
        document.body.classList.remove('overflow-hidden', 'modal-open');
    });
}

const closeViewer = (viewer) => {
    if (viewer._modalState?.closeModalFunction) viewer._modalState.closeModalFunction();
    else viewer.classList.add('hidden');
};

/** Окна просмотра записи: Esc и Backspace закрывают их сразу. */
const DETAIL_WINDOWS = ['algorithmModal', 'bookmarkDetailModal', 'reglamentDetailModal'];
const hideDetailWindows = () =>
    DETAIL_WINDOWS.forEach((id) => document.getElementById(id)?.classList.add('hidden'));

/** Клавиши просмотра снимка во весь экран. @returns {boolean} нажатие обработано */
function onLightboxKey(event, lightbox) {
    switch (event.key) {
        case 'Escape': {
            // Esc закрывает всю цепочку: снимок, список снимков и запись, из которой их открыли.
            lightbox._closeLightboxFunction?.();
            const viewer = document.getElementById('screenshotViewerModal');
            if (isOpen(viewer)) closeViewer(viewer);
            hideDetailWindows();
            if (isOpen(document.getElementById('clientAnalyticsClearAllModal')))
                closeClientAnalyticsClearAllModal();
            else if (isOpen(document.getElementById('clientAnalyticsDetailModal')))
                closeClientAnalyticsDetailModal();
            releaseScrollLater();
            break;
        }
        case 'Backspace':
            lightbox._closeLightboxFunction?.();
            releaseScrollLater();
            break;
        case 'ArrowLeft':
            lightbox._navigateImageFunction?.('prev');
            break;
        case 'ArrowRight':
            lightbox._navigateImageFunction?.('next');
            break;
        case 'Tab': {
            const items = [
                ...lightbox.querySelectorAll('button:not([disabled]), [href]:not([disabled])'),
            ].filter(isOnScreen);
            const edge = event.shiftKey ? items[0] : items.at(-1);
            event.stopPropagation();
            if (items.length && document.activeElement !== edge) return true;
            (event.shiftKey ? items.at(-1) : items[0])?.focus();
            event.preventDefault();
            return true;
        }
        default:
            return false;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    return true;
}

/** Esc для окна без своего слоя. */
function closeFrontWindow(front) {
    if (!front) return;
    if (front.id === 'screenshotViewerModal') {
        closeViewer(front);
        hideDetailWindows();
        return;
    }
    if (DETAIL_WINDOWS.includes(front.id)) return void front.classList.add('hidden');
    if (front.id === 'clientAnalyticsClearAllModal') return closeClientAnalyticsClearAllModal();
    if (front.id === 'clientAnalyticsDetailModal') return closeClientAnalyticsDetailModal();

    const isSettings = front.id === 'customizeUIModal' || front.id === 'appCustomizationModal';
    const isForm = isSettings || ['editModal', 'addModal', 'bookmarkModal'].includes(front.id);
    if (isForm && requestCloseModal?.(front) === false) return;
    // «Оформление» с несохранёнными изменениями сначала спрашивает.
    if (
        front.id === 'appCustomizationModal' &&
        window.__copilotCustomizationStudio?.requestClose?.('escape') === false
    )
        return;
    if (isSettings && typeof closeSettingsStackModal === 'function') {
        closeSettingsStackModal(front);
        return;
    }
    front.classList.add('hidden');
    removeEscapeHandler?.(front);
}

/** Backspace — шаг назад: закрыть просмотр записи или вернуться к категориям регламентов. */
function stepBack(front) {
    if (front?.id === 'screenshotViewerModal') closeViewer(front);
    else if (DETAIL_WINDOWS.includes(front?.id)) front.classList.add('hidden');
    else {
        if (isOpen(document.getElementById('reglamentsList')))
            document.getElementById('backToCategories')?.click();
        return;
    }
    releaseScrollLater();
}

/**
 * Просмотр снимков и окна, у которых нет собственного слоя Esc. Несколько окон рядом —
 * закрывается то, что впереди.
 */
export function handleGlobalHotkey(event) {
    const el = document.activeElement;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;

    const lightbox = document.getElementById('screenshotLightbox');
    if (isOpen(lightbox) && onLightboxKey(event, lightbox)) return;

    if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeFrontWindow(topWindow());
        releaseScrollLater();
    } else if (
        event.key === 'Backspace' &&
        !(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
    ) {
        event.preventDefault();
        event.stopPropagation();
        stepBack(topWindow());
    }
}
