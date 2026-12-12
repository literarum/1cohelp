'use strict';

/**
 * Симуляция и отрисовка падающего снега — общая для двух путей:
 *  - Web Worker с OffscreenCanvas (основной путь: кадры снега не занимают главный поток);
 *  - главный поток (запасной путь, если OffscreenCanvas/воркеры недоступны).
 * Модуль не обращается к DOM, поэтому работает и в воркере.
 */

/**
 * Количество снежинок по площади экрана.
 * Тёмная тема: ≈ 1 на 14 000 px², от 24 до 140.
 * Светлая: на белом фоне снежинка заметна хуже, поэтому её вдвое плотнее (≈ 1 на 7 000 px², от 48 до 280).
 * @param {number} w
 * @param {number} h
 * @param {boolean} [dark=true]
 */
export function snowflakeCountFor(w, h, dark = true) {
    if (!(w > 0) || !(h > 0)) return 0;
    if (dark) return Math.max(24, Math.min(140, Math.round((w * h) / 14000)));
    return Math.max(48, Math.min(280, Math.round((w * h) / 7000)));
}

/** Потолок частоты кадров снега: обычный режим и режим без аппаратного ускорения графики. */
export const SNOW_MAX_FPS = 60;
export const SNOW_MAX_FPS_SOFTWARE = 30;

/**
 * Ограничитель частоты кадров. rAF идёт с частотой монитора (120/144 Гц — вдвое чаще нужного),
 * а без GPU каждый кадр полноэкранного холста композитор собирает на процессоре.
 * Симуляция считается по времени (dt), так что скорость снега от частоты кадров не зависит.
 * Порог — 3/4 интервала: на 60 Гц при потолке 60 рисуется каждый кадр, при 30 — каждый второй.
 * @param {number} maxFps
 */
export function createFramePacer(maxFps = SNOW_MAX_FPS) {
    let minGap = 750 / Math.max(1, maxFps);
    let lastDraw = -Infinity;
    return {
        /** @param {number} now */
        shouldDraw(now) {
            if (now - lastDraw < minGap) return false;
            lastDraw = now;
            return true;
        },
        /** @param {number} fps */
        setMaxFps(fps) {
            minGap = 750 / Math.max(1, fps);
        },
        reset() {
            lastDraw = -Infinity;
        },
    };
}

/** Поле снежинок: состояние + шаг симуляции с отрисовкой в 2D-контекст. */
export function createSnowField() {
    let flakes = [];
    let w = 0;
    let h = 0;
    let last = 0;
    let windPhase = Math.random() * Math.PI * 2;
    let dark = true;
    const fit = () => {
        const target = snowflakeCountFor(w, h, dark);
        if (flakes.length > target) flakes.length = target;
        while (flakes.length < target) flakes.push(spawn(false));
    };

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
            fit();
        },
        /** Тема меняет плотность снега (в светлой — вдвое больше снежинок). */
        setDark(value) {
            if (dark === !!value) return;
            dark = !!value;
            fit();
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
        frame(ctx, now, isDark) {
            if (isDark !== undefined && !!isDark !== dark) this.setDark(isDark);
            const dt = Math.min(0.05, last ? (now - last) / 1000 : 0.016);
            last = now;
            windPhase += dt * 0.15;
            const wind = Math.sin(windPhase) * 12;
            ctx.clearRect(0, 0, w, h);
            ctx.fillStyle = dark ? '#ffffff' : '#c7d6f5';
            for (const f of flakes) {
                f.phase += dt * f.freq;
                f.y += f.vy * dt;
                f.x += (wind * (f.r / 3) + Math.cos(f.phase) * f.sway * 0.6) * dt;
                if (f.y > h + 8) Object.assign(f, spawn(true));
                if (f.x > w + 8) f.x = -8;
                else if (f.x < -8) f.x = w + 8;
                ctx.globalAlpha = dark ? f.alpha : Math.min(1, f.alpha + 0.3);
                ctx.beginPath();
                // На светлом фоне мелкие снежинки теряются — рисуем их чуть крупнее.
                ctx.arc(f.x, f.y, dark ? f.r : f.r * 1.25 + 0.3, 0, Math.PI * 2);
                ctx.fill();
                if (!dark) {
                    // На светлом фоне снежинке нужен лёгкий контур, иначе она не видна.
                    ctx.globalAlpha *= 0.55;
                    ctx.strokeStyle = '#5d7bb8';
                    ctx.lineWidth = 0.7;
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
