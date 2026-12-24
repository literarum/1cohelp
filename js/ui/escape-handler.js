'use strict';

/**
 * Закрытие обычных окон приложения по Esc и Backspace: только после проверки несохранённых
 * изменений. Очередь нажатий ведёт js/services/hotkeys.js, порядок окон — close-windows.js.
 */

import { pushEscape } from '../services/hotkeys.js';

let deps = {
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
        { element: modalElement },
    );
}

export function removeEscapeHandler(modalElement) {
    modalElement?._escapeHandlerInstance?.();
    if (modalElement) delete modalElement._escapeHandlerInstance;
}
