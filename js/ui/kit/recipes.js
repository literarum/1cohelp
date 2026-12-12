'use strict';

/**
 * Рецепты компонентов приложения. Здесь — и только здесь — описано, как выглядят
 * кнопки, поля ввода, плитки и строки списков. Все классы Tailwind берутся из уже собранного
 * css/tailwind.generated.css (сборки нет; тест проверяет, что каждый класс существует).
 *
 * Варианты кнопок:
 *   primary   — главное действие окна/раздела («Сохранить», «Добавить»);
 *   secondary — второстепенное действие с рамкой («Отмена», «Экспорт»);
 *   neutral   — нейтральная заливка (вспомогательные действия в панелях);
 *   danger    — необратимое действие («Удалить»);
 *   warning   — рискованное, но обратимое действие («Заменить данные»);
 *   ghost     — значок или текст без фона (панели инструментов, закрытие окна);
 *   accent    — как ghost, но при наведении окрашивается в акцент (избранное, ссылки);
 *   ghost-danger — как ghost, но при наведении красный (удаление из списка);
 *   floating  — плавающая круглая кнопка с тенью (прокрутка, навигация по шагам).
 */

import { recipe, parseSpec } from './recipe.js';

const TEXT_SIZES = ['md', 'sm'];
const ICON_SIZES = ['icon', 'icon-sm', 'icon-lg'];

export const button = recipe({
    name: 'btn',
    variants: {
        variant: {
            primary: 'bg-primary hover:bg-secondary text-white',
            secondary:
                'border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700',
            neutral:
                'bg-gray-200 dark:bg-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-300 dark:hover:bg-gray-500',
            danger: 'bg-red-600 hover:bg-red-700 text-white',
            warning: 'bg-amber-600 hover:bg-amber-700 text-white',
            ghost: 'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 hover:text-gray-700 dark:hover:text-gray-200',
            accent: 'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 hover:text-primary',
            'ghost-danger':
                'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 hover:text-red-500 dark:hover:text-red-400',
            floating:
                'bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-600 shadow-lg',
        },
        size: {
            md: 'px-4 py-2',
            sm: 'px-3 py-1.5',
            icon: 'p-2',
            'icon-sm': 'p-1.5',
            'icon-lg': 'p-2.5',
        },
        shape: {
            auto: '',
            round: 'rounded-full',
        },
    },
    defaults: { variant: 'primary', size: 'md', shape: 'auto' },
    compound: [
        { size: TEXT_SIZES, class: 'transition' },
        { size: ICON_SIZES, class: 'transition-colors' },
        { size: TEXT_SIZES, shape: 'auto', class: 'rounded-md' },
        { size: ICON_SIZES, shape: 'auto', class: 'rounded' },
    ],
});

export const field = recipe({
    name: 'field',
    base: 'border border-gray-300 dark:border-gray-600 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary',
    variants: {
        tone: {
            plain: 'bg-white dark:bg-gray-700',
            muted: 'bg-gray-50 dark:bg-gray-700',
        },
        density: {
            regular: 'px-3 py-2',
            compact: 'px-2 py-1.5',
        },
        corner: {
            auto: 'rounded-md',
            soft: 'rounded-lg',
        },
    },
    defaults: { tone: 'plain', density: 'regular', corner: 'auto' },
});

/** Плитка раздела (карточка в сетке) и строка списка — два вида одного элемента. */
export const TILE_CARD_CLASSES = Object.freeze([
    'p-4',
    'rounded-lg',
    'shadow-sm',
    'bg-white',
    'dark:bg-gray-700',
]);
export const TILE_ROW_CLASSES = Object.freeze([
    'p-content-sm',
    'rounded-lg',
    'border',
    'border-gray-200',
    'dark:border-gray-600',
    'hover:bg-gray-50',
    'dark:hover:bg-gray-700',
    'flex',
    'justify-between',
    'items-center',
    'bg-white',
    'dark:bg-gray-700',
]);
export const TILE_ROW_TRANSITION_CLASSES = Object.freeze(['transition-colors']);

export const tile = recipe({
    name: 'tile',
    variants: {
        view: {
            card: TILE_CARD_CLASSES.join(' '),
            row: [...TILE_ROW_CLASSES, ...TILE_ROW_TRANSITION_CLASSES].join(' '),
        },
    },
    defaults: { view: 'card' },
});

/** Контейнеры коллекций: сетка плиток и колонка строк. */
export const COLLECTION_GRID_CLASSES = Object.freeze(['grid', 'gap-4']);
export const COLLECTION_LIST_CLASSES = Object.freeze(['flex', 'flex-col', 'gap-content-sm']);

/** Все рецепты по имени — для `data-ui="btn …"` в разметке. */
export const RECIPES = Object.freeze({ btn: button, field, tile });

/**
 * Классы по короткой записи — та же запись, что в атрибуте data-ui разметки:
 *   ui('btn ghost icon round')          → классы круглой кнопки-значка
 *   ui('field muted compact', 'w-full') → классы поля + свои (раскладка, хуки)
 * @param {string} spec
 * @param {string} [extra]
 */
export function ui(spec, extra = '') {
    const { build, props } = parseSpec(spec, RECIPES);
    return build({ ...props, class: extra });
}
