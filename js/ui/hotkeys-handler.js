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
import { bindHotkey, isTypingField, listenKeys, pushEscape } from '../services/hotkeys.js';
import { hasOpenWindow, setupCloseWindows } from './close-windows.js';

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
    // Открыты окна — Esc закрывает их, поиск подождёт.
    if (hasOpenWindow()) return false;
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

const lightboxElement = () => document.getElementById('screenshotLightbox');

/** @type {(() => void)[]} отписки прошлой настройки */
let offHotkeys = [];

/**
 * Назначает действия сочетаниям из js/services/hotkeys-registry.js, слой Esc для полей поиска
 * и правила закрытия окон (Esc — все, Backspace — верхнее).
 */
export function setupHotkeys() {
    offHotkeys.forEach((off) => off());
    const bind = (id, run, when) => offHotkeys.push(bindHotkey(id, run, { when }));
    offHotkeys = [];

    setupCloseWindows({
        getVisibleModals: () => (typeof getVisibleModals === 'function' ? getVisibleModals() : []),
        closeWindow: closePlainWindow,
        backOnPage,
        afterClose: releaseScrollLater,
    });
    offHotkeys.push(
        pushEscape(onSearchEscape, {
            element: focusedSearchField,
            isOpen: focusedSearchField,
            level: 'field',
        }),
        pushEscape(() => lightboxElement()?._closeLightboxFunction?.(), {
            element: lightboxElement,
            isOpen: () => isOpen(lightboxElement()),
        }),
        listenKeys(onLightboxKey),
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
    if (typeof getVisibleModals !== 'function' || typeof getTopmostModal !== 'function')
        return null;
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

// ---------------------------------------------------------------- окна без своего слоя

const isOpen = (el) => !!el && !el.classList.contains('hidden');

/** Снять запрет прокрутки страницы, когда закрылось последнее окно. */
function releaseScrollLater() {
    requestAnimationFrame(() => {
        if (typeof getVisibleModals !== 'function') return;
        if (getVisibleModals().some((m) => m.id !== 'screenshotLightbox')) return;
        document.body.classList.remove('overflow-hidden', 'modal-open');
    });
}

/** Закрыть окно, у которого нет своего слоя. */
function closePlainWindow(el) {
    if (el.id === 'screenshotViewerModal' && el._modalState?.closeModalFunction)
        return void el._modalState.closeModalFunction();
    if (el.id === 'clientAnalyticsClearAllModal') return closeClientAnalyticsClearAllModal();
    if (el.id === 'clientAnalyticsDetailModal') return closeClientAnalyticsDetailModal();

    const isSettings = el.id === 'customizeUIModal' || el.id === 'appCustomizationModal';
    const isForm = isSettings || ['editModal', 'addModal', 'bookmarkModal'].includes(el.id);
    if (isForm && requestCloseModal?.(el) === false) return;
    if (isSettings && typeof closeSettingsStackModal === 'function') {
        closeSettingsStackModal(el);
        return;
    }
    el.classList.add('hidden');
    removeEscapeHandler?.(el);
}

/** Открытых окон нет: Backspace возвращает к категориям регламентов. */
function backOnPage() {
    if (!isOpen(document.getElementById('reglamentsList'))) return false;
    const btn = document.getElementById('backToCategories');
    btn?.click();
    return !!btn;
}

/** Просмотр снимка во весь экран: листание и Tab по его кнопкам. */
function onLightboxKey(event) {
    const lightbox = lightboxElement();
    if (!isOpen(lightbox) || isTypingField()) return;
    if (event.key === 'ArrowLeft') lightbox._navigateImageFunction?.('prev');
    else if (event.key === 'ArrowRight') lightbox._navigateImageFunction?.('next');
    else if (event.key === 'Tab') {
        const items = [
            ...lightbox.querySelectorAll('button:not([disabled]), [href]:not([disabled])'),
        ].filter(isOnScreen);
        event.stopPropagation();
        if (items.length && document.activeElement !== (event.shiftKey ? items[0] : items.at(-1)))
            return;
        (event.shiftKey ? items.at(-1) : items[0])?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
}
