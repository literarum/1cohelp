'use strict';

/**
 * Реестр горячих клавиш — единственное место, где описаны все сочетания приложения.
 * Из него движок (hotkeys.js) узнаёт, что нажато, а окно «Горячие клавиши», подсказки палитры
 * команд и контекстного меню берут текст: описание не может разойтись с работой.
 *
 * keys — сочетания: модификаторы Mod (Ctrl или ⌘), Alt, Shift и физическая клавиша (event.code),
 *        поэтому они работают в русской раскладке;
 * letter — дополнительно узнавать букву по event.key (раскладки, где буквы переставлены);
 * fields — работает и при наборе в поле ввода;
 * phase: 'capture' — раньше обработчиков внутри полей и окон;
 * repeat — срабатывает повторно, пока клавиша удерживается;
 * local — обрабатывает сам элемент (поле, окно): движок не слушает, запись нужна для справки;
 * show — как писать в справке, если не подходит запись по первому сочетанию;
 * hidden — в справке не показывать.
 */
export const HOTKEY_GROUPS = Object.freeze([
    { id: 'nav', title: 'Навигация', icon: 'fa-compass' },
    { id: 'data', title: 'Сохранение и данные', icon: 'fa-database' },
    { id: 'windows', title: 'Окна и интерфейс', icon: 'fa-window-maximize' },
    { id: 'notes', title: 'Информация по обращению', icon: 'fa-file-alt' },
    { id: 'text', title: 'Текст и ссылки', icon: 'fa-pen' },
    { id: 'privacy', title: 'Приватность', icon: 'fa-lock' },
    { id: 'timer', title: 'Таймер', icon: 'fa-stopwatch' },
    { id: 'training', title: 'Обучение', icon: 'fa-graduation-cap' },
    { id: 'images', title: 'Просмотр изображений', icon: 'fa-images' },
]);

