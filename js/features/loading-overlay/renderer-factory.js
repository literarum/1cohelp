'use strict';

/**
 * Выбор отрисовщика экрана загрузки по настройке «Стиль»:
 *   nova   — по умолчанию, «Сверхновая» (nova-renderer.js);
 *   cosmic — «Рождение звезды» (sphere-renderer.js);
 *   calm   — спокойный экран в языке интерфейса (calm-renderer.js).
 */

import { readOverlaySettings } from './overlay-settings.js';
import { createCalmRenderer } from './calm-renderer.js';
import { createSphereRenderer } from './sphere-renderer.js';
import { createNovaRenderer } from './nova-renderer.js';

/** @returns {'nova'|'cosmic'|'calm'} */
export function currentOverlayStyle() {
    return readOverlaySettings().style;
}

/** Синхронизирует атрибут стиля на <html> (CSS-ветки оверлея). */
export function applyOverlayStyleAttr(style = currentOverlayStyle()) {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.loadingOverlayStyle =
        style === 'cosmic' || style === 'calm' ? style : 'nova';
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {'nova'|'cosmic'|'calm'} [style]
 */
export function createOverlayRenderer(canvas, style = currentOverlayStyle()) {
    if (style === 'cosmic') return createSphereRenderer(canvas);
    if (style === 'calm') return createCalmRenderer(canvas);
    return createNovaRenderer(canvas);
}
