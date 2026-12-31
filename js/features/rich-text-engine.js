'use strict';

/**
 * Единый движок форматирования текста (rich text) приложения.
 *
 * Одна реализация панели и редактора для всех окон, где пишут инструкции: закладки,
 * регламенты и любые будущие поля. Поле подключается одним вызовом
 * `mountRichTextEditor(textarea, options)`:
 *  - исходный <textarea> остаётся в форме (скрыт) и всегда содержит ОБЫЧНЫЙ ТЕКСТ — поиск,
 *    экспорт, проверка обязательных полей и «несохранённые изменения» работают как раньше;
 *  - рядом создаётся скрытое поле с очищенной HTML-разметкой (options.htmlName);
 *  - панель: история, стиль абзаца, размер, шрифт, B/I/U, цвета, списки, выравнивание,
 *    ссылки (внешние и на объекты приложения), код, разделитель, таблицы, очистка;
 *    на узком окне наименее важные группы уходят в поповер «Ещё», как в Pages/Notes;
 *  - быстрые маркеры при наборе («- », «1. », «# », «> »), «[[» — ссылка на объект;
 *  - изображения между строк — только если поле их поддерживает (options.images).
 *
 * Разметка проходит один санитайзер (sanitizeBookmarkHtml), отображение — один вид
 * (renderRichTextInto), поэтому оформление выглядит одинаково везде.
 */

import {
    bookmarkDescriptionHtml,
    bookmarkHtmlToText,
    bookmarkLink,
    sanitizeBookmarkHtml,
} from './bookmark-rich-text.js';
import { attachBookmarkInlineImages } from './bookmark-image-editor.js';
import {
    applyCase,
    blocksIn,
    CASES,
    dropCaretMark,
    FONT_SIZES_PT,
    fontItems,
    fontStyle,
    formatPt,
    nextCase,
    nextListSize,
    painterStyles,
    parsePt,
    readFormat,
    sizeStyle,
    stepSize,
    styleCaret,
    styleRuns,
    tidyRuns,
    wordAt,
} from './rich-text-format.js';
import {
    insertHtmlAt,
    normalizePastedHtml,
    PASTE_MODES,
    selectionHtml,
} from './rich-text-paste.js';
import { readSetting, writeSetting } from '../services/settings-store.js';

const make = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
};
const STATUS_TEXT =
    'Ctrl+B — жирный · Ctrl+I — курсив · Ctrl+K — ссылка · [[ — ссылка на объект приложения';
const STATUS_WITH_IMAGES =
    'Ctrl+B — жирный · Ctrl+I — курсив · Ctrl+K — ссылка · Изображение: кнопка, Ctrl+V или перетаскивание';

/** Поле без изображений: тот же интерфейс, что у attachBookmarkInlineImages, но пустой. */
function noImages() {
    const noop = () => {};
    const no = () => false;
    return {
        decorateAll: noop,
        refreshGallery: noop,
        deselect: noop,
        pickAndInsert: noop,
        handlePaste: (event) => {
            // Файлы-картинки из буфера в таком поле не вставляются — текст из буфера вставится.
            return false;
        },
        filterPastedHtml(html) {
            if (!/<figure|<img/i.test(html)) return html;
            const t = document.createElement('template');
            t.innerHTML = html;
            t.content.querySelectorAll('figure,img').forEach((n) => n.remove());
            return t.innerHTML;
        },
        onDrop: no,
        handleKeydown: no,
        onSelectionChange: noop,
        reset: noop,
        destroy: noop,
    };
}

export { renderRichTextInto } from './bookmark-rich-text.js';

/**
 * Вставка из мессенджеров и редакторов кода: переводы строк держатся на white-space: pre-wrap,
 * а стиль при очистке пропадает — и строки сливались в один абзац. Заменяем их на <br>.
 */
export function keepLineBreaks(html) {
    if (!/white-space\s*:\s*(pre|break-spaces)/i.test(html)) return html;
    const box = document.createElement('template');
    box.innerHTML = html;
    const walk = (node, keep) => {
        for (const child of [...node.childNodes]) {
            if (child.nodeType === Node.TEXT_NODE) {
                if (!keep || !child.data.includes('\n')) continue;
                const parts = child.data.replace(/\r\n?/g, '\n').split('\n');
                child.replaceWith(
                    ...parts.flatMap((t, i) => (i ? [document.createElement('br'), t] : [t])),
                );
            } else if (child.nodeType === Node.ELEMENT_NODE && child.tagName !== 'PRE') {
                const own = child.style?.whiteSpace;
                walk(child, own ? /^(pre|break-spaces)/.test(own) : keep);
            }
        }
    };
    walk(box.content, false);
    return box.innerHTML;
}

/** Пустые строки по краям документа (служебные строки возле изображений) не сохраняются. */
export function trimEmptyEdges(html) {
    if (!html) return '';
    const t = document.createElement('template');
    t.innerHTML = html;
    const blank = (n) =>
        n &&
        ((n.nodeType === Node.TEXT_NODE && !n.textContent.trim()) ||
            (n.nodeType === Node.ELEMENT_NODE &&
                /^(P|DIV)$/.test(n.tagName) &&
                !n.textContent.replace(/[​ ]/g, '').trim() &&
                !n.querySelector('figure,img,table,hr,ul,ol')));
    while (blank(t.content.firstChild)) t.content.firstChild.remove();
    while (blank(t.content.lastChild)) t.content.lastChild.remove();
    return t.innerHTML.trim();
}

/**
 * История правок редактора (текст и изображения в одном потоке).
 * Нативная отмена браузера не видит изменений DOM, сделанных не через execCommand
 * (перемещение, размер, кадр изображения), поэтому история ведётся явно: снимок
 * очищенной разметки + позиция курсора; подряд идущий набор текста объединяется.
 */
function createHistory(editable, { serialize, restore, limit = 200 }) {
    let stack = [];
    let index = -1;
    let lastAt = 0;
    let lastKind = '';
    const caretOffset = () => {
        const sel = document.getSelection();
        if (!sel?.rangeCount || !editable.contains(sel.getRangeAt(0).startContainer)) return null;
        const r = document.createRange();
        r.selectNodeContents(editable);
        const range = sel.getRangeAt(0);
        r.setEnd(range.startContainer, range.startOffset);
        return r.toString().length;
    };
    const snapshot = () => ({ html: serialize(), caret: caretOffset() });
    return {
        reset() {
            stack = [snapshot()];
            index = 0;
            lastAt = 0;
            lastKind = '';
        },
        record(kind = 'op') {
            const snap = snapshot();
            const top = stack[index];
            if (top && top.html === snap.html) {
                top.caret = snap.caret;
                return;
            }
            const now = Date.now();
            const coalesce =
                kind === 'typing' && lastKind === 'typing' && now - lastAt < 1200 && index > 0;
            stack = stack.slice(0, index + 1);
            if (coalesce) stack[index] = snap;
            else {
                stack.push(snap);
                if (stack.length > limit) stack.shift();
                index = stack.length - 1;
            }
            lastAt = now;
            lastKind = kind;
        },
        undo() {
            if (index <= 0) return false;
            index--;
            lastKind = '';
            restore(stack[index]);
            return true;
        },
        redo() {
            if (index >= stack.length - 1) return false;
            index++;
            lastKind = '';
            restore(stack[index]);
            return true;
        },
        canUndo: () => index > 0,
        canRedo: () => index < stack.length - 1,
        placeCaret(offset) {
            if (offset == null) return;
            const walker = document.createTreeWalker(editable, NodeFilter.SHOW_TEXT);
            let left = offset;
            let node = null;
            while ((node = walker.nextNode())) {
                if (left <= node.length) {
                    const r = document.createRange();
                    r.setStart(node, left);
                    r.collapse(true);
                    const sel = document.getSelection();
                    sel?.removeAllRanges();
                    sel?.addRange(r);
                    return;
                }
                left -= node.length;
            }
        },
    };
}

let moreRowSeq = 0;
const PASTE_KEY = 'copilot1co:richTextPasteMode_v1';

/** Место выделения числом знаков от начала: переживает замену разметки. */
function offsetsOf(root, range) {
    const r = document.createRange();
    r.selectNodeContents(root);
    r.setEnd(range.startContainer, range.startOffset);
    const from = r.toString().length;
    return { from, to: from + range.toString().length };
}
function rangeAt(root, from, to) {
    const out = document.createRange();
    out.selectNodeContents(root);
    out.collapse(false);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let seen = 0;
    let started = false;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!started && from <= seen + node.length) {
            out.setStart(node, from - seen);
            started = true;
        }
        if (started && to <= seen + node.length) {
            out.setEnd(node, to - seen);
            return out;
        }
        seen += node.length;
    }
    return out;
}

