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
    BOOKMARK_FONTS,
    BOOKMARK_SIZES,
    bookmarkDescriptionHtml,
    bookmarkHtmlToText,
    bookmarkLink,
    sanitizeBookmarkHtml,
} from './bookmark-rich-text.js';
import { attachBookmarkInlineImages } from './bookmark-image-editor.js';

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

/** Группы инструментов панели (ключи для options.tools), слева направо. */
export const TOOL_GROUPS = Object.freeze([
    'history',
    'block',
    'size',
    'font',
    'inline',
    'inlineExtra',
    'colors',
    'lists',
    'align',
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
    const status = make('div', 'bookmark-editor-status', DEFAULT_STATUS);
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    // Инструменты с их панелями закреплены: при прокрутке длинного текста остаются на виду.
    const dock = make('div', 'bookmark-format-dock');
    dock.append(toolbar, moreRow, panel);
    host.append(dock, editable, status);
    plain.after(rich, host);
    plain.hidden = true;
    if (plain.id) root.querySelector(`label[for="${plain.id}"]`)?.setAttribute('for', editable.id);
    let range = null,
        syncing = false,
        activePanelButton = null,
        refreshingControls = false;
    let paragraphControl, fontControl, sizeControl;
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
    const history = createHistory(editable, {
        serialize: () => clean(editable.innerHTML),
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
        rich.value = trimEmptyEdges(clean(editable.innerHTML));
        plain.value = bookmarkHtmlToText(rich.value);
        editable.removeAttribute('aria-invalid');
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
    const refresh = () => {
        remember();
        for (const [command, button] of toggles) {
            let pressed = false;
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
        const current = selectedElement();
        if (current && editable.contains(current)) {
            const update = (control, value) => {
                if (!control || control.value === value) return;
                control.value = value;
                refreshingControls = true;
                control.dispatchEvent(new Event('change'));
                refreshingControls = false;
            };
            const block = current.closest('h2,h3,h4,pre,blockquote,p');
            update(paragraphControl, block?.tagName.toLowerCase() || 'p');
            let styled = current,
                font = '',
                size = '';
            while (styled && styled !== editable) {
                font ||= styled.style?.fontFamily;
                size ||= styled.style?.fontSize;
                styled = styled.parentElement;
            }
            font = String(font).replace(/["']/g, '');
            update(fontControl, BOOKMARK_FONTS.includes(font) ? font : 'system-ui');
            const named = {
                'xx-small': '1',
                'x-small': '2',
                small: '2',
                medium: '3',
                large: '4',
                'x-large': '5',
                'xx-large': '6',
                '-webkit-xxx-large': '7',
            };
            update(
                sizeControl,
                Object.hasOwn(named, size)
                    ? named[size]
                    : Object.entries(BOOKMARK_SIZES).find(
                          ([, n]) => String(n) + 'px' === size,
                      )?.[0] || '3',
            );
        }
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
    };
    // Порядок групп на панели (слева направо) и их важность при нехватке места.
    const historyGroup = group('history', 'Отмена и повтор', 9);
    const blockGroup = group('block', 'Стиль абзаца', 8);
    const sizeGroup = group('size', 'Размер текста', 5);
    const fontGroup = group('font', 'Шрифт', 3);
    const inline = group('inline', 'Оформление символов', 10);
    const inlineExtra = group('inlineExtra', 'Дополнительное оформление символов', 4);
    const colors = group('colors', 'Цвета', 7);
    const listsGroup = group('lists', 'Списки и отступы', 6);
    const alignGroup = group('align', 'Выравнивание', 2);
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
        BOOKMARK_FONTS.map((v) => [v, v === 'system-ui' ? 'Шрифт приложения' : v]),
        (v) => command('fontName', v),
        fontGroup,
    );
    sizeControl = select(
        'Размер текста',
        Object.entries(BOOKMARK_SIZES).map(([value, size]) => [value, String(size)]),
        (v) => command('fontSize', v),
        sizeGroup,
    );
    sizeControl.value = '3';
    sizeControl.querySelector('option[value="3"]').defaultSelected = true;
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
                    command('insertHTML', sanitizeBookmarkHtml(a.outerHTML));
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
                            command('insertHTML', sanitizeBookmarkHtml(a.outerHTML) + '&nbsp;');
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
            command('insertHTML', code.outerHTML);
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
                    command('insertHTML', table.outerHTML + '<p><br></p>');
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
    const tableAction = (action) => {
        const cell = selectedCell();
        if (!cell) return;
        const original = cell.closest('table'),
            table = original.cloneNode(true),
            row = cell.parentElement.rowIndex,
            column = cell.cellIndex;
        if (action === 'delete') {
            range = document.createRange();
            range.selectNode(original);
            closePanel();
            command('insertHTML', '<p><br></p>');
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
        range = document.createRange();
        range.selectNode(original);
        closePanel();
        command(
            'insertHTML',
            action === 'delete' ? '<p><br></p>' : sanitizeBookmarkHtml(table.outerHTML),
        );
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
        if (moreRow.hidden) return;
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
        if (b && b.hasAttribute('aria-expanded')) closeMore();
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
    editable.addEventListener('paste', (event) => {
        if (images.handlePaste(event)) return;
        event.preventDefault();
        remember();
        const html = event.clipboardData?.getData('text/html');
        const text = event.clipboardData?.getData('text/plain') || '';
        const clean = html
            ? images.filterPastedHtml(sanitizeBookmarkHtml(keepLineBreaks(html)))
            : bookmarkDescriptionHtml({ description: text });
        if (clean) {
            command('insertHTML', clean);
            if (/<figure/i.test(clean)) {
                images.decorateAll();
                sync();
                images.refreshGallery();
            }
        }
    });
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
        if (images.handleKeydown(event)) return;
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
    const onSelectionChange = () => {
        images.onSelectionChange();
        refresh();
    };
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
