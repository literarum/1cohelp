'use strict';

/**
 * Единая настройка «Анимации и движение».
 *
 * Режимы пользователя (`userPreferences.motionMode`):
 *   auto   — как в системе: полные анимации, если ОС не просит «уменьшить движение» (по умолчанию);
 *   calm   — спокойные: только короткие плавные переходы, без эффектов (блики, каскады, масштаб);
 *   reduce — минимум: анимации и переходы отключены (для vestibular-чувствительных, слабых устройств).
 *
 * Результат применяется как `html[data-motion="full|calm|reduce"]`; весь CSS и JS опирается на него.
 * Зеркало режима лежит в localStorage — чтобы выставить атрибут до первой отрисовки (без вспышки).
 * Модуль без зависимостей, безопасен в SSR/jsdom.
 */

export const MOTION_MODES = Object.freeze(['auto', 'calm', 'reduce']);

/**
 * Единые токены движения для JS (WAAPI). Совпадают с CSS-переменными в
 * css/components/motion.css: --motion-*, --ease-*. Новые анимации берут значения отсюда.
 */
export const MOTION_DURATION = Object.freeze({
    instant: 90,
    fast: 140,
    base: 220,
    slow: 360,
});
export const MOTION_EASE = Object.freeze({
    standard: 'cubic-bezier(0.4, 0, 0.2, 1)',
    out: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
    in: 'cubic-bezier(0.4, 0, 1, 1)',
    emphasized: 'cubic-bezier(0.2, 0.9, 0.25, 1)',
});

/** Длительность с учётом режима «минимум движения» (0 — анимация мгновенная). */
export function motionMs(ms) {
    return isReducedMotion() ? 0 : ms;
}
export const MOTION_STORAGE_KEY = 'copilot.motion.v1';

/** @param {unknown} v */
export function sanitizeMotionMode(v) {
    return typeof v === 'string' && MOTION_MODES.includes(v) ? v : 'auto';
}

/**
 * @param {string} mode  motionMode из настроек
 * @param {boolean} systemReduce  matchMedia('(prefers-reduced-motion: reduce)')
 * @returns {'full'|'calm'|'reduce'}
 */
export function resolveMotionLevel(mode, systemReduce) {
    const m = sanitizeMotionMode(mode);
    if (m === 'reduce') return 'reduce';
    if (systemReduce) return 'reduce';
    return m === 'calm' ? 'calm' : 'full';
}

function systemPrefersReduce() {
    try {
        return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    } catch {
        return false;
    }
}

let currentMode = 'auto';
let mqBound = false;
const listeners = new Set();

function readMirror() {
    try {
        return sanitizeMotionMode(window.localStorage.getItem(MOTION_STORAGE_KEY));
    } catch {
        return 'auto';
    }
}

function writeMirror(mode) {
    try {
        if (mode === 'auto') window.localStorage.removeItem(MOTION_STORAGE_KEY);
        else window.localStorage.setItem(MOTION_STORAGE_KEY, mode);
    } catch {
        /* приватный режим / запрет хранилища — не критично */
    }
}

/** Текущий итоговый уровень движения. */
export function getMotionLevel() {
    return resolveMotionLevel(currentMode, systemPrefersReduce());
}

/** true, если нужно максимально убрать движение. Заменяет прямые matchMedia в коде. */
export function isReducedMotion() {
    return getMotionLevel() === 'reduce';
}

/** true, если разрешены «эффектные» анимации (блики, каскады, view-transition). */
export function isRichMotion() {
    return getMotionLevel() === 'full';
}

export function getMotionMode() {
    return currentMode;
}

/**
 * Применяет режим к документу и (по умолчанию) запоминает в зеркале.
 * @param {string} mode
 * @param {{ persistMirror?: boolean }} [opts]
 */
export function applyMotionMode(mode, opts = {}) {
    currentMode = sanitizeMotionMode(mode);
    const level = getMotionLevel();
    if (typeof document !== 'undefined') {
        const root = document.documentElement;
        root.setAttribute('data-motion', level);
        root.setAttribute('data-motion-mode', currentMode);
    }
    if (opts.persistMirror !== false) writeMirror(currentMode);
    listeners.forEach((fn) => {
        try {
            fn(level, currentMode);
        } catch (e) {
            console.warn('[motion-pref] listener', e);
        }
    });
    return level;
}

/** Подписка на смену уровня. Возвращает функцию отписки. */
export function onMotionChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

/**
 * Ранняя инициализация: читает зеркало, ставит атрибут, следит за системной настройкой.
 * Вызывается при импорте — до рендера контента.
 */
export function initMotionPref() {
    if (typeof document === 'undefined') return;
    applyMotionMode(readMirror(), { persistMirror: false });
    if (mqBound) return;
    mqBound = true;
    try {
        const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
        const onChange = () => applyMotionMode(currentMode, { persistMirror: false });
        if (mq?.addEventListener) mq.addEventListener('change', onChange);
        else if (mq?.addListener) mq.addListener(onChange);
    } catch {
        /* ignore */
    }
}

/**
 * Применяет тему сразу и возвращает завершение изменения независимо от анимации.
 * @param {() => unknown | Promise<unknown>} change
 */
export function withThemeTransition(change) {
    // Apply the setting immediately. Native snapshot scheduling can defer or
    // reject its callback; appearance must not depend on an optional animation.
    // Existing CSS transitions still honor the selected motion preference.
    try {
        return Promise.resolve(change());
    } catch (e) {
        return Promise.reject(e);
    }
}

initMotionPref();
