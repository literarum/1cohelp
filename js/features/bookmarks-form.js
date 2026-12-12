'use strict';

import { getFromIndexedDB } from '../db/indexeddb.js';
import { parseTagsFromUserString } from '../features/global-tags.js';
import { flushPendingPdfRenamesInContainer } from '../features/pdf-attachments.js';
import {
    normalizeUrlInput,
    setFieldError,
    clearFieldError,
    autoClearErrorOnInput,
    shakeField,
} from '../ui/form-helpers.js';
import { recordStoreEntityHistoryAfterSave } from '../history/store-record-history.js';
import {
    bookmarkDescriptionState,
    bookmarkInlineTempKeys,
    resolveBookmarkInlineTempShots,
} from './bookmark-rich-text.js';
import { EmptyState } from '../ui/kit/feedback.js';
import { Spinner } from '../ui/kit/feedback.js';

// ============================================================================
// BOOKMARKS FORM SUBMIT (вынос из script.js)
// ============================================================================

let State = null;
let ARCHIVE_FOLDER_ID = null;
let showNotification = null;
let addPdfRecords = null;
let updateSearchIndex = null;
let loadBookmarks = null;
let filterBookmarks = null;
let getVisibleModals = null;

export function setBookmarksFormDependencies(deps) {
    State = deps.State;
    ARCHIVE_FOLDER_ID = deps.ARCHIVE_FOLDER_ID;
    showNotification = deps.showNotification;
    addPdfRecords = deps.addPdfRecords;
    updateSearchIndex = deps.updateSearchIndex;
    loadBookmarks = deps.loadBookmarks;
    filterBookmarks = deps.filterBookmarks;
    getVisibleModals = deps.getVisibleModals;
}

