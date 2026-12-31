'use strict';

/**
 * Глобальная палитра команд (Ctrl+K / Cmd+K).
 * Единая точка входа: поиск по алгоритмам, XML‑отчётам, ошибкам, глобальный поиск по индексу и глобальные действия.
 */

import { formatDateTime } from '../../utils/datetime.js';
import { runSearch, runSearchWithGlobal } from './search.js';
import { handleSearchResultClick } from '../search.js';
import { executeModalPaletteCommand } from './modal-commands.js';
import * as ui from './ui.js';
import { getRecentIds, addRecentId, clearRecentIds, reorderByRecent } from './recent.js';
import { NavigationSource } from '../contextual-back-navigation.js';
import { listenKeys, pushEscape } from '../../services/hotkeys.js';

const NAV_FROM_PALETTE = { navigationSource: NavigationSource.PROGRAMMATIC };

let setActiveTab = null;
let showAlgorithmDetail = null;
let algorithms = null;
let showNotification = null;
let getVisibleModals = null;

export function setCommandPaletteDependencies(deps) {
    if (deps.setActiveTab !== undefined) setActiveTab = deps.setActiveTab;
    if (deps.showAlgorithmDetail !== undefined) showAlgorithmDetail = deps.showAlgorithmDetail;
    if (deps.algorithms !== undefined) algorithms = deps.algorithms;
    if (deps.showNotification !== undefined) showNotification = deps.showNotification;
    if (deps.getVisibleModals !== undefined) getVisibleModals = deps.getVisibleModals;
}

function selectResult(result) {
    if (!result || !result.payload) return;
    if (result.id) addRecentId(result.id);
    closeCommandPalette();

    if (result.payload.fullResult) {
        handleSearchResultClick(result.payload.fullResult);
        return;
    }

    if (result.type === 'algorithm' && result.payload.algorithm && result.payload.section) {
        if (typeof setActiveTab === 'function')
            setActiveTab(result.payload.section, false, NAV_FROM_PALETTE);
        setTimeout(() => {
            if (typeof showAlgorithmDetail === 'function') {
                showAlgorithmDetail(result.payload.algorithm, result.payload.section);
            }
        }, 100);
        return;
    }

    if (result.type === 'modal' && result.payload.modalKey) {
        executeModalPaletteCommand(result.payload.modalKey, { setActiveTab }).then((ok) => {
            if (!ok && typeof showNotification === 'function') {
                showNotification('Не удалось открыть выбранное окно');
            }
        });
        return;
    }

    if (result.type === 'action' && result.payload.action) {
        const action = result.payload.action;
        if (action === 'openSettings') {
            document.getElementById('customizeUIBtn')?.click();
        } else if (action === 'openHotkeys') {
            document.getElementById('showHotkeysBtn')?.click();
        } else if (action === 'runHealthDiagnostic') {
            if (
                typeof window.runManualFullDiagnostic === 'function' &&
                typeof window.showHealthReportModal === 'function'
            ) {
                window
                    .runManualFullDiagnostic()
                    .then((report) => window.showHealthReportModal(report))
                    .catch((err) => {
                        window.showHealthReportModal({
                            errors: [{ title: 'Ошибка', message: err?.message || String(err) }],
                            warnings: [],
                            checks: [],
                            startedAt: formatDateTime(new Date(), '', { seconds: true }),
                            finishedAt: formatDateTime(new Date(), '', { seconds: true }),
                            success: false,
                            error: err?.message || String(err),
                        });
                    });
            }
        } else if (action === 'exportDatabase') {
            document.getElementById('exportDataBtn')?.click();
        } else if (action === 'importDatabase') {
            document.getElementById('importDataBtn')?.click();
        } else if (action === 'toggleTheme') {
            document.getElementById('themeToggle')?.click();
        } else if (action === 'forceReload') {
            document.getElementById('forceReloadBtn')?.click();
        } else if (action === 'openFavorites') {
            document.getElementById('showFavoritesHeaderBtn')?.click();
        } else if (action === 'openClientNotesWindow') {
            document.getElementById('openClientNotesWindowBtn')?.click();
        } else if (action === 'openClientNotesPopup') {
            document.getElementById('openClientNotesPopupBtn')?.click();
        } else if (action === 'addBookmark') {
            document.getElementById('addBookmarkBtn')?.click();
        } else if (action === 'addReglament') {
            document.getElementById('addReglamentBtn')?.click();
        } else if (action === 'addCibLink') {
            document.getElementById('addLinkBtn')?.click();
        } else if (action === 'addExtLink') {
            document.getElementById('addExtLinkBtn')?.click();
        } else if (action === 'clearClientData') {
            document.getElementById('clearClientDataBtn')?.click();
        } else if (action === 'exportClientDataToTxt') {
            if (typeof window.exportClientDataToTxt === 'function') {
                window.exportClientDataToTxt();
            } else {
                document.getElementById('exportTextBtn')?.click();
            }
        } else if (action === 'timerToggle') {
            document.getElementById('timerToggleButton')?.click();
        } else if (action === 'timerReset') {
            document.getElementById('timerResetButton')?.click();
        } else if (action === 'showNoInnModal') {
            if (typeof window.showNoInnModal === 'function') {
                window.showNoInnModal();
            } else {
                document.getElementById('noInnLink')?.click();
            }
        } else if (action === 'clearRecent') {
            clearRecentIds();
            if (typeof showNotification === 'function') showNotification('Недавние очищены');
        } else if (action === 'organizeBookmarks') {
            document.getElementById('organizeBookmarksBtn')?.click();
        } else if (action === 'clearFavorites') {
            document.getElementById('clearFavoritesBtn')?.click();
        } else if (action === 'openRecentlyDeleted') {
            if (typeof window.openRecentlyDeletedModal === 'function') {
                window.openRecentlyDeletedModal();
            } else {
                document.getElementById('openRecentlyDeletedBtn')?.click();
            }
        } else if (action === 'openEngineeringCockpit') {
            if (typeof window.openEngineeringCockpit === 'function') {
                window.openEngineeringCockpit();
            }
        }
        return;
    }

    if (result.payload.tabId && typeof setActiveTab === 'function') {
        setActiveTab(result.payload.tabId, false, NAV_FROM_PALETTE);
    }
}

