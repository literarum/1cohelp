'use strict';

/**
 * Рецепты компонентов приложения. Здесь — и только здесь — описано, как выглядят
 * кнопки, поля ввода, плитки и строки списков. Все классы Tailwind берутся из уже собранного
 * css/tailwind.generated.css (сборки нет; тест проверяет, что каждый класс существует).
 *
 * Варианты кнопок:
 *   primary   — главное действие окна/раздела («Сохранить», «Добавить»);
 *   secondary — второстепенное действие с рамкой, без фона («Отмена», «Экспорт»);
 *   surface   — второстепенное действие с рамкой на белой подложке (поверх цветных панелей);
 *   neutral   — нейтральная заливка (вспомогательные действия в панелях);
 *   subtle    — мягкая серая заливка (переключатели режимов, мелкие действия в строках);
 *   danger    — необратимое действие («Удалить»);
 *   danger-soft    — удаление без заливки: красный текст, красноватый фон при наведении;
 *   danger-outline — то же с красной рамкой;
 *   warning   — рискованное, но обратимое действие («Заменить данные»);
 *   success   — подтверждение результата («Выполнено», «Применить»);
 *   outline   — акцентная рамка без заливки (альтернатива главному действию);
 *   ghost     — значок или текст без фона (панели инструментов, закрытие окна);
 *   accent    — как ghost, но при наведении окрашивается в акцент (избранное, ссылки);
 *   ghost-danger — как ghost, но при наведении красный (удаление из списка);
 *   plain     — только цвет текста, без подсветки фона (мелкие значки в строках);
 *   link      — текстовая ссылка-действие акцентного цвета;
 *   overlay   — полупрозрачная тёмная кнопка поверх изображений (просмотрщик);
 *   floating  — плавающая кнопка с тенью (прокрутка, навигация по шагам).
 * Размеры: lg, md, sm, xs — текстовые; icon-lg, icon, icon-sm, icon-xs — квадратные
 * под значок; none — без отступов (размер задаёт сам элемент: h-9 w-9 и т.п.).
 * Форма: auto (rounded-md у текста, rounded у значка), soft (rounded-lg), smooth (rounded-xl),
 * round (круг/пилюля).
 *
 * Варианты, которых нет среди собранных утилит Tailwind (полупрозрачные цвета), оформлены
 * в css/components/ui-kit.css по каноническому классу (.ui-btn--overlay и т.п.).
 */

import { recipe, parseSpec } from './recipe.js';

const TEXT_SIZES = ['lg', 'md', 'sm', 'xs'];
const ICON_SIZES = ['icon-lg', 'icon', 'icon-sm', 'icon-xs'];

const GHOST_BASE = 'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700';

export const button = recipe({
    name: 'btn',
    variants: {
        variant: {
            primary: 'bg-primary hover:bg-secondary text-white',
            secondary:
                'border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700',
            surface:
                'bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 text-gray-800 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-gray-600',
            neutral:
                'bg-gray-200 dark:bg-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-300 dark:hover:bg-gray-500',
            subtle: 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-600',
            danger: 'bg-red-600 hover:bg-red-700 text-white',
            'danger-soft': 'text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40',
            'danger-outline': 'border text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40',
            warning: 'bg-amber-600 hover:bg-amber-700 text-white',
            success: 'bg-emerald-600 hover:bg-emerald-700 text-white',
            outline: 'border border-primary text-primary',
            ghost: `${GHOST_BASE} hover:text-gray-700 dark:hover:text-gray-200`,
            accent: `${GHOST_BASE} hover:text-primary`,
            'ghost-danger': `${GHOST_BASE} hover:text-red-500 dark:hover:text-red-400`,
            plain: 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300',
            link: 'text-primary hover:text-secondary',
            overlay: 'text-white',
            floating:
                'bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-600 shadow-lg',
        },
        size: {
            lg: 'px-4 py-2.5',
            md: 'px-4 py-2',
            sm: 'px-3 py-1.5',
            xs: 'px-2 py-1',
            'icon-lg': 'p-2.5',
            icon: 'p-2',
            'icon-sm': 'p-1.5',
            'icon-xs': 'p-1',
            none: '',
        },
        shape: {
            auto: '',
            soft: 'rounded-lg',
            smooth: 'rounded-xl',
            round: 'rounded-full',
        },
    },
    defaults: { variant: 'primary', size: 'md', shape: 'auto' },
    compound: [
        { size: TEXT_SIZES, class: 'transition' },
        { size: [...ICON_SIZES, 'none'], class: 'transition-colors' },
        { size: [...TEXT_SIZES, 'none'], shape: 'auto', class: 'rounded-md' },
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
            /** тёмная «утопленная» подложка: поля на светлых карточках в тёмной теме */
            inset: 'bg-white dark:bg-gray-900',
        },
        density: {
            regular: 'px-3 py-2',
            compact: 'px-2 py-1.5',
            tight: 'px-2 py-1',
            roomy: 'px-3.5 py-2.5',
            /** без отступов рецепта: элементу нужны свои (место под значок слева и т.п.) */
            none: '',
        },
        corner: {
            auto: 'rounded-md',
            soft: 'rounded-lg',
            smooth: 'rounded-xl',
        },
    },
    defaults: { tone: 'plain', density: 'regular', corner: 'auto' },
});

/**
 * Вкладка. underline — главная навигация по разделам (подчёркивание активной вкладки);
 * активное состояние ставит Tabs (aria-selected + .tab-active), оформление активной — tabs.css.
 */