export async function handleBookmarkFormSubmit(event) {
    event.preventDefault();
    const form = event.target;
    const modal = form.closest('#bookmarkModal');
    const saveButton = modal?.querySelector('#saveBookmarkBtn');

    console.log('[handleBookmarkFormSubmit v6 - Archive Logic] Function start.');

    if (!form) {
        console.error('handleBookmarkFormSubmit v6: CRITICAL - event.target is not the form!');
        if (typeof showNotification === 'function')
            showNotification('Критическая ошибка: форма не найдена.', 'error');
        return;
    }
    if (!modal) {
        console.error(
            'handleBookmarkFormSubmit v6: CRITICAL - Could not find parent modal #bookmarkModal.',
        );
        if (typeof showNotification === 'function')
            showNotification('Критическая ошибка интерфейса: окно не найдено.', 'error');
        if (saveButton) saveButton.disabled = false;
        return;
    }
    if (!saveButton) {
        console.error(
            'handleBookmarkFormSubmit v6: CRITICAL - Could not find save button #saveBookmarkBtn within modal.',
        );
        if (typeof showNotification === 'function')
            showNotification(
                'Критическая ошибка интерфейса: не найдена кнопка сохранения.',
                'error',
            );
        const potentialSaveButton = document.getElementById('saveBookmarkBtn');
        if (potentialSaveButton) potentialSaveButton.disabled = false;
        return;
    }

    console.log('[handleBookmarkFormSubmit v6] Modal, form, and save button found. Proceeding...');

    if (saveButton.disabled) return;
    saveButton.disabled = true;
    try {
        await flushPendingPdfRenamesInContainer(modal);
    } catch (flushPdfErr) {
        console.warn('[handleBookmarkFormSubmit] flush PDF renames:', flushPdfErr);
    }

    saveButton.innerHTML = `${Spinner.html({ class: 'mr-1' })} Сохранение...`;

    const id = form.elements.bookmarkId.value;
    const title = form.elements.bookmarkTitle.value.trim();
    const urlRaw = form.elements.bookmarkUrl.value.trim();
    const descriptionState = bookmarkDescriptionState(form);
    const { description, hasImages } = descriptionState;
    let { descriptionHtml } = descriptionState;
    const inlineImages = form._bookmarkEditor?.inlineImages || null;

    const folderValue = form.elements.bookmarkFolder.value;
    let folder;
    if (folderValue === ARCHIVE_FOLDER_ID) {
        folder = ARCHIVE_FOLDER_ID;
        console.log("[handleBookmarkFormSubmit v6] Выбрана папка 'Архив'.");
    } else if (folderValue === '') {
        folder = null;
        console.log('[handleBookmarkFormSubmit v6] Папка не выбрана (Без папки).');
    } else {
        const parsedFolderId = parseInt(folderValue, 10);
        if (!isNaN(parsedFolderId)) {
            folder = parsedFolderId;
            console.log(`[handleBookmarkFormSubmit v6] Выбрана обычная папка с ID: ${folder}.`);
        } else {
            folder = null;
            console.warn(
                `[handleBookmarkFormSubmit v6] Некорректный ID папки '${folderValue}'. Установлено 'Без папки'.`,
            );
        }
    }

    const restoreSaveButton = () => {
        saveButton.disabled = false;
        saveButton.innerHTML = id
            ? '<i class="fas fa-save mr-1"></i> Сохранить изменения'
            : '<i class="fas fa-plus mr-1"></i> Добавить';
    };
    const failField = (input, message) => {
        restoreSaveButton();
        setFieldError(input, message);
        autoClearErrorOnInput(input);
        shakeField(input);
        if (input === form.elements.bookmarkDescription && form._bookmarkEditor) form._bookmarkEditor.focus();
        else input.focus();
    };
    ['bookmarkTitle', 'bookmarkUrl', 'bookmarkDescription'].forEach((n) =>
        clearFieldError(form.elements[n]),
    );

    if (!title) {
        failField(form.elements.bookmarkTitle, 'Введите название закладки');
        return;
    }
    let url = '';
    if (urlRaw) {
        const normalized = normalizeUrlInput(urlRaw);
        if (!normalized.ok) {
            failField(form.elements.bookmarkUrl, normalized.error);
            return;
        }
        url = normalized.url;
    }
    if (inlineImages?.isBusy?.()) {
        restoreSaveButton();
        if (typeof showNotification === 'function')
            showNotification('Подождите: изображение ещё обрабатывается.', 'warning');
        return;
    }
    if (!url && !description && !hasImages) {
        failField(
            form.elements.bookmarkDescription,
            'Укажите описание — без URL закладка хранит только текст',
        );
        return;
    }

    const screenshotOps = [];
    const newScreenshotBlobs = form._tempScreenshotBlobs || [];
    const idsToDeleteStr = form.dataset.screenshotsToDelete || '';

    newScreenshotBlobs.forEach((blob) => {
        if (blob instanceof Blob) screenshotOps.push({ action: 'add', blob });
    });
    // Изображения в тексте: черновики, на которые есть ссылки, записываются в той же транзакции.
    const inlineDrafts = inlineImages?.drafts?.() || new Map();
    for (const key of bookmarkInlineTempKeys(descriptionHtml)) {
        const blob = inlineDrafts.get(key);
        if (blob instanceof Blob) screenshotOps.push({ action: 'add', blob, tempKey: key });
    }
    const idsToDelete = new Set(
        idsToDeleteStr
            .split(',')
            .map((idStr) => parseInt(idStr.trim(), 10))
            .filter((idNum) => !isNaN(idNum) && idNum > 0),
    );
    // Убранные из текста изображения удаляются (до сохранения их можно вернуть через Ctrl+Z).
    for (const removedId of inlineImages?.removedShotIds?.() || []) idsToDelete.add(removedId);
    idsToDelete.forEach((idToDelete) =>
        screenshotOps.push({ action: 'delete', oldScreenshotId: idToDelete }),
    );
    console.log(
        `[Save Bookmark v6 TX] Запланировано ${screenshotOps.length} операций со скриншотами.`,
    );

    const isEditing = !!id;
    let finalId = isEditing ? parseInt(id, 10) : null;
    let oldData = null;
    let existingIdsToKeep = [];
    const tagsRaw = form.elements.bookmarkTags && form.elements.bookmarkTags.value;
    const tagsList = parseTagsFromUserString(typeof tagsRaw === 'string' ? tagsRaw : '');

    const newDataBase = {
        title,
        url: url || null,
        description: description || null,
        descriptionHtml,
        folder: folder,
    };
    if (tagsList.length > 0) newDataBase.tags = tagsList;
    else delete newDataBase.tags;
    // Что открывать по нажатию на карточку: по умолчанию сайт; «текст» хранится только при наличии URL.
    const openModeValue = form.querySelector?.('input[name="bookmarkOpenMode"]:checked')?.value;
    if (url && openModeValue === 'text') newDataBase.openMode = 'text';

    let transaction;
    let saveSuccessful = false;

    try {
        if (!State.db) throw new Error('База данных недоступна');
        transaction = State.db.transaction(['bookmarks', 'screenshots'], 'readwrite');
        const bookmarksStore = transaction.objectStore('bookmarks');
        const screenshotsStore = transaction.objectStore('screenshots');
        console.log('[Save Bookmark v6 TX] Транзакция начата.');

        const timestamp = new Date().toISOString();
        let bookmarkReadyPromise;

        if (isEditing) {
            newDataBase.id = finalId;
            console.log(`[Save Bookmark v6 TX] Редактирование закладки ID: ${finalId}`);
            // eslint-disable-next-line no-async-promise-executor
            bookmarkReadyPromise = new Promise(async (resolve, reject) => {
                try {
                    const request = bookmarksStore.get(finalId);
                    request.onsuccess = (e) => {
                        oldData = e.target.result;
                        if (oldData) {
                            newDataBase.dateAdded = oldData.dateAdded || timestamp;
                            const deletedIdsSet = new Set(
                                screenshotOps
                                    .filter((op) => op.action === 'delete')
                                    .map((op) => op.oldScreenshotId),
                            );
                            existingIdsToKeep = (oldData.screenshotIds || []).filter(
                                (existingId) => !deletedIdsSet.has(existingId),
                            );
                        } else {
                            newDataBase.dateAdded = timestamp;
                        }
                        resolve();
                    };
                    request.onerror = (e) =>
                        reject(
                            e.target.error ||
                                new Error(`Не удалось получить старые данные для ID ${finalId}`),
                        );
                } catch (fetchError) {
                    reject(fetchError);
                }
            });
            newDataBase.dateUpdated = timestamp;
        } else {
            newDataBase.dateAdded = timestamp;
            delete newDataBase.id;
            console.log('[Save Bookmark v6 TX] Добавление новой закладки...');
            bookmarkReadyPromise = new Promise((resolve, reject) => {
                const request = bookmarksStore.add(newDataBase);
                request.onsuccess = (e) => {
                    finalId = e.target.result;
                    newDataBase.id = finalId;
                    resolve();
                };
                request.onerror = (e) =>
                    reject(e.target.error || new Error('Ошибка добавления закладки'));
            });
        }

        await bookmarkReadyPromise;

        if (finalId === null || finalId === undefined)
            throw new Error('Не удалось определить ID закладки.');
        console.log(`[Save Bookmark v6 TX] ID закладки определен: ${finalId}`);

        const screenshotOpResults = [];
        const screenshotPromises = [];
        const newScreenshotIds = [];
        const tempKeyToId = new Map();

        if (screenshotOps.length > 0) {
            console.log(
                `[Save Bookmark v6 TX ${finalId}] Обработка ${screenshotOps.length} операций со скриншотами...`,
            );
            screenshotOps.forEach((op) => {
                const { action, blob, oldScreenshotId, tempKey } = op;
                screenshotPromises.push(
                    // eslint-disable-next-line no-async-promise-executor
                    new Promise(async (resolve) => {
                        try {
                            if (action === 'delete' && oldScreenshotId) {
                                const request = screenshotsStore.delete(oldScreenshotId);
                                request.onsuccess = () => {
                                    screenshotOpResults.push({
                                        success: true,
                                        action: 'delete',
                                        oldId: oldScreenshotId,
                                    });
                                    resolve();
                                };
                                request.onerror = (e) => {
                                    screenshotOpResults.push({
                                        success: false,
                                        action: 'delete',
                                        oldId: oldScreenshotId,
                                        error: e.target.error || new Error('Delete failed'),
                                    });
                                    resolve();
                                };
                            } else if (action === 'add' && blob instanceof Blob) {
                                const tempName = `${newDataBase.title || 'Закладка'}-${Date.now()}`;
                                const record = {
                                    blob,
                                    parentId: finalId,
                                    parentType: 'bookmark',
                                    name: tempName,
                                    uploadedAt: new Date().toISOString(),
                                };
                                const request = screenshotsStore.add(record);
                                request.onsuccess = (e_add) => {
                                    const newId = e_add.target.result;
                                    screenshotOpResults.push({
                                        success: true,
                                        action: 'add',
                                        newId,
                                    });
                                    newScreenshotIds.push(newId);
                                    if (tempKey) tempKeyToId.set(tempKey, newId);
                                    resolve();
                                };
                                request.onerror = (e_add_err) => {
                                    screenshotOpResults.push({
                                        success: false,
                                        action: 'add',
                                        error: e_add_err.target.error || new Error('Add failed'),
                                    });
                                    resolve();
                                };
                            } else {
                                screenshotOpResults.push({
                                    success: false,
                                    action: op.action || 'unknown',
                                    error: new Error('Invalid op'),
                                });
                                resolve();
                            }
                        } catch (opError) {
                            screenshotOpResults.push({
                                success: false,
                                action: action,
                                error: opError,
                            });
                            resolve();
                        }
                    }),
                );
            });
            await Promise.all(screenshotPromises);
            console.log(`[Save Bookmark v6 TX ${finalId}] Операции со скриншотами завершены.`);

            const failedOps = screenshotOpResults.filter((r) => !r.success);
            if (failedOps.length > 0)
                throw new Error(
                    `Ошибка операции со скриншотом: ${
                        failedOps[0].error?.message || 'Unknown error'
                    }`,
                );
        }

        if (descriptionHtml && /data-shot-temp=/.test(descriptionHtml)) {
            descriptionHtml = resolveBookmarkInlineTempShots(descriptionHtml, tempKeyToId) || null;
            newDataBase.descriptionHtml = descriptionHtml;
        }

        newDataBase.screenshotIds = [...new Set([...existingIdsToKeep, ...newScreenshotIds])];
        if (newDataBase.screenshotIds.length === 0) delete newDataBase.screenshotIds;

        console.log(
            `[Save Bookmark v6 TX ${finalId}] Запись подготовлена для сохранения.`,
        );

        const putBookmarkReq = bookmarksStore.put(newDataBase);

        await new Promise((resolve, reject) => {
            putBookmarkReq.onerror = (e) =>
                reject(e.target.error || new Error(`Ошибка сохранения закладки ${finalId}`));
            transaction.oncomplete = () => {
                saveSuccessful = true;
                resolve();
            };
            transaction.onerror = (e) => reject(e.target.error || new Error('Ошибка транзакции'));
            transaction.onabort = (e) => reject(e.target.error || new Error('Транзакция прервана'));
        });

        // Черновые PDF (_tempPdfFiles) сохраняются один раз в блоке if (saveSuccessful) ниже.
        // Дублирующий вызов addPdfRecords здесь давал по 2 одинаковых записи в IndexedDB на каждый файл.
    } catch (saveError) {
        console.error(
            `[Save Bookmark v6 (Robust TX)] КРИТИЧЕСКАЯ ОШИБКА при сохранении закладки ${
                finalId || '(новый)'
            }:`,
            saveError,
        );
        if (transaction && transaction.abort && transaction.readyState !== 'done') {
            try {
                transaction.abort();
                console.log('[Save Bookmark v6] Транзакция отменена в catch.');
            } catch (e) {
                console.error('[Save Bookmark v6] Ошибка отмены транзакции:', e);
            }
        }
        saveSuccessful = false;
        if (typeof showNotification === 'function')
            showNotification(
                'Ошибка при сохранении закладки: ' + (saveError.message || saveError),
                'error',
            );
    } finally {
        if (saveButton) {
            saveButton.disabled = false;
            saveButton.innerHTML = id
                ? '<i class="fas fa-save mr-1"></i> Сохранить изменения'
                : '<i class="fas fa-plus mr-1"></i> Добавить';
        }
    }

    if (saveSuccessful) {
        console.log(`[Save Bookmark v6 (Robust TX)] Успешно завершено для ID: ${finalId}`);
        const finalDataForIndex = { ...newDataBase };

        if (isEditing && oldData) {
            try {
                const newFromDb = await getFromIndexedDB('bookmarks', finalId);
                await recordStoreEntityHistoryAfterSave({
                    storeName: 'bookmarks',
                    recordId: finalId,
                    oldRecord: oldData,
                    newRecord: newFromDb,
                });
            } catch (histErr) {
                console.warn('[bookmarks-form] entity history:', histErr);
            }
        }

        if (typeof updateSearchIndex === 'function') {
            updateSearchIndex(
                'bookmarks',
                finalId,
                finalDataForIndex,
                isEditing ? 'update' : 'add',
                oldData,
            )
                .then(() => console.log(`Индекс обновлен для закладки ${finalId}.`))
                .catch((indexError) =>
                    console.error(`Ошибка обновления индекса для закладки ${finalId}:`, indexError),
                );
        } else {
            console.warn('updateSearchIndex не найдена.');
        }

        try {
            const newPdfFiles = Array.from(form._tempPdfFiles || []);
            if (newPdfFiles.length > 0) {
                await addPdfRecords(newPdfFiles, 'bookmark', finalId);
                console.log(
                    `[Save Bookmark] Добавлено PDF файлов: ${newPdfFiles.length} для bookmark:${finalId}`,
                );
            }
        } catch (pdfErr) {
            console.error('Ошибка сохранения PDF-файлов для закладки:', pdfErr);
            if (typeof showNotification === 'function')
                showNotification('PDF не удалось сохранить для закладки.', 'warning');
        } finally {
            delete form._tempPdfFiles;
        }

        if (typeof showNotification === 'function')
            showNotification(isEditing ? 'Закладка обновлена' : 'Закладка добавлена');
        modal.classList.add('hidden');
        form.reset();
        const bookmarkIdInput = form.querySelector('#bookmarkId');
        if (bookmarkIdInput) bookmarkIdInput.value = '';
        const modalTitleEl = modal.querySelector('#bookmarkModalTitle');
        if (modalTitleEl) modalTitleEl.textContent = 'Добавить закладку';
        delete form._tempScreenshotBlobs;
        delete form.dataset.screenshotsToDelete;
        form.dataset.pdfDraftWired = '0';
        const draftPdfList = form.querySelector('.pdf-draft-list');
        if (draftPdfList) draftPdfList.innerHTML = '';
        const thumbsContainer = form.querySelector('#bookmarkScreenshotThumbnailsContainer');
        if (thumbsContainer) {
            thumbsContainer.querySelectorAll('img[data-object-url]').forEach((im) => {
                try {
                    URL.revokeObjectURL(im.dataset.objectUrl);
                } catch (_) {
                    /* ignore */
                }
            });
            thumbsContainer.innerHTML = '';
        }
        delete form._tempPdfFiles;
        const pdfListEl = form.querySelector('#bookmarkPdfList');
        if (pdfListEl) pdfListEl.innerHTML = EmptyState.html({ title: 'Нет файлов', place: 'inline', tag: 'li' });
        State.initialBookmarkFormState = null;

        if (typeof loadBookmarks === 'function') await loadBookmarks();
        // loadBookmarks рендерит только по папке; активный поиск/теги в строке — через filterBookmarks
        if (typeof filterBookmarks === 'function') await filterBookmarks();

        if (typeof getVisibleModals === 'function') {
            const visibleModals = getVisibleModals().filter(
                (m) => m.id !== modal.id && !m.classList.contains('hidden'),
            );
            if (visibleModals.length === 0) {
                document.body.classList.remove('overflow-hidden');
                document.body.classList.remove('modal-open');
            }
        } else {
            document.body.classList.remove('overflow-hidden');
            document.body.classList.remove('modal-open');
        }
    } else {
        console.error(
            `[Save Bookmark v6 (Robust TX)] Сохранение закладки ${
                finalId || '(новый)'
            } НЕ удалось.`,
        );
    }
}
