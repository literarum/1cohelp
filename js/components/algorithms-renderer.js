'use strict';

/**
 * Модуль рендеринга алгоритмов
 * Содержит функции для отображения деталей алгоритмов
 */

import { exportAlgorithmPdf } from '../features/pdf-export.js';
import { openBeside } from '../ui/modal-windows.js';
import { escapeHtml, linkify } from '../utils/html.js';
import { resolveAdditionalInfo, additionalInfoHtml } from './step-additional-info.js';
import { getStepContentAsText } from '../utils/helpers.js';
import { embedAlgorithmStepScreenshotsInDetail } from '../features/screenshots.js';
import { exampleRichHtml, stepDescriptionViewHtml } from './step-description.js';
import { ui } from '../ui/kit/recipes.js';

// ============================================================================
// ЗАВИСИМОСТИ
// ============================================================================

let isFavorite = null;
let getFavoriteButtonHTML = null;
let showNotification = null;
let renderScreenshotIcon = null;
let handleViewScreenshotClick = null;
let openAnimatedModal = null;
let copyToClipboard = null;
let resetAlgorithmStepExecutionMode = null;
let refreshAlgorithmStepExecutionAvailability = null;

/**
 * Устанавливает зависимости для модуля рендеринга
 */
export function setAlgorithmsRendererDependencies(deps) {
    isFavorite = deps.isFavorite;
    getFavoriteButtonHTML = deps.getFavoriteButtonHTML;
    showNotification = deps.showNotification;
    renderScreenshotIcon = deps.renderScreenshotIcon;
    handleViewScreenshotClick = deps.handleViewScreenshotClick;
    openAnimatedModal = deps.openAnimatedModal;
    copyToClipboard = deps.copyToClipboard;
    resetAlgorithmStepExecutionMode = deps.resetAlgorithmStepExecutionMode;
    refreshAlgorithmStepExecutionAvailability = deps.refreshAlgorithmStepExecutionAvailability;
}

/**
 * Показывает детали алгоритма в модальном окне
 * @param {Object} algorithm - Объект алгоритма
 * @param {string} section - Секция алгоритма
 */
