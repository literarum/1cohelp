'use strict';

/**
 * Фоновая работа — единое место.
 *
 * every       — периодическая проверка: без наложений, с догоняющим запуском при возврате во
 *               вкладку (в скрытой вкладке и после сна компьютера таймеры отстают).
 * runHeavy    — очередь тяжёлых задач: одна за другой и только в паузу между действиями
 *               пользователя, а не все сразу после запуска.
 * callWorker  — разовый вычислительный поток: ответ, ход работы, срок, освобождение памяти.
 * withTabLock — работа, которую должна делать одна вкладка из нескольких открытых.
 *
 * Протокол потоков: { type:'progress', … } — ход, { type:'error', message } — ошибка,
 * любое другое сообщение — ответ.
 */

import { waitForUserIdle } from '../utils/user-idle.js';

// ------------------------------------------------------------------ периодические проверки

/** @type {Map<string, { ms: number, run: Function, skipHidden: boolean, onVisible: boolean, timer: any, delay: any, busy: boolean, lastAt: number, error: string }>} */
const periodic = new Map();
let visibilityBound = false;

const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

async function tick(id, job) {
    if (job.busy || periodic.get(id) !== job || (job.skipHidden && isHidden())) return;
    job.busy = true;
    job.lastAt = Date.now();
    try {
        await job.run();
        job.error = '';
    } catch (e) {
        job.error = String(e?.message || e);
        console.error(`[background] ${id}:`, e);
    } finally {
        job.busy = false;
    }
}

function onVisibility() {
    if (isHidden()) return;
    for (const [id, job] of [...periodic]) if (job.onVisible) void tick(id, job);
}

/**
 * Периодическая проверка. Повторное назначение с тем же id заменяет прежнее.
 * @param {string} id
 * @param {() => unknown} run
 * @param {{ ms: number, delayMs?: number, now?: boolean, skipHidden?: boolean, onVisible?: boolean }} opts
 *   delayMs — отдельный первый запуск; now — первый запуск сразу; skipHidden — не работать в
 *   скрытой вкладке; onVisible — запускать при возврате во вкладку.
 * @returns {() => void} остановить
 */
export function every(
    id,
    run,
    { ms, delayMs, now = false, skipHidden = false, onVisible = false },
) {
    stopEvery(id);
    const job = { ms, run, skipHidden, onVisible, busy: false, lastAt: 0, error: '' };
    periodic.set(id, job);
    job.timer = setInterval(() => void tick(id, job), ms);
    if (delayMs !== undefined) job.delay = setTimeout(() => void tick(id, job), delayMs);
    if (!visibilityBound && typeof document !== 'undefined') {
        visibilityBound = true;
        document.addEventListener('visibilitychange', onVisibility);
    }
    if (now) void tick(id, job);
    return () => {
        if (periodic.get(id) === job) stopEvery(id);
    };
}

export function stopEvery(id) {
    const job = periodic.get(id);
    if (!job) return;
    clearInterval(job.timer);
    clearTimeout(job.delay);
    periodic.delete(id);
}

// ------------------------------------------------------------------------ тяжёлые задачи

/** Зависшая задача не держит очередь дольше этого срока (сама она продолжает работу). */
const SLOT_MS = 120000;
const heavy = [];
let current = null;

async function pump() {
    if (current) return;
    while (heavy.length) {
        current = heavy.shift();
        const { id, run, idle, resolve } = current;
        let slot;
        try {
            if (idle) await waitForUserIdle(idle);
            const work = Promise.resolve(run());
            work.then(
                (value) => resolve({ ok: true, value }),
                (error) => {
                    console.warn(`[background] ${id}:`, error);
                    resolve({ ok: false, error });
                },
            );
            await Promise.race([
                work.catch(() => {}),
                new Promise((r) => (slot = setTimeout(r, SLOT_MS))),
            ]);
        } catch (error) {
            console.warn(`[background] ${id}:`, error);
            resolve({ ok: false, error });
        } finally {
            clearTimeout(slot);
        }
    }
    current = null;
}

