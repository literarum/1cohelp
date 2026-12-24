'use strict';

/** Подсказки горячих клавиш в палитре команд: команда → запись реестра. */
import { hotkeyText } from '../../services/hotkeys-registry.js';

export const HOTKEY_HINTS = Object.freeze({
    'action:openSettings': 'ui.settings',
    'action:openHotkeys': 'ui.help',
    'action:exportDatabase': 'data.export',
    'action:importDatabase': 'data.import',
    'action:toggleTheme': 'ui.theme',
    'action:forceReload': 'ui.reload',
    'action:openFavorites': 'nav.favorites',
    'action:clearClientData': 'notes.clear',
    'action:exportClientDataToTxt': 'notes.export',
    'action:timerToggle': 'timer.toggle',
    'action:timerReset': 'timer.reset',
    'tab:main': 'nav.main',
});

export function hotkeyHintFor(id, mac) {
    return HOTKEY_HINTS[id] ? hotkeyText(HOTKEY_HINTS[id], mac) : '';
}
