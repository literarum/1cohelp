'use strict';

/**
 * Esc для обычных окон приложения: закрывается то, что сверху, и только после проверки
 * несохранённых изменений. Очередь нажатий ведёт js/services/hotkeys.js.
 */

import { pushEscape } from '../services/hotkeys.js';

let deps = {
    getVisibleModals: null,
    getTopmostModal: null,
    requestCloseModal: null,
    closeSettingsStackModal: null,
};

export function setEscapeHandlerDependencies(dependencies) {
    deps = { ...deps, ...dependencies };
}

const SETTINGS_WINDOWS = new Set(['appCustomizationModal', 'customizeUIModal']);

export function addEscapeHandler(modalElement) {
    if (!modalElement || modalElement._escapeHandlerInstance) return;
    modalElement._escapeHandlerInstance = pushEscape(
        () => {
            const topmost = deps.getTopmostModal?.(deps.getVisibleModals?.() ?? []);
            if (topmost?.id !== modalElement.id) return false;
            // Раньше Esc в формах алгоритма и закладки закрывал их молча, и введённое терялось.
            if (deps.requestCloseModal?.(modalElement) === false) return true;
            if (SETTINGS_WINDOWS.has(modalElement.id) && deps.closeSettingsStackModal) {
                deps.closeSettingsStackModal(modalElement);
                return true;
            }
            modalElement.classList.add('hidden');
            removeEscapeHandler(modalElement);
            return true;
        },
        // У полей внутри окна бывает свой Esc — он раньше.
        { element: modalElement, phase: 'bubble' },
    );
}

export function removeEscapeHandler(modalElement) {
    modalElement?._escapeHandlerInstance?.();
    if (modalElement) delete modalElement._escapeHandlerInstance;
}
