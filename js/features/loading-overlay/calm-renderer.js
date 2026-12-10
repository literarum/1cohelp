'use strict';

/**
 * Экран загрузки «calm» — в языке интерфейса приложения: плоская плитка-знак с
 * кольцевым индикатором акцентного цвета, название, статус и тонкая полоса прогресса.
 * Вся анимация — CSS (index.html, #custom-loading-overlay-styles); здесь только
 * совместимый с sphere-renderer контракт { start, stop, setTheme, finish, resize, isRunning }.
 */

import { isReducedMotion } from '../../utils/motion-pref.js';

/** Длительность финала calm (мс): совпадает с transition в CSS (380 мс + 120 мс задержки). */
export const CALM_EXIT_MS = 500;

/**
 * @param {HTMLCanvasElement | null} canvas — не используется (контракт общий с «космосом»)
 * @param {{ exitMs?: number }} [opts]
 */
export function createCalmRenderer(canvas, opts = {}) {
    const exitMs = Number.isFinite(opts.exitMs) ? opts.exitMs : CALM_EXIT_MS;
    const host = () => canvas?.closest?.('#custom-loading-overlay, #overlayPreviewLayer') || null;
    const api = {
        isRunning: false,
        kind: 'calm',
        start() {
            api.isRunning = true;
            host()?.classList.add('lo-calm-running');
        },
        stop() {
            api.isRunning = false;
            host()?.classList.remove('lo-calm-running');
        },
        setTheme() {
            /* цвета берутся из CSS-переменных --loading-overlay-* */
        },
        resize() {
            /* DOM-верстка, пересчёт не нужен */
        },
        finish() {
            let reduced = false;
            try {
                reduced = isReducedMotion();
            } catch {
                reduced = false;
            }
            const ms = reduced ? Math.min(exitMs, 120) : exitMs;
            return new Promise((resolve) => setTimeout(resolve, ms));
        },
    };
    return api;
}
