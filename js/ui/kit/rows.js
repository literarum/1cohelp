/**
 * Экраны из групп одинаковых строк «значок · название · пояснение · значение или кнопка»:
 * помощник, раздел «Обучение», инженерный режим, аналитика. Оформление — css/components/rows.css.
 * Подробности строк свёрнуты; что раскрыто, помнит key — перерисовка этого не сбрасывает.
 */

import { h, icon } from './dom.js';

const open = new Set();

const nbsp = (s) => String(s).replace(/ /g, '\u00a0');
export const num = (x) => nbsp((x || 0).toLocaleString('ru-RU'));
export const percent = (x) => `${Math.round((x || 0) * 100)}\u00a0%`;

/** «сегодня в 9:52», «вчера в 18:03», «12 мая»; пусто, если даты нет. */
export function when(t, now = Date.now()) {
    const d = new Date(t);
    if (!t || Number.isNaN(d.getTime())) return '';
    const day = (x) => new Date(x).setHours(0, 0, 0, 0);
    const time = d.toLocaleTimeString('ru-RU', { hour: 'numeric', minute: '2-digit' });
    const days = Math.round((day(now) - day(d)) / 86400000);
    if (days === 0) return `сегодня в ${time}`;
    if (days === 1) return `вчера в ${time}`;
    return d.toLocaleDateString('ru-RU', {
        day: 'numeric',
        month: 'long',
        ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }),
    });
}

/** Карточка состояния: готово / учится / нужно внимание. progress — 0…1 или null. */
export function hero({ tone = 'ok', title, text, progress = null }) {
    const ic = {
        ok: 'fas fa-check',
        busy: 'fas fa-circle-notch fa-spin',
        warn: 'fas fa-exclamation',
    };
    return h(
        'div',
        { class: `nvl-hero nvl-hero--${tone}`, role: 'status' },
        h('span', { class: 'nvl-hero-icon', 'aria-hidden': 'true' }, icon(ic[tone])),
        h(
            'div',
            { class: 'nvl-hero-text' },
            h('b', null, title),
            text ? h('p', null, text) : null,
            progress === null ? null : bar(progress, title),
        ),
    );
}

export function bar(value, label) {
    const pct = Math.max(0, Math.min(100, Math.round(value * 100)));
    const fill = h('span');
    fill.style.width = `${pct}%`;
    return h(
        'div',
        {
            class: 'nvl-bar',
            role: 'progressbar',
            'aria-label': label,
            'aria-valuemin': '0',
            'aria-valuemax': '100',
            'aria-valuenow': String(pct),
        },
        fill,
    );
}

/** Раскрыть строку с этим key при следующей отрисовке. */
export const openRow = (key) => void open.add(key);

/** Группа строк с заголовком сверху и пояснением снизу; action — кнопка справа от заголовка. */
export function group(title, rows, note = null, action = null) {
    const list = rows.filter(Boolean);
    if (!list.length) return null;
    return h(
        'section',
        { class: 'nvl-group' },
        title && action
            ? h('div', { class: 'nvl-h-row' }, h('h3', { class: 'nvl-h' }, title), action)
            : title
              ? h('h3', { class: 'nvl-h' }, title)
              : null,
        h('div', { class: 'nvl-list' }, list),
        note ? h('p', { class: 'nvl-note' }, note) : null,
    );
}

/**
 * Строка. value — короткое значение справа; action — кнопка справа; details — раскрываемое
 * содержимое (key запоминает, что оно открыто); onOpen — строка целиком ведёт на другой экран.
 */
export function row({ ic, tone, title, text, value, action, details, key, onOpen }) {
    const head = [
        ic
            ? h(
                  'span',
                  {
                      class: `nvl-row-icon${tone ? ` nvl-row-icon--${tone}` : ''}`,
                      'aria-hidden': 'true',
                  },
                  icon(`fas ${ic}`),
              )
            : null,
        h(
            'span',
            { class: 'nvl-row-text' },
            h('b', null, title),
            text ? h('span', null, text) : null,
        ),
        value === undefined || value === null ? null : h('span', { class: 'nvl-value' }, value),
    ];
    if (onOpen) {
        const main = h(
            'button',
            { type: 'button', class: 'nvl-row-head nvl-row-open' },
            head,
            action
                ? null
                : h('i', { class: 'fas fa-chevron-right nvl-chevron', 'aria-hidden': 'true' }),
        );
        main.addEventListener('click', onOpen);
        return h('div', { class: ['nvl-row', action && 'nvl-row--split'] }, main, action);
    }
    if (!details)
        return h('div', { class: 'nvl-row' }, h('div', { class: 'nvl-row-head' }, head, action));
    const el = h(
        'details',
        { class: 'nvl-row', ...(open.has(key) ? { open: true } : {}) },
        h(
            'summary',
            { class: 'nvl-row-head' },
            head,
            h('i', { class: 'fas fa-chevron-right nvl-chevron', 'aria-hidden': 'true' }),
        ),
        h('div', { class: 'nvl-details' }, details),
    );
    el.addEventListener('toggle', () => (el.open ? open.add(key) : open.delete(key)));
    return el;
}