/** Группы инструментов панели (ключи для options.tools), слева направо. */
export const TOOL_GROUPS = Object.freeze([
    'history',
    'painter',
    'block',
    'font',
    'size',
    'inline',
    'inlineExtra',
    'colors',
    'lists',
    'align',
    'spacing',
    'insert',
    'insertExtra',
    'tables',
    'clean',
]);

/** Набор для полей, где оформление хранится без стилей (обучение): структура и акценты. */
export const STRUCTURE_TOOLS = Object.freeze([
    'history',
    'block',
    'inline',
    'inlineExtra',
    'lists',
    'insert',
    'insertExtra',
    'tables',
    'clean',
]);

/** Запись → { text, html }: принимает и общие имена, и поля закладки (description*). */
function contentOf(record = {}) {
    return {
        description: record.text ?? record.description ?? '',
        descriptionHtml: record.html ?? record.descriptionHtml ?? '',
    };
}

/**
 * Подключает редактор к текстовому полю формы.
 * @param {HTMLTextAreaElement} plain поле с обычным текстом (остаётся в форме, скрыто)
 * @param {object} options
 * @param {string} options.htmlName имя/id скрытого поля с HTML
 * @param {string} options.editorId id редактируемой области
 * @param {string} [options.ariaLabel] подпись области для экранного диктора
 * @param {string} [options.toolbarLabel] подпись панели
 * @param {string} [options.placeholder]
 * @param {boolean} [options.images] изображения между строк (нужна форма закладки)
 * @param {string} [options.storeKey] свойство формы, где хранится API (один редактор на форму)
 * @param {string} [options.className] дополнительный класс корня редактора
 * @param {ReadonlyArray<string>} [options.tools] группы панели (TOOL_GROUPS), по умолчанию все
 * @param {boolean} [options.styleWithCSS] оформление стилями (по умолчанию) или тегами <b>/<i>
 * @param {(html: string) => string} [options.sanitize] санитайзер хранимой разметки
 * @param {(c: {text: string, html: string}) => string} [options.render] запись → HTML редактора
 */
