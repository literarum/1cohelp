'use strict';

/**
 * Внутренние ссылки: выбор объекта, вставка ссылки в текст и переход по ссылке.
 *
 *  • В полях, текст которых показывается со ссылками (шаги алгоритмов, доп. информация,
 *    ссылки 1С, внешние ресурсы), — набрать «[[» или нажать Ctrl+Shift+K: откроется поиск
 *    по всему, что проиндексировано. Выделенный текст становится текстом ссылки.
 *  • В оформленном тексте (закладки, регламенты) — кнопка на панели форматирования
 *    (rich-text-engine.js).
 *  • Щелчок по ссылке открывает объект. Если ссылка внутри окна, исходное окно остаётся на
 *    экране рядом (становится плавающим), а для окна того же вида (закладка → закладка)
 *    рядом остаётся его копия.
 */

import {
    APP_LINK_TYPES,
    appLinkRefFromSearchResult,
    appLinkTargetModalId,
    appLinkTypeMeta,
    buildAppLinkHref,
    buildAppLinkToken,
    parseAppLinkHref,
    sanitizeAppLinkLabel,
} from './app-links.js';
import {
    cloneModalWindow,
    detachModal,
    isFloating,
    isWindowableOverlay,
    minimizeModal,
} from '../ui/modal-windows.js';

const LINKABLE_TYPES = new Set(APP_LINK_TYPES);

/** Поля, текст которых показывается через linkify (там ссылки работают). */
export const APP_LINK_FIELD_SELECTOR = [
    '#editModal textarea',
    '#addModal textarea',
    '#bookmarkModal textarea',
    '#reglamentModal textarea',
    '#extLinkModal textarea',
    '#cibLinkModal textarea',
    'textarea[data-app-links]',
].join(', ');

let searchModule = null;
async function getSearch() {
    if (!searchModule) searchModule = await import('./search.js');
    return searchModule;
}

