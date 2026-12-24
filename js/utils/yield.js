'use strict';

/**
 * Уступка управления браузеру в длинной работе — единственная в приложении.
 *
 * scheduler.yield и MessageChannel, в отличие от setTimeout, не замедляются в скрытой вкладке
 * (там таймер ждёт до секунды на каждый шаг). Ожидания стоят в очереди: одновременные вызовы
 * не теряют друг друга.
 */

let channel = null;
const waiting = [];

/** @returns {Promise<void>} */
export function yieldToMain() {
    if (typeof globalThis.scheduler?.yield === 'function') return globalThis.scheduler.yield();
    // Node (тесты, замеры): открытый канал не дал бы процессу завершиться.
    if (typeof globalThis.setImmediate === 'function')
        return new Promise((r) => globalThis.setImmediate(r));
    if (typeof MessageChannel === 'function') {
        if (!channel) {
            channel = new MessageChannel();
            channel.port1.onmessage = () => waiting.shift()?.();
        }
        return new Promise((r) => {
            waiting.push(r);
            channel.port2.postMessage(0);
        });
    }
    return new Promise((r) => setTimeout(r, 0));
}

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Длинный цикл: await tick() в начале шага уступает управление раз в ms миллисекунд. */
export function slicer(ms = 10) {
    let t = nowMs();
    return async () => {
        if (nowMs() - t < ms) return;
        await yieldToMain();
        t = nowMs();
    };
}