export const HOTKEYS = Object.freeze({
    // Навигация
    'nav.main': { keys: ['Alt+KeyH'], group: 'nav', label: 'Главная' },
    'nav.favorites': { keys: ['Alt+KeyL'], group: 'nav', label: 'Избранное' },
    'nav.search': { keys: ['Alt+KeyF'], group: 'nav', label: 'Перейти в поиск' },
    'nav.palette': {
        keys: ['Mod+KeyK'],
        letter: 'k',
        fields: true,
        group: 'nav',
        label: 'Палитра команд: алгоритмы, разделы, отчёты, ошибки и действия',
    },
    'nav.back': {
        keys: ['Backspace'],
        local: true,
        group: 'nav',
        label: 'Шаг назад: закрыть верхнее окно (вне полей ввода)',
    },

    // Сохранение и данные
    'data.save': {
        keys: ['Alt+KeyS'],
        fields: true,
        group: 'data',
        label: 'Сохранить в активном окне',
    },
    'data.add': { keys: ['Alt+KeyN'], group: 'data', label: 'Новый элемент: алгоритм, закладка…' },
    'data.favorite': {
        keys: ['Alt+KeyK'],
        fields: true,
        group: 'data',
        label: 'В окне записи: добавить в избранное или убрать',
    },
    'data.undo': {
        keys: ['Mod+Shift+KeyU'],
        group: 'data',
        label: 'Предыдущая сохранённая версия',
    },
    'data.redo': { keys: ['Mod+Shift+KeyR'], group: 'data', label: 'Следующая сохранённая версия' },
    'data.export': { keys: ['Alt+Shift+KeyS'], group: 'data', label: 'Выгрузить базу в файл' },
    'data.import': { keys: ['Alt+Shift+KeyO'], group: 'data', label: 'Загрузить базу из файла' },

    // Окна и интерфейс
    'ui.settings': { keys: ['Alt+KeyI'], group: 'windows', label: 'Настройки' },
    'ui.theme': { keys: ['Alt+KeyT'], group: 'windows', label: 'Тема: авто, светлая, тёмная' },
    'ui.view': { keys: ['Alt+KeyV'], group: 'windows', label: 'Вид: список или плитки' },
    'ui.reload': { keys: ['Alt+KeyR'], group: 'windows', label: 'Перезагрузить приложение' },
    'ui.reloadGuard': {
        keys: ['Mod+KeyR'],
        group: 'windows',
        label: 'Перезагрузка страницы',
        hidden: true,
    },
    'ui.help': { keys: ['Mod+Shift+KeyH'], group: 'windows', label: 'Это окно' },
    'ui.escape': {
        keys: ['Escape'],
        local: true,
        group: 'windows',
        label: 'Закрыть все окна; открытое меню или вопрос — сначала их',
    },
    'win.up': {
        keys: ['Alt+Shift+ArrowUp'],
        phase: 'capture',
        group: 'windows',
        label: 'Развернуть окно (из половины — в четверть)',
    },
    'win.side': {
        keys: ['Alt+Shift+ArrowLeft', 'Alt+Shift+ArrowRight'],
        phase: 'capture',
        group: 'windows',
        label: 'Окно к левой или правой половине экрана',
    },
    'win.down': {
        keys: ['Alt+Shift+ArrowDown'],
        phase: 'capture',
        group: 'windows',
        label: 'Вернуть прежний размер окна или свернуть его',
    },
    'win.mouse': {
        show: ['Перетащить'],
        local: true,
        group: 'windows',
        label: 'Окно к верхнему краю — на весь экран, к боковому — половина, в угол — четверть. Двойной щелчок по шапке — развернуть или вернуть',
    },
    'ui.engineering': {
        keys: ['Mod+Alt+Shift+KeyM'],
        letter: 'm',
        fields: true,
        group: 'windows',
        label: '',
        hidden: true,
    },

    // Информация по обращению
    'notes.newItem': {
        keys: ['Mod+Enter'],
        local: true,
        group: 'notes',
        label: 'Новый пункт нумерованного списка',
    },
    'notes.snippet': {
        show: ['Alt+1', 'Alt+9'],
        between: '…',
        local: true,
        group: 'notes',
        label: 'Вставить быструю фразу',
    },
    'notes.archive': {
        keys: ['Alt+Shift+KeyN'],
        fields: true,
        group: 'notes',
        label: 'Новое обращение: текущее уходит в архив',
    },
    'notes.export': { keys: ['Mod+Shift+KeyD'], group: 'notes', label: 'Сохранить заметки в файл' },
    'notes.clear': {
        keys: ['Mod+Shift+Backspace'],
        group: 'notes',
        label: 'Очистить поле (с подтверждением)',
    },
    'notes.fontUp': {
        keys: ['Alt+Equal', 'Alt+NumpadAdd'],
        show: ['Alt+=', 'Alt+−'],
        fields: true,
        repeat: true,
        group: 'notes',
        label: 'Размер текста заметок',
    },
    'notes.fontDown': {
        keys: ['Alt+Minus', 'Alt+NumpadSubtract'],
        fields: true,
        repeat: true,
        group: 'notes',
        label: 'Уменьшить текст заметок',
        hidden: true,
    },
    'notes.copyInn': {
        show: ['Ctrl+Щелчок'],
        local: true,
        group: 'notes',
        label: 'Скопировать ИНН из текста',
    },
    'assistant.toggle': {
        keys: ['Mod+Alt+KeyH'],
        phase: 'capture',
        fields: true,
        group: 'notes',
        label: 'Помощник: открыть или закрыть',
    },
    'assistant.polish': {
        keys: ['Mod+Alt+KeyP'],
        phase: 'capture',
        fields: true,
        group: 'notes',
        label: 'Помощник: сделать выделенный текст деловым',
    },

    // Текст и ссылки
    'text.marks': {
        show: ['Ctrl+B', 'Ctrl+I', 'Ctrl+U'],
        local: true,
        group: 'text',
        label: 'Жирный, курсив, подчёркнутый',
    },
    'text.link': {
        show: ['Ctrl+K'],
        local: true,
        group: 'text',
        label: 'Ссылка (в оформленном тексте)',
    },
    'text.appLink': {
        keys: ['Mod+Shift+KeyK'],
        phase: 'capture',
        fields: true,
        group: 'text',
        label: 'Ссылка на закладку, алгоритм или регламент; то же — набрать [[',
    },
    'text.undo': {
        show: ['Ctrl+Z', 'Ctrl+Y'],
        local: true,
        group: 'text',
        label: 'Отменить и повторить набор',
    },

    // Приватность
    'privacy.demo': {
        keys: ['Alt+Shift+KeyP'],
        phase: 'capture',
        fields: true,
        group: 'privacy',
        label: 'Скрыть персональные данные при показе экрана',
    },
    'privacy.lock': {
        keys: ['Alt+Shift+KeyL'],
        phase: 'capture',
        fields: true,
        group: 'privacy',
        label: 'Заблокировать экран PIN-кодом',
    },

    // Таймер
    'timer.toggle': { keys: ['Mod+Alt+KeyT'], letter: 't', group: 'timer', label: 'Старт и пауза' },
    'timer.reset': { keys: ['Mod+Alt+KeyR'], letter: 'r', group: 'timer', label: 'Сброс' },
    'timer.plus': {
        keys: ['Mod+Alt+Equal', 'Mod+Alt+NumpadAdd'],
        show: ['Ctrl+Alt+=', 'Ctrl+Alt+−'],
        repeat: true,
        group: 'timer',
        label: 'Плюс или минус 5 секунд; вместе с Shift — 30 секунд',
    },
    'timer.minus': {
        keys: ['Mod+Alt+Minus', 'Mod+Alt+NumpadSubtract'],
        repeat: true,
        group: 'timer',
        label: 'Минус 5 секунд',
        hidden: true,
    },
    'timer.plusBig': {
        keys: ['Mod+Alt+Shift+Equal', 'Mod+Alt+Shift+NumpadAdd'],
        repeat: true,
        group: 'timer',
        label: 'Плюс 30 секунд',
        hidden: true,
    },
    'timer.minusBig': {
        keys: ['Mod+Alt+Shift+Minus', 'Mod+Alt+Shift+NumpadSubtract'],
        repeat: true,
        group: 'timer',
        label: 'Минус 30 секунд',
        hidden: true,
    },
    'timer.buttons': {
        show: ['Ctrl+Щелчок'],
        local: true,
        group: 'timer',
        label: 'По кнопкам + и −: 10 секунд, с Shift — 30; по кнопке сброса — поставить 00:00',
    },

    // Обучение
    'training.flip': {
        show: ['Пробел'],
        local: true,
        group: 'training',
        label: 'Показать ответ на карточке',
    },
    'training.grade': {
        show: ['1', '4'],
        between: '…',
        local: true,
        group: 'training',
        label: 'Оценить: снова, трудно, хорошо, легко',
    },

    // Просмотр изображений
    'images.nav': {
        show: ['←', '→'],
        local: true,
        group: 'images',
        label: 'Предыдущее и следующее',
    },
    'images.zoom': { show: ['Колесо мыши'], local: true, group: 'images', label: 'Масштаб' },
    'images.pan': {
        show: ['Перетащить'],
        local: true,
        group: 'images',
        label: 'Сдвинуть изображение',
    },
});