function escapeHtml(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// ---------------------------------------------------------------------------
// Окно выбора объекта
// ---------------------------------------------------------------------------

let picker = null;

export function isAppLinkPickerOpen() {
    return !!picker;
}

export function closeAppLinkPicker(reason = 'cancel') {
    if (!picker) return;
    const p = picker;
    picker = null;
    window.removeEventListener('keydown', p.onKey, true);
    document.removeEventListener('pointerdown', p.onOutside, true);
    p.el.remove();
    try {
        p.onClose?.(reason);
    } catch {
        /* ignore */
    }
}

function resultKey(r) {
    return buildAppLinkHref(appLinkRefFromSearchResult(r)) || '';
}

/** Описание результата: вид объекта, раздел/шаг и начало текста. */
function subtitleOf(r) {
    const meta = appLinkTypeMeta(r.type);
    const parts = [meta.label];
    if (Number.isInteger(r.stepIndex)) parts.push(`шаг ${r.stepIndex + 1}`);
    const desc = String(r.description || '')
        .replace(/\s+/g, ' ')
        .trim();
    if (desc) parts.push(desc.slice(0, 90));
    return parts.join(' · ');
}

/**
 * @param {{anchorRect: DOMRect|{left:number,top:number,bottom:number,right:number},
 *          query?: string, onPick: Function, onClose?: Function}} opts
 */
export function openAppLinkPicker(opts) {
    closeAppLinkPicker('replaced');
    const el = document.createElement('div');
    el.className = 'al-picker';
    el.id = 'appLinkPicker';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'false');
    el.setAttribute('aria-label', 'Ссылка на объект приложения');
    const listId = 'appLinkPickerList';
    el.innerHTML = `
        <div class="al-picker-head">
            <i class="fas fa-link" aria-hidden="true"></i>
            <input class="al-picker-input" type="text" role="combobox" aria-expanded="true"
                aria-controls="${listId}" aria-autocomplete="list" autocomplete="off" spellcheck="false"
                aria-label="Найти объект для ссылки"
                placeholder="Закладка, алгоритм, регламент, ссылка…" />
        </div>
        <ul class="al-picker-list" id="${listId}" role="listbox" aria-label="Найденные объекты"></ul>
        <div class="al-picker-foot"><kbd>↑</kbd><kbd>↓</kbd> выбор · <kbd>Enter</kbd> вставить ссылку · <kbd>Esc</kbd> отмена</div>`;
    document.body.append(el);
    const input = el.querySelector('input');
    const list = el.querySelector('ul');

    // Позиция: под полем/кнопкой, а если не помещается — над ним.
    const a = opts.anchorRect || { left: 24, top: 80, bottom: 80, right: 24 };
    const W = document.documentElement.clientWidth;
    const H = document.documentElement.clientHeight;
    const pw = Math.min(460, W - 24);
    const ph = Math.min(440, H - 24);
    let left = Math.min(Math.max(12, a.left), W - pw - 12);
    let top = a.bottom + 6;
    if (top + ph > H - 12) top = Math.max(12, a.top - ph - 6);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;

    let results = [];
    let active = -1;
    let seq = 0;
    let timer = null;

    const setActive = (i) => {
        active = i;
        list.querySelectorAll('.al-picker-item').forEach((li, idx) => {
            li.setAttribute('aria-selected', idx === i ? 'true' : 'false');
            if (idx === i) {
                input.setAttribute('aria-activedescendant', li.id);
                li.scrollIntoView({ block: 'nearest' });
            }
        });
    };

    const render = (q) => {
        if (!q.trim()) {
            list.innerHTML =
                '<li class="al-picker-empty" role="presentation">Начните вводить название — найдётся всё, что ищет поиск приложения.</li>';
            input.removeAttribute('aria-activedescendant');
            return;
        }
        if (!results.length) {
            list.innerHTML =
                '<li class="al-picker-empty" role="presentation">Ничего не найдено. Попробуйте другое слово.</li>';
            input.removeAttribute('aria-activedescendant');
            return;
        }
        list.innerHTML = results
            .map((r, i) => {
                const meta = appLinkTypeMeta(r.type);
                return `<li class="al-picker-item" role="option" id="alPick${i}" data-i="${i}" aria-selected="false">
                    <span class="al-picker-icon" aria-hidden="true"><i class="fas ${meta.icon}"></i></span>
                    <span class="al-picker-text"><span class="al-picker-title">${escapeHtml(r.title)}</span>
                    <span class="al-picker-sub">${escapeHtml(subtitleOf(r))}</span></span></li>`;
            })
            .join('');
        setActive(0);
    };

    const runSearch = async (q) => {
        const my = ++seq;
        if (!q.trim()) {
            results = [];
            render(q);
            return;
        }
        let found = [];
        try {
            const search = await getSearch();
            found = await search.getGlobalSearchResults(q);
        } catch (err) {
            console.warn('[app-links] поиск не удался', err);
        }
        if (my !== seq || picker?.el !== el) return;
        const seen = new Set();
        results = (found || [])
            .filter((r) => r && LINKABLE_TYPES.has(r.type))
            .filter((r) => {
                const k = resultKey(r);
                if (!k || seen.has(k)) return false;
                seen.add(k);
                return true;
            })
            .slice(0, 40);
        render(q);
    };

    const pick = (i) => {
        const r = results[i];
        if (!r) return;
        const ref = appLinkRefFromSearchResult(r);
        const href = buildAppLinkHref(ref);
        if (!href) return;
        const onPick = opts.onPick;
        closeAppLinkPicker('picked');
        onPick?.({ ref, href, label: sanitizeAppLinkLabel(r.title), result: r });
    };

    list.addEventListener('mousedown', (e) => e.preventDefault());
    list.addEventListener('click', (e) => {
        const li = e.target.closest('.al-picker-item');
        if (li) pick(Number(li.dataset.i));
    });
    list.addEventListener('mousemove', (e) => {
        const li = e.target.closest('.al-picker-item');
        if (li && Number(li.dataset.i) !== active) setActive(Number(li.dataset.i));
    });
    input.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => runSearch(input.value), 140);
    });

    const onKey = (e) => {
        if (!picker || picker.el !== el) return;
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopImmediatePropagation();
            closeAppLinkPicker('cancel');
            return;
        }
        if (e.target !== input) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            e.stopImmediatePropagation();
            if (!results.length) return;
            const d = e.key === 'ArrowDown' ? 1 : -1;
            setActive((active + d + results.length) % results.length);
        } else if (e.key === 'Enter') {
            e.preventDefault();
            e.stopImmediatePropagation();
            if (active >= 0) pick(active);
        } else if (e.key === 'Tab') {
            closeAppLinkPicker('cancel');
        }
    };
    const onOutside = (e) => {
        if (!el.contains(e.target)) closeAppLinkPicker('cancel');
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onOutside, true);
    picker = { el, onKey, onOutside, onClose: opts.onClose };

    input.value = opts.query || '';
    render(input.value);
    if (input.value) runSearch(input.value);
    input.focus({ preventScroll: true });
    return el;
}

// ---------------------------------------------------------------------------
// Вставка в текстовые поля
// ---------------------------------------------------------------------------

/**
 * Вставляет [Текст](#app/…) вместо выделения (выделенный текст становится текстом ссылки).
 * @param {HTMLTextAreaElement|HTMLInputElement} field
 * @param {{start:number,end:number}} range
 */
export function insertAppLinkIntoField(field, range, { href, label }) {
    const value = field.value;
    const start = Math.max(0, Math.min(range.start, value.length));
    const end = Math.max(start, Math.min(range.end, value.length));
    // Набранные «[[» заменяются ссылкой, но текстом ссылки не становятся.
    const selected = range.replaceTrigger ? '' : value.slice(start, end).trim();
    const token = buildAppLinkToken(selected || label, href);
    if (!token) return false;
    field.focus({ preventScroll: true });
    field.setRangeText(token, start, end, 'end');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
}

function isLinkField(el) {
    return (
        el instanceof HTMLTextAreaElement &&
        !el.readOnly &&
        !el.disabled &&
        !el.hasAttribute('data-no-app-links') &&
        el.matches(APP_LINK_FIELD_SELECTOR)
    );
}

