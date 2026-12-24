'use strict';

/**
 * Снимок профиля в самом начале запуска — до того, как приложение что-либо запишет.
 * Нужен, чтобы отличить первую установку (окно «Что нового» не показываем — человеку
 * всё ново) от уже работавшего профиля, который впервые видит новую версию.
 * Подключается первым импортом script.js.
 */

import { localStore } from '../services/settings-store.js';

/** Ключи, которые пишет только уже поработавшее приложение (не оверлей и не ранние скрипты). */
export const PROFILE_MARKER_KEYS = Object.freeze([
    'lastActiveTabCopilot1CO',
    'copilot.modalWindows.v1',
    'viewPreferences',
    'employeeExtension',
    'clientData',
    'userGlobalPreferences',
    'copilot1co:onboardingAutoOffered_v1',
    'copilot.whatsNew.v1',
]);

/** @param {Pick<Storage, 'getItem'> | null | undefined} storage */
export function detectExistingProfile(storage) {
    if (!storage) return false;
    try {
        return PROFILE_MARKER_KEYS.some((k) => storage.getItem(k) !== null);
    } catch {
        return false;
    }
}

const snapshot = Object.freeze({
    existingProfile: detectExistingProfile(localStore()),
});

/** @returns {{ existingProfile: boolean }} */
export function getBootProfile() {
    return snapshot;
}
