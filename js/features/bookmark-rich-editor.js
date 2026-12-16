'use strict';

/**
 * Редактор текста закладки — единый движок форматирования (rich-text-engine.js)
 * с изображениями между строк. Скрытые поля сохраняют прежние контракты формы
 * (bookmarkDescription — обычный текст, bookmarkDescriptionHtml — разметка).
 */

import { mountRichTextEditor } from './rich-text-engine.js';

export { trimEmptyEdges } from './rich-text-engine.js';

export function mountBookmarkRichEditor(form) {
    if (form._bookmarkEditor) return form._bookmarkEditor;
    const plain = form.elements.bookmarkDescription;
    if (!plain) return null;
    return mountRichTextEditor(plain, {
        htmlName: 'bookmarkDescriptionHtml',
        editorId: 'bookmarkDescriptionEditor',
        ariaLabel: 'Текст закладки',
        toolbarLabel: 'Форматирование текста закладки',
        placeholder: 'Описание закладки или текст заметки',
        images: true,
        storeKey: '_bookmarkEditor',
    });
}