function openForField(field, { removeBefore = 0 } = {}) {
    const end = field.selectionEnd;
    const range = { start: field.selectionStart - removeBefore, end, replaceTrigger: removeBefore > 0 };
    const r = field.getBoundingClientRect();
    openAppLinkPicker({
        anchorRect: { left: r.left, right: r.right, top: r.top, bottom: Math.min(r.bottom, r.top + 120) },
        onPick: ({ href, label }) => {
            insertAppLinkIntoField(field, range, { href, label });
        },
        onClose: (reason) => {
            if (reason !== 'picked') field.focus({ preventScroll: true });
        },
    });
}

// ---------------------------------------------------------------------------
// Переход по ссылке
// ---------------------------------------------------------------------------

/**
 * Открыть объект по внутренней ссылке. Если ссылка внутри окна, окно остаётся рядом.
 * @param {string} href
 * @param {{label?: string, sourceEl?: Element}} [opts]
 */
export async function followAppLink(href, opts = {}) {
    const ref = parseAppLinkHref(href);
    if (!ref) return false;
    const source = opts.sourceEl?.closest?.('div[role="dialog"].fixed.inset-0');
    if (source && isWindowableOverlay(source)) {
        const targetModal = appLinkTargetModalId(ref);
        if (!targetModal) {
            // Ссылка ведёт в раздел приложения (вкладка, шаг алгоритма, справочник):
            // окно-источник сворачивается в док внизу и не закрывает место, куда перешли.
            // Вернуть его — щелчком по значку в доке.
            // На телефоне дока нет (окна только на весь экран): окно закрывается,
            // иначе оно так и останется поверх раздела, куда ведёт ссылка.
            if (!minimizeModal(source, { reason: 'link' })) closeLinkSource(source);
        } else if (targetModal === source.id) {
            // То же окно будет переиспользовано — оставляем рядом копию текущего содержимого.
            // Ровно одну: модуль окна (регламент, алгоритм) при показе зовёт openBeside, который
            // тоже копирует прежнюю запись, если ключ окна сменился. Копия уже сделана здесь —
            // ключ сбрасываем, иначе окон стало бы три (копия, копия копии и целевое).
            // Ссылка на ту же запись копию не создаёт — окно и так её показывает.
            const prevKey = source.dataset.mwKey || '';
            const sameRecord =
                prevKey && ref.id != null && prevKey.split(':').pop() === String(ref.id);
            if (!sameRecord) {
                cloneModalWindow(source);
                delete source.dataset.mwKey;
            }
        } else if (!isFloating(source)) {
            detachModal(source);
        }
    }
    const search = await getSearch();
    return search.openAppLinkTarget(ref, { label: opts.label || '' });
}

const LINK_SOURCE_CLOSE_SELECTOR = [
    '.close-modal-btn-hook',
    '.close-detail-modal',
    '.close-modal-btn',
    '.close-modal',
    '[data-close]',
    'button[aria-label^="Закрыть"]',
    'button[title^="Закрыть"]',
].join(',');

/** Закрыть окно-источник его собственной кнопкой «Закрыть» (со всей логикой закрытия). */
function closeLinkSource(source) {
    if (!source || source.classList.contains('hidden')) return false;
    const btn = Array.from(source.querySelectorAll(LINK_SOURCE_CLOSE_SELECTOR)).find(
        (b) => !b.disabled && b.getClientRects().length > 0,
    );
    if (!btn) return false;
    btn.click();
    return true;
}

function onDocumentClick(e) {
    if (e.defaultPrevented || e.button !== 0) return;
    const a = e.target.closest?.('a[href^="#app/"]');
    if (!a) return;
    // В редакторе текста щелчок ставит курсор, а не переходит.
    if (a.closest('[contenteditable="true"], [contenteditable=""]')) return;
    e.preventDefault();
    followAppLink(a.getAttribute('href'), {
        label: a.textContent.trim(),
        sourceEl: a,
    }).catch((err) => console.warn('[app-links] переход не удался', err));
}

let started = false;

export function initAppLinks() {
    if (started || typeof document === 'undefined') return;
    started = true;
    document.addEventListener('click', onDocumentClick);
    // Плавающей кнопки «Ссылка» у поля больше нет: она висела поверх текста в правом нижнем
    // углу. В оформленном тексте ссылка — кнопка на панели форматирования (rich-text-engine.js),
    // в простых полях — «[[» или Ctrl+Shift+K.
    document.addEventListener(
        'keydown',
        (e) => {
            if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || e.code !== 'KeyK') return;
            if (!isLinkField(e.target) || isAppLinkPickerOpen()) return;
            e.preventDefault();
            e.stopPropagation();
            openForField(e.target);
        },
        true,
    );
    document.addEventListener(
        'input',
        (e) => {
            const field = e.target;
            if (!isLinkField(field) || e.inputType === 'insertFromPaste') return;
            if (field.selectionStart !== field.selectionEnd) return;
            const pos = field.selectionStart;
            if (pos >= 2 && field.value.slice(pos - 2, pos) === '[[') {
                openForField(field, { removeBefore: 2 });
            }
        },
        true,
    );
}
