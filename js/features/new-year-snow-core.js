'use strict';

/**
 * Симуляция и отрисовка падающего снега — общая для двух путей:
 *  - Web Worker с OffscreenCanvas (основной путь: кадры снега не занимают главный поток);
 *  - главный поток (запасной путь, если OffscreenCanvas/воркеры недоступны).
 * Модуль не обращается к DOM, поэтому работает и в воркере.
 */

/**
 * Количество снежинок по площади экрана (плотность ≈ 1 на 14 000 px², максимум 140).
 * @param {number} w
 * @param {number} h
 */
export function snowflakeCountFor(w, h) {
    if (!(w > 0) || !(h > 0)) return 0;
    return Math.max(24, Math.min(140, Math.round((w * h) / 14000)));
}

/** Поле снежинок: состояние + шаг симуляции с отрисовкой в 2D-контекст. */
export function createSnowField() {
    let flakes = [];
    let w = 0;
    let h = 0;
    let last = 0;
    let windPhase = Math.random() * Math.PI * 2;

    const spawn = (atTop) => {
        const depth = Math.random(); // 0 — далеко, 1 — близко
        return {
            x: Math.random() * w,
            y: atTop ? -10 - Math.random() * h * 0.2 : Math.random() * h,
            r: 0.8 + depth * 2.6,
            vy: 14 + depth * 46,
            sway: 6 + Math.random() * 18,
            phase: Math.random() * Math.PI * 2,
            freq: 0.4 + Math.random() * 0.9,
            alpha: 0.35 + depth * 0.55,
        };
    };

    return {
        /** Новый размер области (CSS-пиксели); число снежинок — по площади. */
        resize(width, height) {
            w = width;
            h = height;
            const target = snowflakeCountFor(w, h);
            if (flakes.length > target) flakes.length = target;
            while (flakes.length < target) flakes.push(spawn(false));
        },
        /** Сбросить отсчёт времени (после паузы снег не «прыгает»). */
        resetClock() {
            last = 0;
        },
        clear(ctx) {
            ctx.clearRect(0, 0, w, h);
        },
        /**
         * Шаг симуляции и кадр.
         * @param {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D} ctx
         * @param {number} now — время кадра, мс
         * @param {boolean} dark — тёмная тема
         */
        frame(ctx, now, dark) {
            const dt = Math.min(0.05, last ? (now - last) / 1000 : 0.016);
            last = now;
            windPhase += dt * 0.15;
            const wind = Math.sin(windPhase) * 12;
            ctx.clearRect(0, 0, w, h);
            ctx.fillStyle = dark ? '#ffffff' : '#dbe7ff';
            for (const f of flakes) {
                f.phase += dt * f.freq;
                f.y += f.vy * dt;
                f.x += (wind * (f.r / 3) + Math.cos(f.phase) * f.sway * 0.6) * dt;
                if (f.y > h + 8) Object.assign(f, spawn(true));
                if (f.x > w + 8) f.x = -8;
                else if (f.x < -8) f.x = w + 8;
                ctx.globalAlpha = dark ? f.alpha : Math.min(1, f.alpha + 0.25);
                ctx.beginPath();
                ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
                ctx.fill();
                if (!dark) {
                    // На светлом фоне снежинке нужен лёгкий контур, иначе она не видна.
                    ctx.globalAlpha *= 0.35;
                    ctx.strokeStyle = '#7c93c3';
                    ctx.lineWidth = 0.6;
                    ctx.stroke();
                }
            }
            ctx.globalAlpha = 1;
        },
        get count() {
            return flakes.length;
        },
    };
}
