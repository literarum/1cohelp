'use strict';

/**
 * Воркер снега: рисует в OffscreenCanvas, переданный из главного потока
 * (canvas.transferControlToOffscreen). Главный поток только сообщает размер, тему и паузу.
 * См. https://web.dev/articles/offscreen-canvas
 */

import { createSnowField, createFramePacer } from './new-year-snow-core.js';

const field = createSnowField();
const pacer = createFramePacer();
/** @type {OffscreenCanvas | null} */
let canvas = null;
/** @type {OffscreenCanvasRenderingContext2D | null} */
let ctx = null;
let dark = true;
let running = false;
let handle = 0;

const hasRaf = typeof self.requestAnimationFrame === 'function';
const schedule = (cb) =>
    hasRaf ? self.requestAnimationFrame(cb) : setTimeout(() => cb(performance.now()), 16);
const unschedule = (id) => (hasRaf ? self.cancelAnimationFrame(id) : clearTimeout(id));

function loop(now) {
    if (!running || !ctx) return;
    if (pacer.shouldDraw(now)) field.frame(ctx, now, dark);
    handle = schedule(loop);
}

function resize(w, h, dpr) {
    if (!canvas || !ctx) return;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    field.resize(w, h);
}

self.onmessage = (e) => {
    const m = e.data || {};
    switch (m.type) {
        case 'init':
            canvas = m.canvas;
            ctx = canvas.getContext('2d');
            dark = !!m.dark;
            field.setDark(dark);
            if (m.maxFps) pacer.setMaxFps(m.maxFps);
            resize(m.w, m.h, m.dpr);
            self.postMessage({ type: 'ready', ok: !!ctx, count: field.count });
            break;
        case 'resize':
            resize(m.w, m.h, m.dpr);
            self.postMessage({ type: 'count', count: field.count });
            break;
        case 'theme':
            dark = !!m.dark;
            field.setDark(dark);
            self.postMessage({ type: 'count', count: field.count });
            break;
        case 'start':
            if (running || !ctx) return;
            running = true;
            field.resetClock();
            pacer.reset();
            handle = schedule(loop);
            break;
        case 'pause':
            running = false;
            unschedule(handle);
            break;
        case 'stop':
            running = false;
            unschedule(handle);
            if (ctx) field.clear(ctx);
            break;
        default:
            break;
    }
};