/**
 * Поставить тяжёлую задачу в очередь. Ждущая задача с тем же id не повторяется.
 * Ошибка не выбрасывается: { ok:false, error }.
 * @param {string} id
 * @param {() => unknown} run
 * @param {{ delayMs?: number, idle?: { quietMs?: number, maxWaitMs?: number } | null }} [opts]
 *   idle — какой паузы в действиях пользователя ждать; null — не ждать.
 * @returns {Promise<{ ok: boolean, value?: any, error?: any }>}
 */
export function runHeavy(id, run, { delayMs = 0, idle = {} } = {}) {
    const same = heavy.find((j) => j.id === id);
    if (same) return same.promise;
    const job = { id, run, idle };
    job.promise = new Promise((r) => (job.resolve = r));
    const add = () => {
        const waiting = heavy.find((j) => j.id === id);
        if (waiting) {
            waiting.promise.then(job.resolve);
            return;
        }
        heavy.push(job);
        void pump();
    };
    if (delayMs > 0) setTimeout(add, delayMs);
    else add();
    return job.promise;
}

// ------------------------------------------------------------------ вычислительные потоки

/** Поток не запустился или упал — работу можно сделать в основном. */
export class WorkerUnavailable extends Error {}

/**
 * Поток, который помнит состояние между вызовами. Вызовы идут по очереди.
 * @param {URL} url new URL('./x-worker.js', import.meta.url)
 */
export function openWorker(url) {
    let worker = null;
    let failed = null;
    let queue = Promise.resolve();
    let abort = null;
    try {
        if (typeof Worker === 'undefined') throw new Error('потоки не поддерживаются');
        worker = new Worker(url, { type: 'module' });
    } catch (e) {
        failed = new WorkerUnavailable(e?.message || String(e));
    }
    const stop = (why = 'поток остановлен') => {
        worker?.terminate();
        worker = null;
        failed ||= new WorkerUnavailable(why);
        abort?.(failed);
    };
    const send = (msg, { onProgress, timeoutMs, transfer } = {}) =>
        new Promise((resolve, reject) => {
            if (!worker) {
                reject(failed);
                return;
            }
            let timer = null;
            const end = (fn, value) => {
                clearTimeout(timer);
                abort = null;
                if (worker) worker.onmessage = worker.onerror = worker.onmessageerror = null;
                fn(value);
            };
            abort = (e) => end(reject, e);
            worker.onmessage = (e) => {
                const d = e.data || {};
                if (d.type === 'progress') onProgress?.(d);
                else if (d.type === 'error') end(reject, new Error(d.message || 'ошибка в потоке'));
                else end(resolve, d);
            };
            worker.onerror = (e) => {
                e.preventDefault?.();
                stop(e.message || 'поток не запустился');
            };
            worker.onmessageerror = () => stop('ответ потока не прочитан');
            if (timeoutMs) timer = setTimeout(() => stop('поток не ответил вовремя'), timeoutMs);
            try {
                worker.postMessage(msg, transfer || []);
            } catch (e) {
                end(reject, e);
            }
        });
    return {
        get alive() {
            return Boolean(worker);
        },
        call(msg, opts) {
            const result = queue.then(() => send(msg, opts));
            queue = result.catch(() => {});
            return result;
        },
        stop,
    };
}

/** Один вопрос потоку; память потока освобождается сразу после ответа. */
export async function callWorker(url, msg, opts) {
    const w = openWorker(url);
    try {
        return await w.call(msg, opts);
    } finally {
        w.stop();
    }
}

// ---------------------------------------------------------------------- несколько вкладок

/**
 * Выполнить, если этим сейчас не занята другая вкладка.
 * @returns {Promise<{ busy: boolean, value?: any }>}
 */
export async function withTabLock(name, run) {
    if (typeof navigator === 'undefined' || !navigator.locks?.request)
        return { busy: false, value: await run() };
    return navigator.locks.request(`copilot-1co:${name}`, { ifAvailable: true }, async (lock) =>
        lock ? { busy: false, value: await run() } : { busy: true },
    );
}

/** Что сейчас происходит в фоне — для отчёта диагностики. */
export function backgroundSnapshot() {
    return {
        running: current?.id || null,
        waiting: heavy.map((j) => j.id),
        periodic: [...periodic].map(([id, j]) => ({
            id,
            everyMs: j.ms,
            lastAt: j.lastAt || null,
            ...(j.error && { error: j.error }),
        })),
    };
}
