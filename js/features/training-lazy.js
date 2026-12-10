'use strict';

/**
 * Лёгкий фасад тренажёра: модуль training.js с зависимостями (~230 КБ) загружается при первом
 * показе раздела, а не при запуске приложения. Интерфейс совпадает с training.js в той части,
 * что нужна script.js: зависимости, инициализация, отрисовка страницы.
 *
 * Обработчики training.js привязаны к #trainingMount и действуют только пока раздел виден,
 * поэтому инициализация при первом открытии равнозначна инициализации на старте.
 */

/** @type {Record<string, unknown>} */
let deps = {};
/** @type {Promise<typeof import('./training.js')> | null} */
let loading = null;

/** Загрузить training.js (один раз), передать зависимости и инициализировать. */
export function loadTrainingModule() {
    if (!loading) {
        loading = import('./training.js')
            .then((m) => {
                m.setTrainingDependencies(deps);
                m.initTrainingSystem();
                return m;
            })
            .catch((err) => {
                loading = null; // повторить при следующем открытии
                throw err;
            });
    }
    return loading;
}

/** @param {Record<string, unknown>} d */
export function setTrainingDependencies(d) {
    deps = { ...deps, ...d };
    // Если модуль уже загружен — передаём сразу.
    loading?.then((m) => m.setTrainingDependencies(deps)).catch(() => {});
}

/** На старте ничего не делает: инициализация — при первой загрузке модуля. */
export function initTrainingSystem() {}

export async function renderTrainingPage() {
    const m = await loadTrainingModule();
    return m.renderTrainingPage();
}
