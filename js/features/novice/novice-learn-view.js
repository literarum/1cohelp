/**
 * Вкладка «Обучение»: из чего собран экран. Три страницы — «Обзор», «Материалы», «Управление», —
 * а внутри только группы одинаковых строк «значок · название · пояснение · значение или кнопка».
 * Подробности и технические сведения всегда свёрнуты. Состояния здесь нет, кроме того, какая
 * страница и какие подробности открыты: перерисовка по ходу обучения их не сбрасывает.
 */

import { h, icon } from '../../ui/kit/dom.js';

const PAGES = [
    ['overview', 'Обзор'],
    ['sources', 'Материалы'],
    ['control', 'Управление'],
];

const open = new Set();
let page = 'overview';

export const learnPage = () => page;
export function setLearnPage(id) {
    if (PAGES.some(([p]) => p === id)) page = id;
}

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

/** Экран вкладки: переключатель страниц и сами страницы (неактивные скрыты, но существуют). */
export function learnLayout(pages, scroller) {
    const panes = PAGES.map(([id]) =>
        h(
            'div',
            {
                class: 'nvl-page',
                role: 'tabpanel',
                id: `nvl-${id}`,
                'aria-labelledby': `nvlTab-${id}`,
                ...(id === page ? {} : { hidden: true }),
            },
            pages[id],
        ),
    );
    const buttons = PAGES.map(([id, label]) =>
        h(
            'button',
            {
                type: 'button',
                role: 'tab',
                class: 'nvl-seg-btn',
                id: `nvlTab-${id}`,
                'aria-controls': `nvl-${id}`,
                'aria-selected': String(id === page),
                tabindex: id === page ? '0' : '-1',
            },
            label,
        ),
    );
    const show = (i, focus) => {
        page = PAGES[i][0];
        buttons.forEach((b, j) => {
            b.setAttribute('aria-selected', String(i === j));
            b.tabIndex = i === j ? 0 : -1;
            panes[j].hidden = i !== j;
        });
        if (focus) buttons[i].focus();
        if (scroller) scroller.scrollTop = 0;
    };
    buttons.forEach((b, i) => {
        b.addEventListener('click', () => show(i));
        b.addEventListener('keydown', (e) => {
            const step = { ArrowRight: 1, ArrowLeft: PAGES.length - 1 }[e.key];
            if (!step) return;
            e.preventDefault();
            show((i + step) % PAGES.length, true);
        });
    });
    return h(
        'div',
        { class: 'nvl' },
        h('div', { class: 'nvl-seg', role: 'tablist', 'aria-label': 'Обучение' }, buttons),
        panes,
    );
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

/** Группа строк с заголовком сверху и пояснением снизу. */
export function group(title, rows, note = null) {
    const list = rows.filter(Boolean);
    if (!list.length) return null;
    return h(
        'section',
        { class: 'nvl-group' },
        title ? h('h3', { class: 'nvl-h' }, title) : null,
        h('div', { class: 'nvl-list' }, list),
        note ? h('p', { class: 'nvl-note' }, note) : null,
    );
}

/**
 * Строка. value — короткое значение справа; action — кнопка справа; details — раскрываемое
 * содержимое (key запоминает, что оно открыто).
 */
export function row({ ic, tone, title, text, value, action, details, key }) {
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