export function mountRichTextEditor(plain, options = {}) {
    if (!plain) return null;
    // Корень редактора — форма поля; поле вне формы (окна обучения) — его родитель.
    const form = plain.form || plain.closest?.('form') || null;
    const root = form || plain.parentElement;
    if (!root) return null;
    const storeKey = options.storeKey || '_richTextEditor';
    if (root[storeKey]) return root[storeKey];
    /** Набор групп панели (TOOL_GROUPS); по умолчанию — все. */
    const allowed = new Set(options.tools || TOOL_GROUPS);
    const styleWithCSS = options.styleWithCSS !== false;
    /** Санитайзер поля (разметка, которую поле хранит) и отрисовка записи в редакторе. */
    const clean = typeof options.sanitize === 'function' ? options.sanitize : sanitizeBookmarkHtml;
    const render =
        typeof options.render === 'function'
            ? (record) => options.render({ text: record.description, html: record.descriptionHtml })
            : bookmarkDescriptionHtml;
    const withImages = !!options.images && !!form;
    const DEFAULT_STATUS = withImages ? STATUS_WITH_IMAGES : STATUS_TEXT;
    const host = make('div', 'bookmark-rich-editor rich-text-editor');
    if (options.className) host.classList.add(options.className);
    const rich = document.createElement('input');
    rich.type = 'hidden';
    rich.name = options.htmlName;
    rich.id = options.htmlName;
    rich.dataset.formSnapshot = 'true';
    const toolbar = make('div', 'bookmark-format-toolbar');
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', options.toolbarLabel || 'Форматирование текста');
    const editable = make('div', 'bookmark-rich-content bookmark-rich-editable');
    editable.id = options.editorId;
    editable.contentEditable = 'true';
    editable.setAttribute('role', 'textbox');
    editable.setAttribute('aria-label', options.ariaLabel || 'Текст');
    editable.setAttribute('aria-multiline', 'true');
    if (plain.required) {
        // Скрытое обязательное поле браузер не может подсветить и молча блокирует отправку
        // формы — обязательность проверяет форма, а у редактора остаётся aria-required.
        plain.required = false;
        plain.dataset.richRequired = 'true';
        editable.setAttribute('aria-required', 'true');
    }
    editable.dataset.placeholder = options.placeholder || '';
    const panel = make('div', 'bookmark-format-panel');
    panel.hidden = true;
    // Как меню переполнения панели в macOS/iPadOS: то, что не поместилось в строку,
    // открывается всплывающей панелью «»» у правого края, сгруппированное по смыслу.
    const moreRow = make('div', 'bookmark-format-popover');
    moreRow.id = `bookmarkFormatMore${++moreRowSeq}`;
    moreRow.hidden = true;
    moreRow.setAttribute('role', 'group');
    moreRow.setAttribute('aria-label', 'Остальные инструменты форматирования');
    const status = make('div', 'bookmark-editor-status__text', DEFAULT_STATUS);
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const counter = make('div', 'bookmark-editor-status__count');
    const statusBar = make('div', 'bookmark-editor-status');
    statusBar.append(status, counter);
    // Инструменты с их панелями закреплены: при прокрутке длинного текста остаются на виду.
    const dock = make('div', 'bookmark-format-dock');
    dock.append(toolbar, moreRow, panel);
    host.append(dock, editable, statusBar);
    plain.after(rich, host);
    plain.hidden = true;
    if (plain.id) root.querySelector(`label[for="${plain.id}"]`)?.setAttribute('for', editable.id);
    let range = null,
        syncing = false,
        activePanelButton = null,
        refreshingControls = false;
    let paragraphControl, fontControl, sizeControl;
    let currentFormat = null;
    const colorBars = new Map();
    const toggles = new Map(),
        tableButtons = [];
    const remember = () => {
        const selection = document.getSelection();
        if (
            selection?.rangeCount &&
            editable.contains(selection.getRangeAt(0).commonAncestorContainer)
        )
            range = selection.getRangeAt(0).cloneRange();
    };
    const restore = () => {
        editable.focus();
        const selection = document.getSelection();
        if (!selection) return;
        if (!range || !editable.contains(range.commonAncestorContainer)) {
            range = document.createRange();
            range.selectNodeContents(editable);
            range.collapse(false);
        }
        selection.removeAllRanges();
        selection.addRange(range);
    };
    let restoring = false;
    let images = null;
    const serialize = () => tidyRuns(clean(editable.innerHTML));
    const history = createHistory(editable, {
        serialize,
        restore: (snap) => {
            restoring = true;
            try {
                editable.innerHTML = snap.html || '<p><br></p>';
                images?.decorateAll();
                editable.focus({ preventScroll: true });
                history.placeCaret(snap.caret);
                remember();
                sync(true, null);
                images?.refreshGallery();
                refresh();
            } finally {
                restoring = false;
            }
        },
    });
    /** kind: 'typing' | 'op' — шаг истории; null — без записи (восстановление, загрузка). */
    const sync = (emit = true, kind = 'op') => {
        rich.value = trimEmptyEdges(serialize());
        plain.value = bookmarkHtmlToText(rich.value);
        editable.removeAttribute('aria-invalid');
        // Пустое поле — это «<p><br></p>», а не :empty: подсказку показывает класс.
        editable.classList.toggle(
            'is-blank',
            !plain.value && !/<(?:img|figure|table|hr|li)\b/i.test(rich.value),
        );
        if (kind && !restoring) history.record(kind);
        if (emit) {
            syncing = true;
            plain.dispatchEvent(new Event('input', { bubbles: true }));
            syncing = false;
        }
    };
    const undo = () => {
        images?.deselect();
        if (!history.undo()) status.textContent = 'Отменять больше нечего.';
    };
    const redo = () => {
        images?.deselect();
        if (!history.redo()) status.textContent = 'Повторять больше нечего.';
    };
    const selectedElement = () => {
        const anchor = range?.startContainer;
        return anchor?.nodeType === Node.ELEMENT_NODE ? anchor : anchor?.parentElement;
    };
    const selectedCell = () => {
        const cell = selectedElement()?.closest('td,th');
        return cell && editable.contains(cell) ? cell : null;
    };
    /** Панель показывает то, что под курсором: настоящий шрифт, кегль, цвет и выравнивание. */
    const refresh = () => {
        remember();
        const inside = range && editable.contains(range.commonAncestorContainer);
        const at = inside ? range : document.createRange();
        if (!inside) at.setStart(editable, 0);
        const format = editable.isConnected ? readFormat(at, editable) : null;
        for (const [command, button] of toggles) {
            let pressed = false;
            if (/^justify/.test(command)) {
                const side = command.slice(7).toLowerCase().replace('full', 'justify');
                pressed = format?.align === side;
            } else if (format && format[command] === null) pressed = 'mixed';
            else
                try {
                    pressed = !!document.queryCommandState?.(command);
                } catch {}
            button.setAttribute('aria-pressed', String(pressed));
        }
        const inTable = !!selectedCell();
        for (const button of tableButtons) button.disabled = !inTable;
        if (tables && allowed.has('tables') && tables.hidden === inTable) {
            tables.hidden = !inTable;
            layoutToolbar?.(true);
        }
        countText();
        const current = (inside && selectedElement()) || editable;
        if (!format) return;
        const update = (control, value) => {
            if (!control || control.value === value) return;
            control.value = value;
            refreshingControls = true;
            control.dispatchEvent(new Event('change'));
            refreshingControls = false;
        };
        const block = current.closest('h2,h3,h4,pre,blockquote,p');
        update(
            paragraphControl,
            block && editable.contains(block) ? block.tagName.toLowerCase() : 'p',
        );
        showFont(format.font);
        if (document.activeElement !== sizeControl) {
            sizeControl.value = formatPt(format.size);
            sizeControl.placeholder = format.size === null ? 'разный' : '';
        }
        for (const [property, bar] of colorBars) {
            const value = property === 'foreColor' ? format.color : format.highlight;
            bar.style.backgroundColor = value || '';
            bar.classList.toggle('is-set', !!value);
        }
        currentFormat = format;
    };
    /** Шрифт вставленного текста может не входить в список — он добавляется в него. */
    const showFont = (font) => {
        const value = font || '';
        if (value && ![...fontControl.options].some((o) => o.value === value)) {
            const option = make('option', '', value);
            option.value = value;
            fontControl.append(option);
        }
        if (fontControl.value === value) return;
        fontControl.value = value;
        refreshingControls = true;
        fontControl.dispatchEvent(new Event('change'));
        refreshingControls = false;
    };
    const countText = () => {
        const selected = range && !range.collapsed && range.toString();
        const text = selected || plain.value;
        const words = text.match(/[\p{L}\p{N}]+(?:[-’'.][\p{L}\p{N}]+)*/gu)?.length || 0;
        const label = `${selected ? 'Выделено слов' : 'Слов'}: ${words} · знаков: ${text.replace(/\n/g, '').length}`;
        if (counter.textContent !== label) counter.textContent = label;
    };
    /** Правка разметки напрямую: выделение остаётся на том же тексте, шаг попадает в историю. */
    const applyRange = (next) => {
        if (next) {
            range = next;
            const selection = document.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(next);
        }
        remember();
        sync();
        refresh();
    };
    /** Стили на выделенный текст, а без выделения — на то, что будет набрано дальше. */
    const applyStyles = (stylesFor) => {
        restore();
        remember();
        if (range.collapsed) {
            const at = selectedElement() || editable;
            applyRange(styleCaret(range, editable, stylesFor(at)));
        } else applyRange(styleRuns(range, editable, stylesFor));
    };
    const setSize = (pt) => pt && applyStyles(() => sizeStyle(pt));
    const growSize = (by) => applyStyles(stepSize(editable, by));
    const listSize = (dir) =>
        setSize(nextListSize(currentFormat?.size ?? parsePt(sizeControl.value) ?? 12, dir));
    const setLineHeight = (value) => {
        restore();
        remember();
        let blocks = blocksIn(range, editable);
        if (!blocks.length) {
            document.execCommand?.('formatBlock', false, 'p');
            remember();
            blocks = blocksIn(range, editable);
        }
        for (const b of blocks) b.style.lineHeight = value;
        applyRange(null);
    };
    const setCase = (mode) => {
        restore();
        remember();
        const target = range.collapsed ? wordAt(range) : range;
        if (!target) {
            status.textContent = 'Поставьте курсор на слово или выделите текст.';
            return;
        }
        applyRange(applyCase(target, editable, mode || nextCase(target.toString())));
    };
    const command = (name, value = null) => {
        restore();
        try {
            if (typeof document.execCommand !== 'function')
                throw new Error('В этом браузере визуальное форматирование недоступно.');
            document.execCommand('styleWithCSS', false, styleWithCSS);
            document.execCommand(name, false, value);
            remember();
            sync();
            refresh();
        } catch (error) {
            status.textContent = error.message || 'Не удалось применить форматирование.';
        }
    };
    const closePanel = () => {
        panel.hidden = true;
        panel.replaceChildren();
        activePanelButton?.setAttribute('aria-expanded', 'false');
        activePanelButton = null;
    };
    const button = (label, icon, fn, group = toolbar, toggle = null) => {
        const el = make('button', 'bookmark-format-button');
        el.type = 'button';
        el.title = label;
        el.setAttribute('aria-label', label);
        const glyph = make('i', `fas ${icon}`);
        glyph.setAttribute('aria-hidden', 'true');
        el.append(glyph);
        el.addEventListener('mousedown', (event) => {
            remember();
            event.preventDefault();
        });
        el.addEventListener('click', fn);
        group.append(el);
        if (toggle) {
            toggles.set(toggle, el);
            el.setAttribute('aria-pressed', 'false');
        }
        return el;
    };
    /** Группы панели в каноническом порядке; priority — чем меньше, тем раньше уходит в «Ещё». */
    const groups = [];
    const group = (key, label, priority = 5) => {
        const g = make('div', 'bookmark-format-group');
        g.setAttribute('role', 'group');
        g.setAttribute('aria-label', label);
        g.dataset.tools = key;
        // Группа вне набора поля строится (обработчики и горячие клавиши общие),
        // но в панель не попадает.
        if (allowed.has(key)) {
            toolbar.append(g);
            groups.push({ el: g, priority, order: groups.length });
        }
        return g;
    };
    const select = (label, items, fn, g) => {
        const control = make('select', 'bookmark-format-select');
        control.setAttribute('aria-label', label);
        control.title = label;
        items.forEach(([value, title]) => {
            const option = make('option', '', title);
            option.value = value;
            control.append(option);
        });
        control.addEventListener('mousedown', remember);
        control.addEventListener('change', () => {
            if (refreshingControls) return;
            closePanel();
            fn(control.value);
        });
        g.append(control);
        return control;
    };
    const showPanel = (owner, title, build) => {
        if (activePanelButton === owner) {
            closePanel();
            restore();
            return;
        }
        remember();
        closePanel();
        activePanelButton = owner;
        owner.setAttribute('aria-expanded', 'true');
        panel.hidden = false;
        panel.setAttribute('role', 'group');
        panel.setAttribute('aria-label', title);
        build();
    };
    const input = (label, type, value) => {
        const wrap = make('label', 'bookmark-format-field');
        wrap.append(make('span', '', label));
        const el = make('input');
        el.type = type;
        el.value = value;
        wrap.append(el);
        panel.append(wrap);
        return el;
    };
    const panelAction = (label, fn) => {
        const el = make('button', 'bookmark-format-apply', label);
        el.type = 'button';
        el.addEventListener('click', fn);
        panel.append(el);
        return el;
    };
    const colorPanel = (label, icon, property, g) => {
        let owner;
        owner = button(
            label,
            icon,
            () =>
                showPanel(owner, label, () => {
                    const palette = make('div', 'bookmark-format-palette');
                    palette.setAttribute('role', 'group');
                    palette.setAttribute('aria-label', label + ' — палитра');
                    panel.append(palette);
                    const colors = [
                        ['#c53030', 'Красный'],
                        ['#b45309', 'Оранжевый'],
                        ['#166534', 'Зелёный'],
                        ['#1d4ed8', 'Синий'],
                        ['#7e22ce', 'Фиолетовый'],
                        ['#111827', 'Тёмный'],
                        ['#ffffff', 'Белый'],
                        ['#fff59d', 'Жёлтый маркер'],
                    ];
                    const apply = (value) => {
                        closePanel();
                        command(property, value);
                    };
                    for (const [value, name] of colors) {
                        const swatch = make('button', 'bookmark-format-swatch');
                        swatch.type = 'button';
                        swatch.title = name;
                        swatch.setAttribute('aria-label', name);
                        swatch.style.backgroundColor = value;
                        swatch.addEventListener('click', () => apply(value));
                        palette.append(swatch);
                    }
                    const hex = input(
                        'Цвет HEX',
                        'text',
                        property === 'foreColor' ? '#1d4ed8' : '#fff59d',
                    );
                    hex.maxLength = 7;
                    hex.spellcheck = false;
                    const picker = input('Свой цвет', 'color', hex.value);
                    picker.addEventListener('input', () => {
                        hex.value = picker.value;
                    });
                    panelAction('Применить цвет', () => {
                        if (!/^#[\da-f]{6}$/i.test(hex.value)) {
                            status.textContent = 'Введите цвет в формате #RRGGBB.';
                            hex.focus();
                            return;
                        }
                        apply(hex.value);
                    });
                    panelAction('По умолчанию', () => {
                        restore();
                        command(property, property === 'foreColor' ? 'inherit' : 'transparent');
                        closePanel();
                    });
                }),
            g,
        );
        owner.setAttribute('aria-expanded', 'false');
        const bar = make('span', 'bookmark-format-colorbar');
        bar.setAttribute('aria-hidden', 'true');
        owner.append(bar);
        colorBars.set(property, bar);
    };
    /** Небольшое меню под кнопкой: кегли, регистр, интервалы. */
    let openMenu = null;
    const closeMenu = () => {
        openMenu?.menu.remove();
        openMenu?.owner.setAttribute('aria-expanded', 'false');
        openMenu = null;
    };
    const menu = (owner, label, items, onPick) => {
        const same = openMenu?.owner === owner;
        closeMenu();
        if (same) return;
        closePanel();
        const list = make('div', 'bookmark-format-menu');
        list.setAttribute('role', 'menu');
        list.setAttribute('aria-label', label);
        for (const [value, title, on] of items) {
            const item = make('button', 'bookmark-format-menu__item', title);
            item.type = 'button';
            item.setAttribute('role', 'menuitemradio');
            item.setAttribute('aria-checked', String(!!on));
            item.addEventListener('mousedown', (event) => event.preventDefault());
            item.addEventListener('click', () => {
                closeMenu();
                onPick(value);
            });
            list.append(item);
        }
        list.addEventListener('keydown', (event) => {
            const all = [...list.children];
            const at = all.indexOf(document.activeElement);
            const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[
                event.key
            ];
            if (to !== undefined) all.at(to % all.length)?.focus();
            else if (event.key === 'Escape' || event.key === 'Backspace') {
                closeMenu();
                restore();
            } else return;
            event.preventDefault();
            event.stopPropagation();
        });
        dock.append(list);
        const a = owner.getBoundingClientRect();
        const d = dock.getBoundingClientRect();
        const left = Math.min(a.left - d.left, d.width - list.offsetWidth - 4);
        list.style.left = `${Math.max(4, Math.round(left))}px`;
        list.style.top = `${Math.round(a.bottom - d.top + 4)}px`;
        owner.setAttribute('aria-expanded', 'true');
        openMenu = { owner, menu: list };
        list.querySelector('[aria-checked="true"]')?.scrollIntoView?.({ block: 'nearest' });
    };
    // Порядок групп на панели (слева направо) и их важность при нехватке места.
    const historyGroup = group('history', 'Отмена и повтор', 9);
    const painterGroup = group('painter', 'Формат по образцу', 4);
    const blockGroup = group('block', 'Стиль абзаца', 8);
    const fontGroup = group('font', 'Шрифт', 7);
    const sizeGroup = group('size', 'Размер текста, пт', 9);
    const inline = group('inline', 'Оформление символов', 10);
    const inlineExtra = group('inlineExtra', 'Дополнительное оформление символов', 4);
    const colors = group('colors', 'Цвета', 7);
    const listsGroup = group('lists', 'Списки и отступы', 6);
    const alignGroup = group('align', 'Выравнивание', 2);
    const spacingGroup = group('spacing', 'Интервал между строками', 1);
    const insert = group('insert', 'Вставка', 8);
    const insertExtra = group('insertExtra', 'Дополнительная вставка', 3);
    const tables = group('tables', 'Изменение таблицы', 8);
    tables.hidden = true; // видна только когда курсор в таблице
    // Тесно связанные переключатели — одной «капсулой», как B/I/U в Pages и Notes.
    for (const g of [inline, alignGroup]) g.classList.add('bookmark-format-group--capsule');
    const cleanGroup = group('clean', 'Очистка оформления', 6);
    paragraphControl = select(
        'Стиль абзаца',
        [
            ['p', 'Обычный текст'],
            ['h2', 'Заголовок 1'],
            ['h3', 'Заголовок 2'],
            ['h4', 'Заголовок 3'],
            ['blockquote', 'Цитата'],
            ['pre', 'Блок кода'],
        ],
        (v) => command('formatBlock', v),
        blockGroup,
    );
    fontControl = select(
        'Шрифт',
        fontItems(),
        (v) => v && applyStyles(() => fontStyle(v)),
        fontGroup,
    );
    // Кегль: поле с ручным вводом, список и шаг в 1 пт — как в Word.
    button('Уменьшить размер на 1 пт (Ctrl+[)', 'fa-minus', () => growSize(-1), sizeGroup);
    sizeControl = make('input', 'bookmark-size-input');
    Object.assign(sizeControl, { type: 'text', inputMode: 'decimal', autocomplete: 'off' });
    sizeControl.maxLength = 5;
    sizeControl.title = 'Размер текста в пунктах, можно с десятыми: 10,5';
    sizeControl.setAttribute('aria-label', 'Размер текста, пт');
    sizeControl.setAttribute('data-form-ignore', 'true');
    // Набор кегля — не правка текста: форма не должна считать его изменением.
    for (const type of ['input', 'change'])
        sizeControl.addEventListener(type, (event) => event.stopPropagation());
    const commitSize = () => {
        const pt = parsePt(sizeControl.value);
        const was = currentFormat?.size ?? null;
        if (pt === null || pt === was) {
            sizeControl.value = formatPt(was);
            return false;
        }
        sizeControl.blur();
        setSize(pt);
        return true;
    };
    sizeControl.addEventListener('focus', () => sizeControl.select());
    sizeControl.addEventListener('change', commitSize);
    sizeControl.addEventListener('keydown', (event) => {
        const step = { ArrowUp: 1, ArrowDown: -1 }[event.key];
        if (step) {
            const pt = parsePt(sizeControl.value);
            if (pt) sizeControl.value = formatPt(parsePt(pt + step));
        } else if (event.key === 'Enter') {
            if (!commitSize()) restore();
        } else if (event.key === 'Escape') {
            sizeControl.value = formatPt(currentFormat?.size ?? null);
            restore();
        } else {
            if (event.key === 'Backspace') event.stopPropagation();
            return;
        }
        event.preventDefault();
        event.stopPropagation();
    });
    sizeGroup.append(sizeControl);
    const sizeMenu = button(
        'Выбрать размер',
        'fa-chevron-down',
        () =>
            menu(
                sizeMenu,
                'Размер текста, пт',
                FONT_SIZES_PT.map((n) => [n, String(n), currentFormat?.size === n]),
                setSize,
            ),
        sizeGroup,
    );
    sizeMenu.setAttribute('aria-expanded', 'false');
    button('Увеличить размер на 1 пт (Ctrl+])', 'fa-plus', () => growSize(1), sizeGroup);
    sizeGroup.classList.add('bookmark-format-group--size');

    // «Формат по образцу»: щелчок — один раз, двойной щелчок — пока не нажать снова или Esc.
    let painter = null;
    const stopPainter = () => {
        painter = null;
        host.classList.remove('is-painting');
        painterButton.setAttribute('aria-pressed', 'false');
    };
    const painterButton = button(
        'Формат по образцу: щёлкните и проведите по тексту. Двойной щелчок — несколько раз подряд',
        'fa-paint-roller',
        (event) => {
            if (event.detail === 2 && painter) {
                painter.keep = true;
                status.textContent = 'Кисть включена: проводите по тексту. Выключить — Esc.';
                return;
            }
            if (painter) {
                stopPainter();
                return;
            }
            remember();
            refresh();
            if (!currentFormat) return;
            const sample = range.collapsed
                ? currentFormat
                : readFormat(
                      (() => {
                          const r = range.cloneRange();
                          r.collapse(true);
                          return r;
                      })(),
                      editable,
                  );
            painter = { styles: painterStyles(sample), keep: false };
            host.classList.add('is-painting');
            painterButton.setAttribute('aria-pressed', 'true');
            status.textContent = 'Проведите по тексту, который должен выглядеть так же.';
        },
        painterGroup,
    );
    painterButton.setAttribute('aria-pressed', 'false');
    editable.addEventListener('mouseup', () => {
        if (!painter) return;
        remember();
        const target = range?.collapsed ? wordAt(range) : range;
        if (!target) return;
        const { styles, keep } = painter;
        document.getSelection().removeAllRanges();
        document.getSelection().addRange(target);
        range = target.cloneRange();
        try {
            document.execCommand?.('removeFormat');
        } catch {}
        remember();
        applyRange(styleRuns(range, editable, () => styles));
        if (!keep) stopPainter();
    });
    const SPACING = [
        ['', 'По умолчанию'],
        ['1.2', '1,0'],
        ['1.4', '1,15'],
        ['1.8', '1,5'],
        ['2.4', '2,0'],
    ];
    const spacingButton = button(
        'Интервал между строками',
        'fa-arrows-up-down',
        () =>
            menu(
                spacingButton,
                'Интервал между строками',
                SPACING.map(([v, t]) => [v, t, (currentFormat?.lineHeight ?? null) === v]),
                setLineHeight,
            ),
        spacingGroup,
    );
    spacingButton.setAttribute('aria-expanded', 'false');
    for (const [label, icon, name] of [
        ['Жирный (Ctrl+B)', 'fa-bold', 'bold'],
        ['Курсив (Ctrl+I)', 'fa-italic', 'italic'],
        ['Подчёркнутый (Ctrl+U)', 'fa-underline', 'underline'],
        ['Зачёркнутый (Ctrl+Shift+X)', 'fa-strikethrough', 'strikeThrough'],
        ['Нижний индекс (Ctrl+,)', 'fa-subscript', 'subscript'],
        ['Верхний индекс (Ctrl+.)', 'fa-superscript', 'superscript'],
    ])
        button(
            label,
            icon,
            () => {
                closePanel();
                command(name);
            },
            name === 'bold' || name === 'italic' || name === 'underline' ? inline : inlineExtra,
            name,
        );
    const caseButton = button(
        'Регистр (Shift+F3)',
        'fa-text-height',
        () => menu(caseButton, 'Регистр', CASES, setCase),
        inlineExtra,
    );
    caseButton.replaceChildren(make('span', 'bookmark-format-case', 'Аа'));
    caseButton.setAttribute('aria-expanded', 'false');
    colorPanel('Цвет текста', 'fa-font', 'foreColor', colors);
    colorPanel('Цвет выделения', 'fa-highlighter', 'hiliteColor', colors);
    for (const [label, icon, name] of [
        ['По левому краю (Ctrl+Shift+L)', 'fa-align-left', 'justifyLeft'],
        ['По центру (Ctrl+Shift+E)', 'fa-align-center', 'justifyCenter'],
        ['По правому краю (Ctrl+Shift+R)', 'fa-align-right', 'justifyRight'],
        ['По ширине (Ctrl+Shift+J)', 'fa-align-justify', 'justifyFull'],
        [
            'Маркированный список (Ctrl+Shift+8 или «- » в начале строки)',
            'fa-list-ul',
            'insertUnorderedList',
        ],
        [
            'Нумерованный список (Ctrl+Shift+7 или «1. » в начале строки)',
            'fa-list-ol',
            'insertOrderedList',
        ],
        ['Уменьшить отступ', 'fa-outdent', 'outdent'],
        ['Увеличить отступ', 'fa-indent', 'indent'],
    ])
        button(
            label,
            icon,
            () => {
                closePanel();
                command(name);
            },
            name.startsWith('justify') ? alignGroup : listsGroup,
            /dent$/.test(name) ? null : name,
        );
    if (withImages)
        button(
            'Вставить изображение в позицию курсора (также Ctrl+V или перетаскивание)',
            'fa-image',
            () => {
                closePanel();
                remember();
                images.pickAndInsert();
            },
            insert,
        ).classList.add('bookmark-format-button--image');
    let linkButton;
    linkButton = button(
        'Вставить или изменить ссылку (Ctrl+K)',
        'fa-link',
        () =>
            showPanel(linkButton, 'Настройки ссылки', () => {
                const current = selectedElement()?.closest('a');
                const address = input(
                    'Адрес ссылки',
                    'url',
                    current?.getAttribute('href') || 'https://',
                );
                const text = input(
                    'Текст ссылки',
                    'text',
                    range?.toString() || current?.textContent || '',
                );
                panelAction('Применить ссылку', () => {
                    const href = bookmarkLink(address.value);
                    if (!href) {
                        status.textContent =
                            'Укажите безопасную ссылку https://, http://, mailto: или tel:.';
                        address.focus();
                        return;
                    }
                    const selectedText = range?.toString() || current?.textContent || '';
                    if (text.value === selectedText && selectedText) {
                        if (current && editable.contains(current)) {
                            range = document.createRange();
                            range.selectNodeContents(current);
                        }
                        closePanel();
                        command('createLink', href);
                        return;
                    }
                    if (current && editable.contains(current)) {
                        range = document.createRange();
                        range.selectNode(current);
                    }
                    const a = make('a', '', text.value || href);
                    a.href = href;
                    a.target = '_blank';
                    a.rel = 'noopener noreferrer';
                    closePanel();
                    insertPasted(sanitizeBookmarkHtml(a.outerHTML));
                });
                panelAction('Отмена', () => {
                    closePanel();
                    restore();
                });
                address.focus();
            }),
        insert,
    );
    linkButton.setAttribute('aria-expanded', 'false');
    // Внутренняя ссылка: на закладку, алгоритм, регламент — на всё, что находит поиск.
    let appLinkButton;
    appLinkButton = button(
        'Ссылка на объект приложения: закладку, алгоритм, регламент… (Ctrl+Shift+K)',
        'fa-diagram-project',
        () => {
            closePanel();
            remember();
            const selectedText = range?.toString().trim() || '';
            const anchorRect = appLinkButton.getBoundingClientRect();
            import('./app-link-picker.js')
                .then(({ openAppLinkPicker }) =>
                    openAppLinkPicker({
                        anchorRect,
                        query: selectedText.slice(0, 60),
                        onPick: ({ href, label }) => {
                            if (selectedText) {
                                command('createLink', href);
                                return;
                            }
                            const a = make('a', '', label);
                            a.setAttribute('href', href);
                            insertPasted(sanitizeBookmarkHtml(a.outerHTML) + '&nbsp;');
                        },
                        onClose: (reason) => {
                            if (reason !== 'picked') restore();
                        },
                    }),
                )
                .catch((error) => {
                    status.textContent = 'Не удалось открыть выбор объекта для ссылки.';
                    console.warn('[rich-text-engine] app-link picker', error);
                });
        },
        insert,
    );
    appLinkButton.classList.add('bookmark-format-button--app-link');
    button(
        'Убрать ссылку',
        'fa-unlink',
        () => {
            closePanel();
            command('unlink');
        },
        insertExtra,
    );
    button(
        'Код в строке',
        'fa-code',
        () => {
            closePanel();
            const code = make('code', '', range?.toString() || 'код');
            insertPasted(code.outerHTML);
        },
        insertExtra,
    );
    button(
        'Горизонтальный разделитель',
        'fa-minus',
        () => {
            closePanel();
            command('insertHorizontalRule');
        },
        insertExtra,
    );
    let tableButton;
    tableButton = button(
        'Вставить таблицу',
        'fa-table',
        () =>
            showPanel(tableButton, 'Размер таблицы', () => {
                const rows = input('Строки', 'number', '3');
                rows.min = '1';
                rows.max = '20';
                const cols = input('Столбцы', 'number', '3');
                cols.min = '1';
                cols.max = '10';
                panelAction('Вставить таблицу', () => {
                    const r = Number(rows.value),
                        c = Number(cols.value);
                    if (
                        !Number.isInteger(r) ||
                        !Number.isInteger(c) ||
                        r < 1 ||
                        r > 20 ||
                        c < 1 ||
                        c > 10
                    ) {
                        status.textContent = 'Выберите от 1 до 20 строк и от 1 до 10 столбцов.';
                        return;
                    }
                    const table = make('table');
                    const body = make('tbody');
                    table.append(body);
                    for (let i = 0; i < r; i++) {
                        const tr = make('tr');
                        for (let j = 0; j < c; j++) {
                            const td = make(i === 0 ? 'th' : 'td');
                            td.append(make('br'));
                            tr.append(td);
                        }
                        body.append(tr);
                    }
                    closePanel();
                    insertPasted(table.outerHTML + '<p><br></p>');
                });
                panelAction('Отмена', () => {
                    closePanel();
                    restore();
                });
                rows.focus();
            }),
        insertExtra,
    );
    tableButton.setAttribute('aria-expanded', 'false');
    const replaceTable = (original, next, caretIn) => {
        closePanel();
        original.replaceWith(next);
        const caret = document.createRange();
        caret.selectNodeContents(caretIn);
        caret.collapse(true);
        editable.focus({ preventScroll: true });
        applyRange(caret);
    };
    const tableAction = (action) => {
        const cell = selectedCell();
        if (!cell) return;
        const original = cell.closest('table'),
            table = original.cloneNode(true),
            row = cell.parentElement.rowIndex,
            column = cell.cellIndex;
        if (action === 'delete') {
            const empty = make('p');
            empty.append(make('br'));
            replaceTable(original, empty, empty);
            return;
        }
        if (
            Array.from(table.querySelectorAll('td,th')).some((c) => c.colSpan > 1 || c.rowSpan > 1)
        ) {
            status.textContent =
                'Для изменения структуры используйте таблицу без объединённых ячеек.';
            return;
        }
        const width = Math.max(...Array.from(table.rows, (tr) => tr.cells.length));
        if (
            (action === 'row' && table.rows.length >= 100) ||
            (action === 'column' && width >= 20)
        ) {
            status.textContent = 'Достигнут предел: 100 строк или 20 столбцов.';
            return;
        }
        for (const tr of table.rows)
            while (tr.cells.length < width) {
                const td = make('td');
                td.append(make('br'));
                tr.append(td);
            }
        if (action === 'row') {
            const tr = make('tr');
            for (let j = 0; j < table.rows[row].cells.length; j++) {
                const td = make('td');
                td.append(make('br'));
                tr.append(td);
            }
            table.rows[row].after(tr);
        }
        if (action === 'column')
            for (const tr of table.rows) {
                const td = make(tr.cells[column]?.tagName === 'TH' ? 'th' : 'td');
                td.append(make('br'));
                tr.cells[column].after(td);
            }
        // Курсор остаётся в той же ячейке: строки и столбцы можно добавлять подряд.
        replaceTable(original, table, table.rows[row].cells[column]);
    };
    for (const [label, icon, action] of [
        ['Добавить строку таблицы', 'fa-plus', 'row'],
        ['Добавить столбец таблицы', 'fa-columns', 'column'],
        ['Удалить таблицу', 'fa-table-cells', 'delete'],
    ])
        tableButtons.push(button(label, icon, () => tableAction(action), tables));
    button(
        'Отменить (Ctrl+Z)',
        'fa-undo',
        () => {
            closePanel();
            undo();
        },
        historyGroup,
    );
    button(
        'Повторить (Ctrl+Y)',
        'fa-redo',
        () => {
            closePanel();
            redo();
        },
        historyGroup,
    );
    /**
     * Весь текст — обычными абзацами: без шрифтов, размеров, цветов, заголовков, списков,
     * таблиц и ссылок. Изображения остаются на своих местах. Отменяется Ctrl+Z.
     */
    const resetAllToPlain = () => {
        closePanel();
        restore();
        const t = document.createElement('template');
        t.innerHTML = sanitizeBookmarkHtml(editable.innerHTML);
        const parts = [];
        let buffer = '';
        const flush = () => {
            const text = bookmarkHtmlToText(buffer);
            if (text) parts.push(bookmarkDescriptionHtml({ description: text }));
            buffer = '';
        };
        for (const node of Array.from(t.content.childNodes)) {
            if (node.nodeName === 'FIGURE') {
                flush();
                parts.push(node.outerHTML);
            } else
                buffer += node.nodeType === Node.ELEMENT_NODE ? node.outerHTML : node.textContent;
        }
        flush();
        images.deselect();
        editable.innerHTML = parts.join('') || '<p><br></p>';
        images.decorateAll();
        sync();
        images.refreshGallery();
        refresh();
        status.textContent = 'Всё форматирование сброшено — обычный текст. Ctrl+Z — вернуть.';
    };
    button(
        'Очистить оформление выделенного (без выделения — всего текста)',
        'fa-remove-format',
        () => {
            closePanel();
            restore();
            if (document.getSelection()?.isCollapsed) {
                resetAllToPlain();
            } else {
                command('removeFormat');
                command('unlink');
            }
        },
        cleanGroup,
    );
    const resetAllButton = button(
        'Сбросить всё форматирование до обычного текста (Ctrl+\\)',
        'fa-eraser',
        resetAllToPlain,
        cleanGroup,
    );
    resetAllButton.classList.add('bookmark-format-button--reset-all');
    const resetAllLabel = make('span', 'bookmark-format-button__text', 'Обычный текст');
    resetAllLabel.setAttribute('aria-hidden', 'true');
    resetAllButton.append(resetAllLabel);

    // «»»: всегда у правого края, открывает всплывающую панель со спрятанными группами.
    const moreGroup = make('div', 'bookmark-format-group bookmark-format-group--more');
    toolbar.append(moreGroup);
    const closeMore = () => {
        if (moreRow.hidden) return;
        moreRow.hidden = true;
        moreButton.setAttribute('aria-expanded', 'false');
    };
    const openMore = () => {
        closePanel();
        moreRow.hidden = false;
        moreButton.setAttribute('aria-expanded', 'true');
        // Стрелка панели — точно под кнопкой.
        const hostRect = dock.getBoundingClientRect();
        const btnRect = moreButton.getBoundingClientRect();
        moreRow.style.top = `${Math.round(btnRect.bottom - hostRect.top + 8)}px`;
        moreRow.style.setProperty(
            '--bf-arrow-right',
            `${Math.max(10, Math.round(hostRect.right - btnRect.right + btnRect.width / 2 - 7 - 8))}px`,
        );
    };
    const moreButton = button(
        'Ещё инструменты',
        'fa-angles-right',
        () => (moreRow.hidden ? openMore() : closeMore()),
        moreGroup,
    );
    // Закрытие как у системного поповера: щелчок вне панели, Esc,
    // а также кнопка, открывающая собственную панель настроек (цвет, ссылка, таблица).
    const onOutside = (event) => {
        if (
            openMenu &&
            !openMenu.menu.contains(event.target) &&
            !openMenu.owner.contains(event.target)
        )
            closeMenu();
        if (pasteBox && !pasteBox.contains(event.target)) closePasteOptions();
        if (moreRow.hidden || openMenu?.menu.contains(event.target)) return;
        if (moreRow.contains(event.target) || moreGroup.contains(event.target)) return;
        closeMore();
    };
    document.addEventListener('pointerdown', onOutside, true);
    moreRow.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' || event.key === 'Backspace') {
            event.preventDefault();
            event.stopPropagation();
            closeMore();
            moreButton.focus();
        }
    });
    moreRow.addEventListener('click', (event) => {
        const b = event.target.closest('button');
        if (b && b.hasAttribute('aria-expanded') && openMenu?.owner !== b) closeMore();
    });
    moreButton.setAttribute('aria-expanded', 'false');
    moreButton.setAttribute('aria-controls', moreRow.id);
    moreGroup.hidden = true;
    let lastLayoutWidth = -1;
    /**
     * Раскладка панели в одну строку: группы в исходном порядке, а если не помещаются —
     * наименее важные уходят в ряд «Ещё» целиком (кнопки не разрываются по строкам).
     */
    const layoutToolbar = (force = false) => {
        const width = toolbar.clientWidth;
        if (!width || (!force && width === lastLayoutWidth)) return;
        lastLayoutWidth = width;
        for (const g of groups) toolbar.insertBefore(g.el, moreGroup);
        moreGroup.hidden = true;
        const fits = () => toolbar.scrollWidth <= toolbar.clientWidth + 1;
        toolbar.classList.remove('is-collapsed');
        if (!fits()) {
            moreGroup.hidden = false;
            toolbar.classList.add('is-collapsed');
            const byPriority = groups
                .filter((g) => !g.el.hidden)
                .sort((a, b) => a.priority - b.priority || b.order - a.order);
            const moved = [];
            for (const g of byPriority) {
                if (fits()) break;
                moved.push(g);
                moreRow.append(g.el);
                g.el.style.setProperty(
                    '--bf-cols',
                    String(
                        Math.max(
                            1,
                            g.el.querySelectorAll(':scope > .bookmark-format-button').length,
                        ),
                    ),
                );
            }
            moved.sort((a, b) => a.order - b.order).forEach((g) => moreRow.append(g.el));
        }
        const hiddenCount = moreRow.querySelectorAll('.bookmark-format-group:not([hidden])').length;
        if (!hiddenCount) {
            moreGroup.hidden = true;
            closeMore();
        } else if (!moreRow.hidden) {
            openMore(); // пересчитать положение после изменения ширины
        }
    };
    const toolbarObserver =
        typeof ResizeObserver === 'function' ? new ResizeObserver(() => layoutToolbar()) : null;
    toolbarObserver?.observe(toolbar);
    images = !withImages
        ? noImages()
        : attachBookmarkInlineImages({
              form,
              host,
              editable,
              say: (message) => {
                  status.textContent = message;
              },
              getRange: () => range,
              setRange: (r) => {
                  range = r;
              },
              commit: (kind = 'op') => {
                  sync(true, kind);
                  refresh();
              },
          });
    // Быстрое форматирование при наборе, как в Notes/Notion: маркер в начале
    // абзаца и пробел превращают абзац в список, заголовок или цитату.
    const AUTOFORMAT = [
        [/^[-*•]$/, ['insertUnorderedList']],
        [/^1[.)]$/, ['insertOrderedList']],
        [/^#$/, ['formatBlock', 'h2']],
        [/^##$/, ['formatBlock', 'h3']],
        [/^###$/, ['formatBlock', 'h4']],
        [/^>$/, ['formatBlock', 'blockquote']],
    ];
    const BLOCK_TAGS = /^(P|DIV|H[1-6]|LI|BLOCKQUOTE|PRE|TD|TH|FIGCAPTION)$/;
    const tryAutoformat = () => {
        const selection = document.getSelection();
        if (!selection?.rangeCount || !selection.isCollapsed) return false;
        const node = selection.anchorNode;
        const offset = selection.anchorOffset;
        if (!node || node.nodeType !== 3 || !editable.contains(node)) return false;
        const block = node.parentElement?.closest(
            'p,div,h2,h3,h4,li,blockquote,pre,td,th,figcaption',
        );
        // Только обычный абзац: внутри списка, заголовка, таблицы и кода маркеры — это текст.
        if (block && block !== editable && !/^(P|DIV)$/.test(block.tagName)) return false;
        if (block && block !== editable && block.closest('li,td,th,pre,figure')) return false;
        const prev = node.previousSibling;
        if (prev && !(prev.nodeName === 'BR' || BLOCK_TAGS.test(prev.nodeName))) return false;
        const typed = node.data.slice(0, offset);
        if (!/[ \u00a0]$/.test(typed)) return false;
        const marker = typed.slice(0, -1);
        const rule = AUTOFORMAT.find(([re]) => re.test(marker));
        if (!rule) return false;
        const cut = document.createRange();
        cut.setStart(node, 0);
        cut.setEnd(node, offset);
        selection.removeAllRanges();
        selection.addRange(cut);
        document.execCommand('delete');
        remember();
        command(...rule[1]);
        status.textContent = 'Применено быстрое форматирование. Отменить — Ctrl+Z.';
        return true;
    };
    // Enter на пустой строке цитаты выводит из неё в обычный абзац (как в Notes),
    // а не плодит бесконечные пустые строки цитаты.
    const exitEmptyQuote = () => {
        const selection = document.getSelection();
        if (!selection?.rangeCount || !selection.isCollapsed) return false;
        const at = selection.anchorNode;
        const el = at?.nodeType === 1 ? at : at?.parentElement;
        const quote = el?.closest('blockquote');
        if (!quote || !editable.contains(quote) || quote.textContent.replace(/\u200b/g, '').trim())
            return false;
        if (quote.querySelector('img,figure,table')) return false;
        const paragraph = document.createElement('p');
        paragraph.append(document.createElement('br'));
        quote.replaceWith(paragraph);
        const caret = document.createRange();
        caret.setStart(paragraph, 0);
        caret.collapse(true);
        selection.removeAllRanges();
        selection.addRange(caret);
        remember();
        sync();
        refresh();
        return true;
    };
    const TYPING =
        /^(insertText|insertCompositionText|insertReplacementText|deleteContent|deleteWord|deleteSoftLine|deleteHardLine)/;
    // «[[» — ссылка на объект приложения, как в простых полях.
    const tryAppLinkTrigger = () => {
        const selection = document.getSelection();
        if (!selection?.rangeCount || !selection.isCollapsed) return false;
        const node = selection.anchorNode;
        const offset = selection.anchorOffset;
        if (!node || node.nodeType !== 3 || offset < 2 || !editable.contains(node)) return false;
        if (node.data.slice(offset - 2, offset) !== '[[') return false;
        const cut = document.createRange();
        cut.setStart(node, offset - 2);
        cut.setEnd(node, offset);
        selection.removeAllRanges();
        selection.addRange(cut);
        document.execCommand('delete');
        remember();
        sync();
        appLinkButton.click();
        return true;
    };
    editable.addEventListener('input', (event) => {
        closePasteOptions();
        dropCaretMark(document.getSelection());
        if (event.inputType === 'insertText' && event.data === ' ' && tryAutoformat()) return;
        if (event.inputType === 'insertText' && event.data === '[' && tryAppLinkTrigger()) return;
        sync(true, TYPING.test(event.inputType || '') ? 'typing' : 'op');
        refresh();
    });
    editable.addEventListener('beforeinput', (event) => {
        // Отмена из меню «Правка» или жестом — через общую историю, а не нативную.
        if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
            event.preventDefault();
            if (event.inputType === 'historyUndo') undo();
            else redo();
        }
    });
    const pasteMode = () =>
        PASTE_MODES.some(([id]) => id === readSetting(PASTE_KEY))
            ? readSetting(PASTE_KEY)
            : 'source';
    const pasteMarkup = ({ html, text }, mode) => {
        if (!html || mode === 'text')
            return bookmarkDescriptionHtml({ description: text || bookmarkHtmlToText(html) });
        const ready = normalizePastedHtml(keepLineBreaks(html), styleWithCSS ? mode : 'merge');
        return images.filterPastedHtml(ready);
    };
    const insertPasted = (markup) => {
        if (!markup) return;
        restore();
        if (!range.collapsed) {
            document.execCommand?.('delete');
            remember();
        }
        // Пустое поле: от удалённого текста не остаётся заголовка или пункта списка.
        if (!editable.textContent.trim() && !editable.querySelector('figure,table,hr')) {
            editable.replaceChildren();
            range = document.createRange();
            range.selectNodeContents(editable);
        }
        const caret = insertHtmlAt(range.cloneRange(), editable, markup);
        if (/<figure/i.test(markup)) images.decorateAll();
        applyRange(caret);
        if (/<figure/i.test(markup)) images.refreshGallery();
        const at = selectedElement();
        if (at !== editable) at?.scrollIntoView?.({ block: 'nearest' });
    };
    // «Параметры вставки», как в Word: выбор появляется рядом и меняет уже вставленное.
    let pasteBox = null;
    const closePasteOptions = () => {
        pasteBox?.remove();
        pasteBox = null;
    };
    const showPasteOptions = (clip, before) => {
        closePasteOptions();
        if (!styleWithCSS || !/<(?!\/?(meta|html|body|!--))[a-z]/i.test(clip.html)) return;
        pasteBox = make('div', 'bookmark-paste-options');
        pasteBox.setAttribute('role', 'group');
        pasteBox.setAttribute('aria-label', 'Параметры вставки');
        const mark = (mode) => {
            for (const b of pasteBox.querySelectorAll('button'))
                b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
        };
        for (const [mode, title, note] of PASTE_MODES) {
            const b = make('button', '', title);
            b.type = 'button';
            b.title = note;
            b.dataset.mode = mode;
            b.addEventListener('mousedown', (event) => event.preventDefault());
            b.addEventListener('click', () => {
                writeSetting(PASTE_KEY, mode);
                editable.innerHTML = before.html;
                images.decorateAll();
                range = rangeAt(editable, before.from, before.to);
                insertPasted(pasteMarkup(clip, mode));
                mark(mode);
            });
            pasteBox.append(b);
        }
        mark(pasteMode());
        host.append(pasteBox);
        const caret = document.getSelection()?.rangeCount
            ? document.getSelection().getRangeAt(0).getBoundingClientRect?.()
            : null;
        const box = host.getBoundingClientRect();
        const area = editable.getBoundingClientRect();
        const line = caret?.bottom ? caret.bottom : area.top + 24;
        const top = Math.min(line, area.bottom - pasteBox.offsetHeight - 14) - box.top + 6;
        pasteBox.style.top = `${Math.round(Math.max(top, area.top - box.top + 6))}px`;
    };
    editable.addEventListener('paste', (event) => {
        if (images.handlePaste(event)) return;
        event.preventDefault();
        remember();
        const clip = {
            html: event.clipboardData?.getData('text/html') || '',
            text: event.clipboardData?.getData('text/plain') || '',
        };
        // Ctrl+Shift+V браузер присылает уже без разметки.
        restore();
        remember();
        const before = { html: serialize(), ...offsetsOf(editable, range) };
        insertPasted(pasteMarkup(clip, pasteMode()));
        if (clip.html) showPasteOptions(clip, before);
    });
    // Копирование: в буфер уходит чистая разметка, а не цвета темы приложения.
    const onCopy = (event) => {
        remember();
        if (!range || range.collapsed || !event.clipboardData) return;
        if (!editable.contains(document.getSelection()?.anchorNode)) return;
        const html = tidyRuns(selectionHtml(range, editable));
        event.clipboardData.setData('text/html', html);
        event.clipboardData.setData('text/plain', bookmarkHtmlToText(html));
        event.preventDefault();
        if (event.type === 'cut') command('delete');
    };
    editable.addEventListener('copy', onCopy);
    editable.addEventListener('cut', onCopy);
    editable.addEventListener('drop', (event) => {
        if (images.onDrop(event)) return;
        event.preventDefault();
        status.textContent = withImages
            ? 'Сюда можно перетащить изображения. Текст вставляйте через Ctrl+V.'
            : 'Текст вставляйте через Ctrl+V.';
    });
    editable.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !panel.hidden) {
            event.preventDefault();
            event.stopPropagation();
            closePanel();
            restore();
            return;
        }
        if (event.key === 'Escape' && (painter || pasteBox || openMenu)) {
            event.preventDefault();
            event.stopPropagation();
            stopPainter();
            closePasteOptions();
            closeMenu();
            return;
        }
        if (images.handleKeydown(event)) return;
        if (event.key === 'F3' && event.shiftKey) {
            event.preventDefault();
            setCase();
            return;
        }
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && exitEmptyQuote()) {
            event.preventDefault();
            return;
        }
        if (!(event.ctrlKey || event.metaKey)) return;
        // Фокус в поле: живое выделение точнее сохранённого (selectionchange
        // приходит асинхронно и после быстрого Shift+стрелки ещё не успел).
        remember();
        // Ctrl+Alt+0…3 — обычный текст и заголовки (как в Google Документах).
        if (event.altKey) {
            const heading = { Digit0: 'p', Digit1: 'h2', Digit2: 'h3', Digit3: 'h4' }[event.code];
            if (heading && !event.shiftKey) {
                event.preventDefault();
                command('formatBlock', heading);
            }
            return;
        }
        const key = event.key.toLowerCase();
        // Кегль, как в Word: Ctrl+] и Ctrl+[ — на 1 пт, Ctrl+Shift+> и < — по списку.
        const resize =
            allowed.has('size') &&
            {
                BracketRight: () => !event.shiftKey && growSize(1),
                BracketLeft: () => !event.shiftKey && growSize(-1),
                Period: () => event.shiftKey && (listSize(1), true),
                Comma: () => event.shiftKey && (listSize(-1), true),
            }[event.code];
        if (resize && event.shiftKey === /Period|Comma/.test(event.code)) {
            event.preventDefault();
            resize();
            return;
        }
        if (event.shiftKey) {
            const shifted = {
                KeyX: 'strikeThrough',
                Digit7: 'insertOrderedList',
                Digit8: 'insertUnorderedList',
                KeyL: 'justifyLeft',
                KeyE: 'justifyCenter',
                KeyR: 'justifyRight',
                KeyJ: 'justifyFull',
            }[event.code];
            if (shifted) {
                event.preventDefault();
                command(shifted);
                return;
            }
        }
        // По физической клавише: работает и в русской раскладке.
        if (event.code === 'KeyZ' && !event.shiftKey) {
            event.preventDefault();
            undo();
            return;
        }
        if ((event.code === 'KeyZ' && event.shiftKey) || event.code === 'KeyY') {
            event.preventDefault();
            redo();
            return;
        }
        if (event.code === 'Backslash') {
            event.preventDefault();
            resetAllToPlain();
            return;
        }
        // По физической клавише, чтобы Ctrl+B/I/U работали и в русской раскладке.
        const commands = { KeyB: 'bold', KeyI: 'italic', KeyU: 'underline' };
        if (commands[event.code] && !event.shiftKey) {
            event.preventDefault();
            command(commands[event.code]);
            return;
        }
        if (event.code === 'Period' && !event.shiftKey) {
            event.preventDefault();
            command('superscript');
            return;
        }
        if (event.code === 'Comma' && !event.shiftKey) {
            event.preventDefault();
            command('subscript');
            return;
        }
        if (event.code === 'KeyK' && event.shiftKey) {
            event.preventDefault();
            appLinkButton.click();
            return;
        }
        if (key === 'k' || event.code === 'KeyK') {
            event.preventDefault();
            linkButton.click();
        }
    });
    panel.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closePanel();
            restore();
        }
    });
    let refreshQueued = 0;
    const onSelectionChange = () => {
        images.onSelectionChange();
        const selection = document.getSelection();
        // Чужое выделение панель не касается; за кадр состояние читается один раз.
        if (!selection?.rangeCount || !editable.contains(selection.anchorNode)) return;
        remember();
        if (refreshQueued) return;
        refreshQueued = requestAnimationFrame(() => {
            refreshQueued = 0;
            if (editable.isConnected) refresh();
        });
    };
    // Прижатая к верху панель без скруглений: сквозь углы был бы виден текст под ней.
    let stuckQueued = 0;
    let scroller;
    /** Окно прокручивает текст с внутренним отступом: без поправки над панелью виден его кусок. */
    const alignDock = () => {
        if (scroller !== undefined) return;
        scroller = null;
        for (let el = host.parentElement; el && el !== document.body; el = el.parentElement) {
            const css = getComputedStyle(el);
            if (!/auto|scroll/.test(css.overflowY)) continue;
            scroller = el;
            dock.style.setProperty('--format-dock-top', `-${parseFloat(css.paddingTop) || 0}px`);
            return;
        }
    };
    const onScroll = () => {
        if (stuckQueued) return;
        stuckQueued = requestAnimationFrame(() => {
            stuckQueued = 0;
            if (!host.offsetParent) return;
            alignDock();
            const gap = dock.getBoundingClientRect().top - host.getBoundingClientRect().top;
            host.classList.toggle('is-stuck', gap > 2);
        });
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    document.addEventListener('selectionchange', onSelectionChange);
    const onPlainInput = () => {
        if (!syncing) api.setContent({ description: plain.value });
    };
    plain.addEventListener('input', onPlainInput);
    rich.addEventListener('input', () => {
        if (!syncing) api.setContent({ descriptionHtml: rich.value, description: plain.value });
    });
    // Сброс формы: у скрытого поля разметки value совпадает с атрибутом, и form.reset()
    // его не очищает — редактор показал бы прежнюю запись («Добавить регламент» открывался
    // с текстом последнего). Событие reset приходит до сброса, поэтому поле очищается сразу,
    // а значения, которые код открытия формы запишет после reset(), сохраняются.
    const onReset = () => {
        rich.value = '';
        queueMicrotask(() => {
            if (form?.isConnected)
                api.setContent({ description: plain.value, descriptionHtml: rich.value });
        });
    };
    form?.addEventListener('reset', onReset);
    const api = {
        editable,
        /** Встроенные изображения: черновики, удалённые из текста, вставка из вложений. */
        inlineImages: images,
        /** Новое содержимое: { text, html } или { description, descriptionHtml }. */
        setContent(record = {}) {
            closePanel();
            closeMenu();
            closePasteOptions();
            stopPainter();
            status.textContent = DEFAULT_STATUS;
            editable.innerHTML = render(contentOf(record)) || '<p><br></p>';
            range = null;
            images.reset();
            sync(false, null);
            history.reset();
            refresh();
        },
        focus() {
            editable.focus();
        },
        undo,
        redo,
        resetAllToPlain,
        layoutToolbar: () => layoutToolbar(true),
        destroy() {
            toolbarObserver?.disconnect();
            document.removeEventListener('pointerdown', onOutside, true);
            document.removeEventListener('selectionchange', onSelectionChange);
            document.removeEventListener('scroll', onScroll, { capture: true });
            cancelAnimationFrame(refreshQueued);
            cancelAnimationFrame(stuckQueued);
            form?.removeEventListener('reset', onReset);
            plain.removeEventListener('input', onPlainInput);
            images.destroy();
            host.remove();
            rich.remove();
            plain.hidden = false;
            delete root[storeKey];
        },
    };
    root[storeKey] = api;
    api.setContent({ description: plain.value });
    return api;
}