let offKeys = null;
let inputHandler = null;
const GLOBAL_SEARCH_DEBOUNCE_MS = 200;
let globalSearchDebounceTimer = null;
/** Монотонный номер запроса глобального поиска — отсекаем устаревшие async-ответы (out-of-order) */
let paletteSearchGeneration = 0;

export function openCommandPalette() {
    ui.setUiCallbacks({ selectResult });
    const modal = ui.getOrCreateModal();
    modal.classList.remove('hidden');
    const inputEl = ui.getInputEl();
    if (inputEl) {
        inputEl.value = '';
        if (inputHandler) inputEl.removeEventListener('input', inputHandler);
        inputHandler = () => {
            const q = inputEl.value;
            const syncResults = runSearch(q, algorithms);
            const recentIds = getRecentIds();
            ui.renderResults(reorderByRecent(syncResults, recentIds), {
                recentIds: q.trim() ? [] : recentIds,
            });
            if (!q.trim()) {
                if (globalSearchDebounceTimer) {
                    clearTimeout(globalSearchDebounceTimer);
                    globalSearchDebounceTimer = null;
                }
                paletteSearchGeneration += 1;
                inputEl.removeAttribute('aria-busy');
                return;
            }
            if (globalSearchDebounceTimer) clearTimeout(globalSearchDebounceTimer);
            globalSearchDebounceTimer = setTimeout(() => {
                globalSearchDebounceTimer = null;
                const gen = (paletteSearchGeneration += 1);
                const qTrim = q.trim();
                inputEl.setAttribute('aria-busy', 'true');
                runSearchWithGlobal(q, algorithms)
                    .then((merged) => {
                        if (gen !== paletteSearchGeneration) return;
                        if (inputEl.value.trim() !== qTrim) return;
                        ui.renderResults(reorderByRecent(merged, getRecentIds()));
                    })
                    .catch((err) => {
                        console.warn('[command-palette] runSearchWithGlobal:', err);
                    })
                    .finally(() => {
                        if (gen === paletteSearchGeneration) {
                            inputEl.removeAttribute('aria-busy');
                        }
                    });
            }, GLOBAL_SEARCH_DEBOUNCE_MS);
        };
        inputEl.addEventListener('input', inputHandler);
    }
    const initialResults = runSearch('', algorithms);
    const recentIds = getRecentIds();
    ui.renderResults(reorderByRecent(initialResults, recentIds), { recentIds });
    offKeys?.();
    const offEscape = pushEscape(closeCommandPalette, { element: modal });
    const offList = listenKeys((e) => ui.onKeydown(e), { phase: 'capture' });
    // Единственное окно, которое закрывается щелчком по свободному месту.
    const onFree = (e) => {
        if (e.target === modal) closeCommandPalette();
    };
    modal.addEventListener('click', onFree);
    offKeys = () => {
        modal.removeEventListener('click', onFree);
        offEscape();
        offList();
    };
    requestAnimationFrame(() => inputEl?.focus());
}

export function closeCommandPalette() {
    if (globalSearchDebounceTimer) {
        clearTimeout(globalSearchDebounceTimer);
        globalSearchDebounceTimer = null;
    }
    paletteSearchGeneration += 1;
    const inputEl = ui.getInputEl();
    inputEl?.removeAttribute('aria-busy');
    ui.hide();
    if (typeof getVisibleModals === 'function' && getVisibleModals().length === 0) {
        document.body.classList.remove('modal-open', 'overflow-hidden');
    }
    offKeys?.();
    offKeys = null;
}

export function initCommandPalette() {
    ui.setUiCallbacks({ selectResult });
    ui.getOrCreateModal();
    const btn = document.getElementById('openCommandPaletteBtn');
    if (btn && !btn.dataset.commandPaletteBound) {
        btn.addEventListener('click', openCommandPalette);
        btn.dataset.commandPaletteBound = 'true';
    }
    console.log('[command-palette] Палитра команд инициализирована (Ctrl+K / Cmd+K).');
}