export async function showAlgorithmDetail(algorithm, section) {
    console.log(
        `[showAlgorithmDetail v11 - PDF Export Fix] Вызвана. Алгоритм ID: ${algorithm?.id}, Секция: ${section}`,
    );

    const algorithmModal = document.getElementById('algorithmModal');
    const modalTitleElement = document.getElementById('modalTitle');
    const algorithmStepsContainer = document.getElementById('algorithmSteps');
    const deleteAlgorithmBtn = document.getElementById('deleteAlgorithmBtn');
    const editAlgorithmBtnModal = document.getElementById('editAlgorithmBtn');

    if (!algorithmModal || !modalTitleElement || !algorithmStepsContainer) {
        console.error(
            '[showAlgorithmDetail v11 Error] Не найдены основные элементы модального окна.',
        );
        if (showNotification) {
            showNotification(
                'Критическая ошибка интерфейса: не найдены элементы окна деталей.',
                'error',
            );
        }
        return;
    }
    if (!algorithm || typeof algorithm !== 'object') {
        console.error(
            '[showAlgorithmDetail v11 Error] Передан некорректный объект алгоритма:',
            algorithm,
        );
        if (showNotification) {
            showNotification('Ошибка: Некорректные данные алгоритма.', 'error');
        }
        return;
    }

    // Окно уже показывает другой алгоритм — он остаётся рядом отдельным окном (многооконность).
    openBeside(
        algorithmModal,
        `${section}:${section === 'main' || algorithm.id === 'main' ? 'main' : algorithm.id}`,
    );

    if (typeof resetAlgorithmStepExecutionMode === 'function') {
        resetAlgorithmStepExecutionMode();
    }
    const currentAlgorithmId =
        section === 'main' || algorithm.id === 'main' ? 'main' : algorithm.id || null;
    if (currentAlgorithmId === null) {
        console.error(`[showAlgorithmDetail v11 Error] Не удалось определить ID алгоритма.`);
        if (showNotification) {
            showNotification('Ошибка: Не удалось определить ID алгоритма.', 'error');
        }
        return;
    }

    algorithmModal.dataset.currentAlgorithmId = String(currentAlgorithmId);
    algorithmModal.dataset.currentSection = section;

    modalTitleElement.textContent = algorithm.title ?? 'Детали алгоритма';
    algorithmStepsContainer.innerHTML =
        '<p class="text-gray-500 dark:text-gray-400 text-center py-4">Загрузка шагов...</p>';

    if (deleteAlgorithmBtn) deleteAlgorithmBtn.style.display = section === 'main' ? 'none' : '';
    if (editAlgorithmBtnModal) editAlgorithmBtnModal.style.display = '';

    const headerControlsContainer = modalTitleElement.parentElement.querySelector(
        '.modal-algorithm-toolbar',
    );
    if (headerControlsContainer) {
        let exportButtonContainer = headerControlsContainer.querySelector(
            '.export-btn-placeholder-modal',
        );
        if (!exportButtonContainer) {
            exportButtonContainer = document.createElement('div');
            exportButtonContainer.className =
                'export-btn-placeholder-modal flex h-10 w-10 shrink-0 items-center justify-center';
            const anchor = headerControlsContainer.querySelector('#startStepExecutionBtn');
            if (anchor && anchor.parentNode === headerControlsContainer) {
                headerControlsContainer.insertBefore(exportButtonContainer, anchor);
            } else {
                headerControlsContainer.insertBefore(
                    exportButtonContainer,
                    headerControlsContainer.firstChild,
                );
            }
        }
        if (
            exportButtonContainer &&
            !exportButtonContainer.querySelector('#exportAlgorithmToPdfBtn')
        ) {
            const exportButton = document.createElement('button');
            exportButton.id = 'exportAlgorithmToPdfBtn';
            exportButton.type = 'button';
            exportButton.className = ui('btn ghost none soft', 'inline-flex h-10 w-10 shrink-0 items-center justify-center');
            exportButton.title = 'Экспорт в PDF';
            exportButton.setAttribute('aria-label', 'Экспорт алгоритма в PDF');
            exportButton.innerHTML =
                '<i class="fas fa-file-pdf text-base leading-none" aria-hidden="true"></i>';
            exportButtonContainer.appendChild(exportButton);
        }
        const exportBtn = headerControlsContainer.querySelector('#exportAlgorithmToPdfBtn');
        if (exportBtn) {
            if (exportBtn._clickHandler) {
                exportBtn.removeEventListener('click', exportBtn._clickHandler);
            }
            exportBtn._clickHandler = () => exportAlgorithmPdf(algorithm, section);
            exportBtn.addEventListener('click', exportBtn._clickHandler);
        }

        let favButtonContainer = headerControlsContainer.querySelector(
            '.fav-btn-placeholder-modal',
        );
        if (!favButtonContainer) {
            favButtonContainer = document.createElement('div');
            favButtonContainer.className =
                'fav-btn-placeholder-modal flex h-10 w-10 shrink-0 items-center justify-center';
            const exportHost = headerControlsContainer.querySelector(
                '.export-btn-placeholder-modal',
            );
            if (exportHost && exportHost.parentNode === headerControlsContainer) {
                headerControlsContainer.insertBefore(favButtonContainer, exportHost.nextSibling);
            } else {
                headerControlsContainer.insertBefore(
                    favButtonContainer,
                    headerControlsContainer.firstChild,
                );
            }
        }

        if (section === 'main' || currentAlgorithmId === 'main') {
            favButtonContainer.innerHTML = '';
            console.log(
                "[showAlgorithmDetail v11] Кнопка 'В избранное' скрыта для главного алгоритма в модальном окне.",
            );
        } else {
            const itemType = 'algorithm';
            const itemId = currentAlgorithmId;
            const itemSection = section;
            const itemTitle = algorithm.title;
            const itemDesc =
                algorithm.steps?.[0]?.description ||
                algorithm.steps?.[0]?.title ||
                algorithm.description ||
                '';
            const isFav = isFavorite ? isFavorite(itemType, itemId) : false;
            if (getFavoriteButtonHTML) {
                favButtonContainer.innerHTML = getFavoriteButtonHTML(
                    itemId,
                    itemType,
                    itemSection,
                    itemTitle,
                    itemDesc,
                    isFav,
                    'algorithm-modal-toolbar',
                );
                console.log(
                    `[showAlgorithmDetail v11] Кнопка 'В избранное' отображена для алгоритма ID ${itemId} в модальном окне.`,
                );
            }
        }
    } else {
        console.warn(
            '[showAlgorithmDetail v11] Контейнер для кнопок управления в шапке модалки не найден.',
        );
    }

    const isMainAlgorithm = section === 'main';

    try {
        if (!algorithm.steps || !Array.isArray(algorithm.steps)) {
            throw new Error('Данные шагов отсутствуют или некорректны.');
        }

        const stepHtmlPromises = algorithm.steps.map(async (step, index) => {
            if (!step || typeof step !== 'object') {
                console.warn(
                    `[showAlgorithmDetail v11 Step Render Warn] Пропуск невалидного объекта шага на индексе ${index}:`,
                    step,
                );
                return `<div class="algorithm-step bg-red-100 dark:bg-red-900/30 border-l-4 border-red-500 p-4 mb-3 rounded shadow-sm text-red-700 dark:text-red-300">Ошибка: Некорректные данные для шага ${
                    index + 1
                }.</div>`;
            }

            const addInfo = resolveAdditionalInfo(step);
            const additionalInfoTopHTML = addInfo.top.text
                ? additionalInfoHtml(addInfo.top.text, addInfo.top.level, 'top', linkify, addInfo.top.html)
                : '';

            let screenshotIconHtml = '';
            let iconContainerHtml = '';
            if (!isMainAlgorithm) {
                const hasSavedScreenshotIds =
                    Array.isArray(step.screenshotIds) && step.screenshotIds.length > 0;
                if (renderScreenshotIcon) {
                    screenshotIconHtml = renderScreenshotIcon(
                        currentAlgorithmId,
                        index,
                        hasSavedScreenshotIds,
                    );
                    if (screenshotIconHtml) {
                        iconContainerHtml = `<div class="inline-block ml-2 align-middle">${screenshotIconHtml}</div>`;
                    }
                }
            }

            const descriptionHtml = stepDescriptionViewHtml(
                step,
                `mt-1 text-base ${iconContainerHtml ? 'clear-both' : ''} break-words`,
                'Нет описания.',
            );
            let exampleHtml = '';
            const exampleRich = exampleRichHtml(step);
            if (exampleRich) {
                exampleHtml = `<div class="example-container mt-2 text-sm break-words step-rich-view bookmark-rich-content rich-text-view">${typeof step.example === 'string' ? '<strong>Пример:</strong>' : ''}${exampleRich}</div>`;
            } else if (step.example) {
                exampleHtml = `<div class="example-container mt-2 text-sm prose dark:prose-invert max-w-none break-words">`;
                if (
                    typeof step.example === 'object' &&
                    step.example.type === 'list' &&
                    Array.isArray(step.example.items)
                ) {
                    if (step.example.intro)
                        exampleHtml += `<p class="italic mb-1">${linkify(step.example.intro)}</p>`;
                    exampleHtml += `<ul class="list-disc list-inside pl-5 space-y-0.5">`;
                    step.example.items.forEach(
                        (item) => (exampleHtml += `<li>${linkify(String(item))}</li>`),
                    );
                    exampleHtml += `</ul>`;
                } else if (typeof step.example === 'string') {
                    exampleHtml += `<strong>Пример:</strong><p class="mt-1">${linkify(step.example)}</p>`;
                } else {
                    try {
                        exampleHtml += `<strong>Пример (данные):</strong><pre class="text-xs bg-gray-200 dark:bg-gray-600 p-2 rounded mt-1 overflow-x-auto font-mono whitespace-pre-wrap"><code>${escapeHtml(
                            JSON.stringify(step.example, null, 2),
                        )}</code></pre>`;
                    } catch {
                        exampleHtml += `<div class="text-xs text-red-500 mt-1">[Ошибка формата примера]</div>`;
                    }
                }
                exampleHtml += `</div>`;
            }

            const additionalInfoBottomHTML = addInfo.bottom.text
                ? additionalInfoHtml(addInfo.bottom.text, addInfo.bottom.level, 'bottom', linkify, addInfo.bottom.html)
                : '';

            const stepTitle = escapeHtml(step.title ?? `Шаг ${index + 1}`);
            const copyableAttr =
                isMainAlgorithm && step.isCopyable
                    ? ' data-copyable-step="1" data-step-index="' + index + '"'
                    : '';
            const stepIndexDataAttr = !isMainAlgorithm ? ` data-step-index="${index}"` : '';
            const stepHTML = `
                 <div class="algorithm-step bg-gray-50 dark:bg-gray-700 p-4 rounded-lg shadow-sm border-l-4 border-primary mb-3 relative${copyableAttr ? ' copyable-step-active cursor-pointer' : ''}"${stepIndexDataAttr}${copyableAttr} title="${copyableAttr ? 'Нажмите, чтобы скопировать содержимое шага' : ''}">
                     ${additionalInfoTopHTML}
                     <h3 class="font-bold text-lg ${
                         iconContainerHtml ? 'inline' : ''
                     }" title="${stepTitle}">${stepTitle}</h3>
                     ${iconContainerHtml}
                     ${descriptionHtml}
                     ${exampleHtml}
                     ${additionalInfoBottomHTML}
                 </div>`;
            return stepHTML;
        });

        const stepsHtmlArray = await Promise.all(stepHtmlPromises);
        algorithmStepsContainer.innerHTML = stepsHtmlArray.join('');

        if (!isMainAlgorithm) {
            try {
                await embedAlgorithmStepScreenshotsInDetail(
                    algorithmStepsContainer,
                    algorithm,
                    currentAlgorithmId,
                );
            } catch (embedErr) {
                console.warn(
                    '[showAlgorithmDetail v11] Не удалось встроить превью скриншотов шагов:',
                    embedErr,
                );
            }
        }

        if (isMainAlgorithm && typeof copyToClipboard === 'function') {
            algorithmStepsContainer
                .querySelectorAll('.algorithm-step[data-copyable-step="1"]')
                .forEach((el) => {
                    const index = parseInt(el.dataset.stepIndex, 10);
                    if (Number.isNaN(index) || !algorithm.steps || !algorithm.steps[index]) return;
                    el.addEventListener('click', (e) => {
                        if (
                            e.target.closest('h3') ||
                            e.target.closest('a') ||
                            e.target.closest('button') ||
                            e.target.closest('[role="button"]')
                        )
                            return;
                        const step = algorithm.steps[index];
                        if (step && step.isCopyable) {
                            const textToCopy = getStepContentAsText(step);
                            if (textToCopy && textToCopy.trim()) {
                                copyToClipboard(textToCopy, 'Содержимое шага скопировано!');
                            }
                        }
                    });
                });
        }

        if (!isMainAlgorithm && handleViewScreenshotClick) {
            const newButtons = algorithmStepsContainer.querySelectorAll('.view-screenshot-btn');
            if (newButtons.length > 0) {
                newButtons.forEach((button) => {
                    button.removeEventListener('click', handleViewScreenshotClick);
                    button.addEventListener('click', handleViewScreenshotClick);
                });
            }
        }
    } catch (error) {
        console.error('[showAlgorithmDetail v11 Step Render Error]', error);
        algorithmStepsContainer.innerHTML = `<p class="text-red-500 p-4 text-center">Ошибка при отображении шагов: ${error.message}</p>`;
    }

    if (currentAlgorithmId !== 'main' && typeof window.renderPdfAttachmentsSection === 'function') {
        algorithmStepsContainer
            .querySelectorAll('.pdf-attachments-section, .pdf-host-area')
            .forEach((el) => el.remove());
        window.renderPdfAttachmentsSection(
            algorithmStepsContainer,
            'algorithm',
            String(currentAlgorithmId),
            {
                readOnly: true,
                readOnlyEmptyLink: {
                    leadLabel: 'PDF-файлы',
                    onActivate: () => {
                        if (typeof window.editAlgorithm === 'function') {
                            window.editAlgorithm(currentAlgorithmId, section);
                        } else {
                            showNotification?.('Редактирование алгоритма недоступно.', 'error');
                        }
                    },
                },
            },
        );
    }

    if (typeof refreshAlgorithmStepExecutionAvailability === 'function') {
        refreshAlgorithmStepExecutionAvailability();
    }

    if (openAnimatedModal) {
        openAnimatedModal(algorithmModal);
    } else {
        algorithmModal.classList.remove('hidden');
        document.body.classList.add('modal-open');
    }
    console.log(`[showAlgorithmDetail v11 Info] Модальное окно #${algorithmModal.id} показано.`);
}