export const tab = recipe({
    name: 'tab',
    variants: {
        look: {
            underline:
                'inline-block p-2.5 sm:p-3 rounded-t-lg border-b-2 hover:border-gray-300 dark:hover:border-gray-600 hover:text-gray-700 dark:hover:text-gray-300 whitespace-nowrap text-sm sm:text-base transition-colors',
        },
        state: {
            off: 'border-transparent text-gray-500 dark:text-gray-400',
            on: 'tab-active',
        },
    },
    defaults: { look: 'underline', state: 'off' },
});

/**
 * Сегмент переключателя «одно из нескольких» (вид: плитки/список; плотность).
 * solid — на подложке-«таблетке»; outline — отдельные кнопки с рамкой.
 * Состояние ставит Segmented (aria-pressed + state on/off).
 */
export const segment = recipe({
    name: 'segment',
    base: 'transition-colors',
    variants: {
        look: {
            solid: 'p-1.5 rounded',
            outline: 'px-1.5 py-0.5 rounded border border-gray-300 dark:border-gray-600 text-xs',
        },
        state: { off: '', on: 'bg-primary text-white' },
    },
    defaults: { look: 'solid', state: 'off' },
    compound: [
        { look: 'solid', state: 'off', class: 'bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-300' },
        { look: 'outline', state: 'off', class: 'hover:bg-gray-200 dark:hover:bg-gray-600' },
    ],
});

/** Метка/бейдж: теги, счётчики, статусы. */
export const chip = recipe({
    name: 'chip',
    base: 'inline-flex items-center font-medium',
    variants: {
        tone: {
            neutral: 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300',
            primary: 'text-primary',
            success: 'bg-green-100 dark:bg-green-900/40 text-green-800 dark:text-green-300',
            warning: 'bg-amber-100 text-amber-800 dark:text-amber-300',
            danger: 'bg-red-100 dark:bg-red-900/40 text-red-800 dark:text-red-300',
            inverse: 'bg-gray-800 dark:bg-gray-700 text-gray-200 dark:text-gray-300',
        },
        size: {
            sm: 'px-2 py-0.5 text-xs',
            xs: 'px-1.5 py-0.5 text-[10px]',
            md: 'px-2.5 py-1 text-xs',
        },
        shape: {
            pill: 'rounded-full',
            tag: 'rounded',
        },
    },
    defaults: { tone: 'neutral', size: 'sm', shape: 'pill' },
});

/** Флажок и радиокнопка (нативные, цвет отметки — accent-color по тону в ui-kit.css). */
export const check = recipe({
    name: 'check',
    base: 'h-4 w-4 shrink-0 cursor-pointer',
    variants: {
        tone: { primary: '', success: '', warning: '', danger: '' },
    },
    defaults: { tone: 'primary' },
});

/** Пустое состояние: section — на всю ширину сетки раздела, list — в списке окна, inline — строкой. */
export const empty = recipe({
    name: 'empty',
    base: 'text-center text-gray-500 dark:text-gray-400',
    variants: {
        place: {
            section: 'col-span-full py-6',
            list: 'py-4',
            inline: 'py-3 text-sm',
        },
    },
    defaults: { place: 'section' },
});

/** Индикатор загрузки (значок Font Awesome; вращение отключается в режиме «Минимум»). */
export const spinner = recipe({
    name: 'spinner',
    base: 'fas fa-spinner fa-spin',
    variants: {
        size: { auto: '', sm: 'text-sm', lg: 'text-2xl', xl: 'text-3xl' },
    },
    defaults: { size: 'auto' },
});

/**
 * Подложка модального окна. Слои — единая шкала z-index окон приложения (по возрастанию):
 *   base 50 — обычные окна разделов; stacked 60 — окно поверх окна (детали, подтверждения);
 *   nested 70 — третий уровень; viewer 80 — просмотрщики (скриншоты, обучение);
 *   settings 85 — настройки поверх окон; editor 90 — редактор закладки; system 100 — служебные (корзина).
 * place: center — окно по центру; flow — подложка прокручивается, окно внутри своей обёртки.
 */
export const overlay = recipe({
    name: 'overlay',
    base: 'fixed inset-0 bg-black hidden p-4',
    variants: {
        dim: { normal: 'bg-opacity-50', strong: 'bg-opacity-60', deep: 'bg-opacity-75' },
        layer: {
            base: 'z-50',
            stacked: 'z-[60]',
            nested: 'z-[70]',
            viewer: 'z-[80]',
            settings: 'z-[85]',
            editor: 'z-[90]',
            system: 'z-[100]',
        },
        place: { center: 'flex items-center justify-center', flow: '' },
    },
    defaults: { dim: 'normal', layer: 'base', place: 'center' },
});

/** Карточка модального окна. */
export const panel = recipe({
    name: 'panel',
    base: 'bg-white dark:bg-gray-800 rounded-lg shadow-xl w-full',
    variants: {
        size: { sm: 'max-w-md', md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-4xl', auto: '' },
    },
    defaults: { size: 'sm' },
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

/** Все рецепты по имени — для `data-ui="btn …"` в разметке и ui('…') в шаблонах. */
export const RECIPES = Object.freeze({
    btn: button,
    field,
    tile,
    tab,
    segment,
    chip,
    check,
    empty,
    spinner,
    overlay,
    panel,
});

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
