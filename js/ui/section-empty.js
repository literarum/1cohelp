'use strict';

/**
 * Пустой раздел: что это за раздел и кнопка первого действия.
 * Кнопка нажимает уже существующий элемент управления (press) или открывает раздел (tab),
 * поэтому второго пути к тому же действию не появляется.
 */

import { EmptyState } from './kit/feedback.js';
import { h } from './kit/dom.js';
import { ui } from './kit/recipes.js';

const SECTIONS = Object.freeze({
    favorites: {
        icon: 'fa-star',
        title: 'Здесь будет избранное',
        text: 'Нажмите звёздочку на алгоритме, закладке, ссылке или регламенте — и он всегда будет под рукой.',
        action: { label: 'Открыть закладки', icon: 'fa-bookmark', tab: 'bookmarks' },
    },
    reminders: {
        icon: 'fa-bell',
        title: 'Напоминаний пока нет',
        text: 'Запишите, кому перезвонить или что уточнить, — приложение напомнит в нужное время.',
        action: { label: 'Новое напоминание', icon: 'fa-plus', press: '#addReminderBtn' },
    },
    clients: {
        icon: 'fa-address-book',
        title: 'Здесь будут клиенты и их обращения',
        text: 'Загрузите свои заметки в файлах .txt: приложение само найдёт в них ИНН, телефоны и вопросы.',
        action: { label: 'Загрузить .txt', icon: 'fa-plus', press: '#clientAnalyticsFileInput' },
    },
});

/** @param {keyof typeof SECTIONS} name */
export function sectionEmpty(name) {
    const { icon, title, text, action } = SECTIONS[name];
    const button = h(
        'button',
        {
            type: 'button',
            class: ui('btn'),
            onClick: () => {
                if (action.tab) window.setActiveTab?.(action.tab);
                else document.querySelector(action.press)?.click();
            },
        },
        h('i', { class: `fas ${action.icon} mr-2`, 'aria-hidden': 'true' }),
        action.label,
    );
    return EmptyState.create({ icon, title, text, action: button, class: 'section-empty' });
}

/** Последнюю карточку избранного убрали с экрана — показать пустой раздел. */
export function showEmptyFavoritesIfNeeded() {
    const box = document.getElementById('favoritesContainer');
    if (box && !box.querySelector('.favorite-item')) box.replaceChildren(sectionEmpty('favorites'));
}
