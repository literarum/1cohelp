'use strict';

/**
 * Выбор отрисовщика экрана загрузки по настройке «Стиль»:
 *   calm   — по умолчанию, в языке интерфейса (calm-renderer.js);
 *   cosmic — прежняя анимация «Рождение звезды» (sphere-renderer.js).
 */

import { readOverlaySettings } from './overlay-settings.js';
import { createCalmRenderer } from './calm-renderer.js';
import { createSphereRenderer } from './sphere-renderer.js';

/** @returns {'calm'|'cosmic'} */
export function currentOverlayStyle() {
    return readOverlaySettings().style;
}

/** Синхронизирует атрибут стиля на <html> (CSS-ветки оверлея). */
export function applyOverlayStyleAttr(style = currentOverlayStyle()) {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.loadingOverlayStyle = style === 'cosmic' ? 'cosmic' : 'calm';
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {'calm'|'cosmic'} [style]
 */
export function createOverlayRenderer(canvas, style = currentOverlayStyle()) {
    return style === 'cosmic' ? createSphereRenderer(canvas) : createCalmRenderer(canvas);
}