const CODE_NAMES = {
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
    Escape: 'Esc',
    Equal: '=',
    Minus: '−',
};

/** 'Mod+Shift+KeyH' → 'Ctrl+Shift+H'. */
function plainCombo(combo) {
    return combo
        .split('+')
        .map((p) => (p === 'Mod' ? 'Ctrl' : p.startsWith('Key') ? p.slice(3) : CODE_NAMES[p] || p))
        .join('+');
}

export function isMacPlatform(nav = typeof navigator !== 'undefined' ? navigator : null) {
    const p = nav?.userAgentData?.platform || nav?.platform || '';
    return /mac|iphone|ipad/i.test(p);
}

const MAC_NAMES = { Alt: '⌥', Shift: '⇧', Backspace: '⌫', Enter: '↩' };

/** Запись сочетания для показа: на Windows «Ctrl+Shift+H», на macOS «⌘⇧H» (с Alt — ⌃⌥T). */
export function formatHotkey(combo, mac = isMacPlatform()) {
    if (!combo) return '';
    if (!mac) return combo;
    const parts = combo.split('+');
    const hasAlt = parts.includes('Alt');
    return parts.map((p) => (p === 'Ctrl' ? (hasAlt ? '⌃' : '⌘') : MAC_NAMES[p] || p)).join('');
}

/** Все записи сочетания для справки (например, «Alt+=» и «Alt+−»). */
export function hotkeyTexts(id, mac) {
    const h = HOTKEYS[id];
    if (!h) return [];
    const list = h.show || [...h.keys].filter((k) => !k.includes('Numpad')).map(plainCombo);
    return list.map((c) => formatHotkey(c, mac));
}

/** Короткая подсказка для кнопок и меню — первое сочетание. */
export function hotkeyText(id, mac) {
    return hotkeyTexts(id, mac)[0] || '';
}