/** Пары «название — значение» внутри подробностей. */
export function facts(list, { stacked = false } = {}) {
    return h(
        'dl',
        { class: `nvl-facts${stacked ? ' nvl-facts--stacked' : ''}` },
        list.map(([label, value]) =>
            h(
                'div',
                null,
                h('dt', null, label),
                h('dd', null, typeof value === 'number' ? num(value) : value),
            ),
        ),
    );
}

export function chips(list) {
    return h(
        'ul',
        { class: 'nvl-chips' },
        list.map((t) => h('li', null, t)),
    );
}

export const text = (...children) => h('p', { class: 'nvl-text' }, ...children);

/** Кнопка строки: primary — главное действие, danger — удаление. */
export function button(label, onClick, { kind = '', disabled = false } = {}) {
    const b = h(
        'button',
        { type: 'button', class: `nvl-btn${kind ? ` nvl-btn--${kind}` : ''}` },
        label,
    );
    b.disabled = disabled;
    b.addEventListener('click', onClick);
    return b;
}

/** Выбор файлов: поле скрыто, видна подпись-кнопка. */
export function filePicker({ id, label, accept, multiple = true, onFiles, kind = '' }) {
    const input = h('input', {
        type: 'file',
        accept,
        class: 'nv-file',
        id,
        ...(multiple ? { multiple: true } : {}),
    });
    input.addEventListener('change', () => {
        const files = [...input.files];
        if (files.length) onFiles(files);
        input.value = '';
    });
    return h(
        'span',
        { class: 'nvl-file' },
        input,
        h('label', { class: `nvl-btn${kind ? ` nvl-btn--${kind}` : ''}`, for: id }, label),
    );
}

export function toggle(label, checked, onChange) {
    const input = h('input', { type: 'checkbox', 'aria-label': label });
    input.checked = checked;
    input.addEventListener('change', () => onChange(input.checked));
    return h('label', { class: 'nvl-switch' }, input, h('span', { 'aria-hidden': 'true' }));
}

/** Переключатель страниц: items — [id, подпись]; onPick вызывается при выборе. */
export function segmented(items, active, onPick, label) {
    const buttons = items.map(([id, text]) => {
        const on = id === active;
        const b = h(
            'button',
            {
                type: 'button',
                role: 'tab',
                class: 'nvl-seg-btn',
                'aria-selected': String(on),
                tabindex: on ? '0' : '-1',
            },
            text,
        );
        b.dataset.seg = id;
        b.addEventListener('click', () => onPick(id));
        return b;
    });
    const el = h('div', { class: 'nvl-seg', role: 'tablist', 'aria-label': label }, buttons);
    el.addEventListener('keydown', (e) => {
        const step = { ArrowRight: 1, ArrowLeft: items.length - 1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const i = buttons.indexOf(document.activeElement);
        onPick(items[(Math.max(0, i) + step) % items.length][0]);
    });
    return el;
}

/** Ссылка «‹ Назад» над экраном второго уровня. */
export function backLink(label, onClick) {
    const b = h(
        'button',
        { type: 'button', class: 'nvl-back' },
        icon('fas fa-chevron-left'),
        label,
    );
    b.addEventListener('click', onClick);
    return b;
}

/** Пустой экран: что здесь появится и с чего начать. */
export function emptyState({ ic, title, text, actions = [] }) {
    return h(
        'div',
        { class: 'nvl-empty' },
        h('span', { class: 'nvl-empty-icon', 'aria-hidden': 'true' }, icon(`fas ${ic}`)),
        h('b', null, title),
        h('p', null, text),
        actions.length ? h('div', { class: 'nvl-buttons' }, actions) : null,
    );
}
