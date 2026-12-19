'use strict';

/**
 * Пошаговое выполнение долгих расчётов: функция пишется генератором (yield — место, где можно
 * прерваться), а запускается целиком (тесты, сборка встроенных знаний) или частями по ~10 мс
 * с отдачей управления браузеру между частями (сборка знаний в приложении: ввод и прокрутка не
 * ждут расчёта).
 */

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Выполнить генератор целиком и вернуть его результат. */
export function runSync(gen) {
    let r = gen.next();
    while (!r.done) r = gen.next();
    return r.value;
}

/**
 * Выполнить генератор частями: после ~sliceMs работы — await yieldFn().
 * @param {Generator} gen
 * @param {() => Promise<void>} yieldFn
 */
export async function runSliced(gen, yieldFn, sliceMs = 10) {
    let t = now();
    let r = gen.next();
    while (!r.done) {
        if (now() - t > sliceMs) {
            await yieldFn();
            t = now();
        }
        r = gen.next();
    }
    return r.value;
}
