'use strict';

import { isBackdropClosable } from './modal-choreographer.js';

let deps = {
    getVisibleModals: null,
    getTopmostModal: null,
    requestCloseModal: null,
    removeEscapeHandler: null,
};

let isHandlerAttached = false;

export function setModalOverlayHandlerDependencies(dependencies) {
    deps = { ...deps, ...dependencies };
}

export function initModalOverlayHandler() {
    if (isHandlerAttached) return;
    isHandlerAttached = true;

    document.addEventListener('click', (event) => {
        // Реагируем только на клик по самому оверлею модалки (id …Modal). Раньше видимость
        // всех модалок проверялась на любой клик — синхронный пересчёт стилей на каждом
        // переключении вкладки и нажатии кнопки.
        const target = event.target;
        if (!target || typeof target.id !== 'string' || !target.id.endsWith('Modal')) return;
        const visibleModals = deps.getVisibleModals?.() ?? [];
        if (!visibleModals.length) {
            return;
        }

        const topmostModal = deps.getTopmostModal?.(visibleModals);
        if (!topmostModal) {
            return;
        }

        if (event.target === topmostModal && !isBackdropClosable(topmostModal)) {
            /* Закрытие по клику на оверлей отключено: только явные кнопки, крестик или Esc. */
            const innerContainer = topmostModal.querySelector(
                '.modal-inner-container, .engineering-cockpit-shell, .bg-white.dark\\:bg-gray-800',
            );
            if (innerContainer) {
                innerContainer.classList.add('shake-animation');
                setTimeout(() => innerContainer.classList.remove('shake-animation'), 500);
            }
        }
    });
}
