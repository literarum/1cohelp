/**
 * Вкладка «Обучение»: из чего собран экран. Три страницы — «Обзор», «Материалы», «Управление», —
 * а внутри только группы одинаковых строк «значок · название · пояснение · значение или кнопка».
 * Подробности и технические сведения всегда свёрнуты. Сами строки — js/ui/kit/rows.js.
 */

import { h } from '../../ui/kit/dom.js';

export * from '../../ui/kit/rows.js';

const PAGES = [
    ['overview', 'Обзор'],
    ['sources', 'Материалы'],
    ['control', 'Управление'],
];

let page = 'overview';

export const learnPage = () => page;
export function setLearnPage(id) {
    if (PAGES.some(([p]) => p === id)) page = id;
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
