'use strict';

/**
 * Оверлей загрузки «Сверхновая» — стиль по умолчанию (Canvas 2D, без библиотек).
 *
 * Сцена всегда тёмная и светится аддитивно ('lighter'): чем больше слоёв накладывается, тем ярче.
 * Слои снизу вверх:
 *   1. Туманность: процедурные облака палитры, отрисованные один раз и медленно вращающиеся
 *      с «дыханием» масштаба; глубокое звёздное поле.
 *   2. Гиперпространство: 3D-звёзды летят на камеру, оставляя световые штрихи; скорость растёт
 *      с прогрессом загрузки, а в финале переходит в «варп».
 *   3. Лучи света (god rays): два веера — широкие цветные и тонкие белые, вращаются навстречу.
 *   4. Аккреционный вихрь: тысячи частиц на наклонённом диске падают по спирали к ядру
 *      (ω ∝ r^-1.5, фаза считается аналитически), доплеровская яркость приближающейся стороны,
 *      цвет — от раскалённого белого у ядра к маджента на краю.
 *   5. Релятивистские джеты вдоль оси диска с бегущими сгустками.
 *   6. Пульсирующие кольца света и электрические дуги, вырывающиеся из ядра.
 *   7. Ядро: многослойное свечение, анаморфный блик во всю ширину, дифракционные лучи,
 *      «призраки» линзы.
 * Финал: вихрь засасывается в ядро → ослепительная вспышка на весь экран → три ударные волны
 * с хроматической аберрацией → тысячи раскалённых обломков со шлейфами → варп звёзд → затухание.
 *
 * Производительность: свечение — заранее отрисованные спрайты (без shadowBlur и ctx.filter),
 * штрихи рисуются пачками по цвету (десятки обводок вместо тысяч), всё считается аналитически
 * от времени (кадр детерминирован, не зависит от частоты кадров), бюджет частиц — по экрану
 * и числу ядер, адаптивное снижение качества при медленных кадрах. При «уменьшении движения» —
 * один статичный светящийся кадр.
 */

import { readOverlaySettings, readAccentHex, accentPalette } from './overlay-settings.js';
import {
    COSMIC_PALETTE_DARK,
    createRng,
    exitPhases,
    easeOutCubic,
    easeInOutSine,
    SPHERE_EXIT_MS,
    FADE_EXIT_MS,
} from './sphere-renderer.js';

export const NOVA_EXIT_MS = SPHERE_EXIT_MS;

const TAU = Math.PI * 2;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const frac = (x) => x - Math.floor(x);
const smooth = (x) => {
    const v = clamp01(x);
    return v * v * (3 - 2 * v);
};

/** Наклон диска к лучу зрения и параметры вихря (в единицах unit). */
const DISK_INCLINATION = 1.18;
const R_MIN = 0.34;
const R_MAX = 3.9;
const OMEGA_K = 1.5;
const INFLOW = 0.065;
/** Потолок пикселей буфера холста (≈ 1440×900 при DPR 1). */
const MAX_BACKING_PX = 1_300_000;
/** Нижняя граница адаптивного масштаба разрешения. */
const MIN_RENDER_SCALE = 0.42;

/** Бюджет частиц под экран и устройство. */
export function novaBudget({ width, height, cores, reduced }) {
    const area = Math.max(1, width * height);
    let k = Math.min(1.15, Math.sqrt(area / (1440 * 900)));
    if (cores && cores <= 4) k *= 0.7;
    if (reduced) k *= 0.6;
    k = Math.max(0.4, k);
    return {
        vortex: Math.round(3600 * k),
        stars: Math.round(620 * k),
        debris: Math.round(1500 * k),
        knots: 14,
        rays: 16,
    };
}

/**
 * Положение частицы вихря в момент t (аналитически): радиус падает от R_MAX к R_MIN за цикл,
 * угол — интеграл ω(r) = K·r^-1.5 по пути, поэтому орбита непрерывна внутри цикла.
 * @returns {{r:number, theta:number, a:number}} a — доля цикла 0..1 (0 — у края, 1 — у ядра)
 */
export function vortexState(p, t) {
    const cyc = p.a0 + t * INFLOW * p.v;
    const a = frac(cyc);
    const n = Math.floor(cyc);
    const D = R_MAX - R_MIN;
    const r = R_MIN + D * (1 - a);
    const phi = ((OMEGA_K / (INFLOW * p.v)) * 2 * (r ** -0.5 - R_MAX ** -0.5)) / D;
    return { r, theta: p.theta0 + phi + n * 2.399, a };
}

function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const rgba = (hex, a) => {
    const [r, g, b] = hexToRgb(hex);
    return `rgba(${r},${g},${b},${a})`;
};

function mkCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
}

function glowSprite(color, size, hot) {
    const s = mkCanvas(size, size);
    const c = s.getContext('2d');
    if (!c) return s;
    const h = size / 2;
    const g = c.createRadialGradient(h, h, 0, h, h, h);
    g.addColorStop(0, hot ? 'rgba(255,255,255,1)' : rgba(color, 1));
    g.addColorStop(0.08, hot ? 'rgba(255,255,255,0.9)' : rgba(color, 0.9));
    g.addColorStop(0.22, rgba(color, 0.5));
    g.addColorStop(0.5, rgba(color, 0.14));
    g.addColorStop(1, rgba(color, 0));
    c.fillStyle = g;
    c.fillRect(0, 0, size, size);
    return s;
}

/** Луч: клин от точки (слева) к широкому концу (справа), яркий у основания. */
function raySprite(color, white) {
    const W = 512;
    const H = 64;
    const s = mkCanvas(W, H);
    const c = s.getContext('2d');
    if (!c) return s;
    const g = c.createLinearGradient(0, 0, W, 0);
    g.addColorStop(0, white ? 'rgba(255,255,255,0.95)' : rgba(color, 0.9));
    g.addColorStop(0.18, rgba(color, 0.55));
    g.addColorStop(0.55, rgba(color, 0.16));
    g.addColorStop(1, rgba(color, 0));
    c.fillStyle = g;
    c.beginPath();
    c.moveTo(0, H / 2 - 1);
    c.lineTo(W, 0);
    c.lineTo(W, H);
    c.lineTo(0, H / 2 + 1);
    c.closePath();
    c.fill();
    const v = c.createLinearGradient(0, 0, 0, H);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(0.5, 'rgba(0,0,0,1)');
    v.addColorStop(1, 'rgba(0,0,0,0)');
    c.globalCompositeOperation = 'destination-in';
    c.fillStyle = v;
    c.fillRect(0, 0, W, H);
    return s;
}

/** Анаморфный блик: тонкая горизонтальная полоса, белая в центре. */
function streakSprite(color) {
    const s = mkCanvas(512, 24);
    const c = s.getContext('2d');
    if (!c) return s;
    const g = c.createLinearGradient(0, 0, 512, 0);
    g.addColorStop(0, rgba(color, 0));
    g.addColorStop(0.35, rgba(color, 0.35));
    g.addColorStop(0.5, 'rgba(255,255,255,1)');
    g.addColorStop(0.65, rgba(color, 0.35));
    g.addColorStop(1, rgba(color, 0));
    c.fillStyle = g;
    c.fillRect(0, 0, 512, 24);
    const v = c.createLinearGradient(0, 0, 0, 24);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(0.5, 'rgba(0,0,0,1)');
    v.addColorStop(1, 'rgba(0,0,0,0)');
    c.globalCompositeOperation = 'destination-in';
    c.fillStyle = v;
    c.fillRect(0, 0, 512, 24);
    return s;
}

/** Светящееся тело диска: кольцо с горячей внутренней кромкой (рисуется сжатым по наклону). */
function diskSprite(pal) {
    const S = 512;
    const s = mkCanvas(S, S);
    const c = s.getContext('2d');
    if (!c) return s;
    const h = S / 2;
    const inner = R_MIN / R_MAX;
    const g = c.createRadialGradient(h, h, 0, h, h, h);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(inner * 0.8, 'rgba(0,0,0,0)');
    g.addColorStop(inner, 'rgba(255,255,255,0.95)');
    g.addColorStop(inner + 0.06, rgba(pal[2], 0.75));
    g.addColorStop(0.32, rgba(pal[4], 0.42));
    g.addColorStop(0.55, rgba(pal[7], 0.2));
    g.addColorStop(0.8, rgba(pal[10], 0.07));
    g.addColorStop(1, rgba(pal[10], 0));
    c.fillStyle = g;
    c.fillRect(0, 0, S, S);
    // Спиральные рукава — светлые полосы поверх кольца.
    c.globalCompositeOperation = 'lighter';
    c.lineCap = 'round';
    for (let arm = 0; arm < 2; arm++) {
        for (let k = 0; k < 140; k++) {
            const u = k / 140;
            const r = (inner + (1 - inner) * u) * h;
            const a = arm * Math.PI + Math.log(r / (inner * h)) * 2.2;
            c.globalAlpha = 0.16 * (1 - u) ** 1.2;
            c.fillStyle = k % 3 ? rgba(pal[5], 1) : 'rgba(255,255,255,1)';
            const w = 6 + 26 * u;
            c.beginPath();
            c.arc(h + Math.cos(a) * r, h + Math.sin(a) * r, w, 0, TAU);
            c.fill();
        }
    }
    c.globalAlpha = 1;
    return s;
}

export function createNovaRenderer(canvas) {
    const ctx = canvas.getContext('2d');
    let frame = null;
    let exitTimer = null;
    let exitResolve = null;
    let exitPromise = null;
    let width = 0;
    let height = 0;
    let dpr = 1;
    let unit = 0;
    let started = 0;
    let exitStarted = null;
    let reduced = false;
    let settings = readOverlaySettings();
    let progress = 0;
    let energy = 0.35;
    let quality = 1;
    let renderScale = 1;
    let slowFrames = 0;
    let lastFrameAt = 0;
    let frameEma = 16;
    let skip = false;

    let pal = COSMIC_PALETTE_DARK;
    let glows = [];
    let white = null;
    let rays = [];
    let whiteRay = null;
    let streak = null;
    let diskImg = null;
    let bg = null;
    let bgSize = 0;

    let vortex = [];
    let stars = [];
    let debris = [];
    let knots = [];
    let rayDefs = [];

    const exitDuration = () =>
        reduced ? 400 : settings.finale === 'fade' ? FADE_EXIT_MS : NOVA_EXIT_MS;

    function pickPalette() {
        if (settings.palette === 'accent') {
            const hex = readAccentHex();
            if (hex) return accentPalette(hex, 'dark');
        }
        return COSMIC_PALETTE_DARK;
    }

    // ------------------------------------------------------------------ подготовка
    function buildSprites() {
        pal = pickPalette();
        glows = pal.map((c) => glowSprite(c, 96, false));
        white = glowSprite('#c7d2fe', 128, true);
        rays = [pal[2], pal[4], pal[6], pal[9]].map((c) => raySprite(c, false));
        whiteRay = raySprite('#e0e7ff', true);
        streak = streakSprite(pal[1]);
        diskImg = diskSprite(pal);
    }

    /** Туманность и звёздная пыль — квадрат по диагонали экрана, чтобы его можно было вращать. */
    function buildBackground() {
        bgSize = Math.ceil(Math.hypot(width, height) * 1.12);
        const q = Math.min(1, 1400 / bgSize);
        bg = mkCanvas(bgSize * q, bgSize * q);
        const b = bg.getContext('2d');
        if (!b) return;
        b.setTransform(q, 0, 0, q, 0, 0);
        const rng = createRng(0x5eed);
        const h = bgSize / 2;
        b.globalCompositeOperation = 'lighter';
        // Облака туманности: две закрученные ленты вокруг центра.
        for (let i = 0; i < 70; i++) {
            const arm = i % 2 ? 0 : Math.PI;
            const d = rng() ** 0.8;
            const ang = arm + d * 3.4 + (rng() - 0.5) * 1.1;
            const dist = d * bgSize * 0.42;
            const x = h + Math.cos(ang) * dist;
            const y = h + Math.sin(ang) * dist * 0.7;
            const r = unit * (1.2 + rng() * 3.6) * (1 - d * 0.35);
            const col =
                pal[
                    Math.min(
                        pal.length - 1,
                        Math.floor((0.25 + d * 0.75) * pal.length * rng() + d * 6),
                    )
                ];
            const a = 0.03 + rng() * 0.06 * (1 - d * 0.5);
            const g = b.createRadialGradient(x, y, 0, x, y, r);
            g.addColorStop(0, rgba(col, a));
            g.addColorStop(0.45, rgba(col, a * 0.5));
            g.addColorStop(1, rgba(col, 0));
            b.fillStyle = g;
            b.fillRect(x - r, y - r, r * 2, r * 2);
        }
        // Звёздная пыль.
        const n = Math.round(900 * Math.min(1.4, bgSize / 1700));
        for (let i = 0; i < n; i++) {
            const x = rng() * bgSize;
            const y = rng() * bgSize;
            const s = rng() < 0.93 ? 0.7 + rng() * 0.7 : 1.4 + rng() * 1.2;
            b.fillStyle =
                rng() < 0.75
                    ? `rgba(226,232,255,${0.18 + rng() * 0.6})`
                    : rgba(pal[Math.floor(rng() * pal.length)], 0.35 + rng() * 0.45);
            b.fillRect(x, y, s, s);
        }
        // Яркие звёзды с крестом.
        for (let i = 0; i < 22; i++) {
            const x = rng() * bgSize;
            const y = rng() * bgSize;
            const s = 1.6 + rng() * 2.4;
            b.globalAlpha = 0.85;
            b.drawImage(
                glows[Math.floor(rng() * glows.length)],
                x - s * 5,
                y - s * 5,
                s * 10,
                s * 10,
            );
            b.globalAlpha = 0.45;
            b.fillStyle = 'rgba(255,255,255,0.7)';
            b.fillRect(x - s * 8, y - 0.5, s * 16, 1);
            b.fillRect(x - 0.5, y - s * 8, 1, s * 16);
        }
        b.globalAlpha = 1;
    }

    function buildScene() {
        const rng = createRng(0x0a0a);
        const budget = novaBudget({
            width,
            height,
            cores: typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 8,
            reduced,
        });
        vortex = Array.from({ length: budget.vortex }, () => {
            const arm = rng() < 0.62;
            return {
                a0: rng(),
                v: 0.75 + rng() * 0.5,
                theta0: arm ? (rng() < 0.5 ? 0 : Math.PI) + (rng() - 0.5) * 0.7 : rng() * TAU,
                h: (rng() - 0.5) * 0.1,
                s: 0.7 + rng() ** 2 * 1.6,
                hot: rng() < 0.06,
                j: rng(),
            };
        });
        stars = Array.from({ length: budget.stars }, () => {
            const a = rng() * TAU;
            const d = 0.08 + rng() ** 0.7 * 1.4;
            return {
                x: Math.cos(a) * d,
                y: Math.sin(a) * d,
                z0: rng(),
                c: rng() < 0.8 ? -1 : Math.floor(rng() * 12),
                s: 0.6 + rng() * 1.2,
            };
        });
        debris = Array.from({ length: budget.debris }, () => {
            const a = rng() * TAU;
            const up = rng() * 2 - 1;
            const flat = Math.sqrt(1 - up * up);
            return {
                dx: Math.cos(a) * flat,
                dy: Math.sin(a) * flat * 0.62 + up * 0.38,
                v: 4 + rng() ** 1.4 * 16,
                k: 1.2 + rng() * 2.4,
                c: Math.floor(rng() * 12),
                s: 0.8 + rng() ** 2 * 2.6,
                life: 0.55 + rng() * 0.45,
            };
        });
        knots = Array.from({ length: budget.knots }, (_, i) => ({
            side: i % 2 ? 1 : -1,
            ph: rng(),
            sp: 0.35 + rng() * 0.35,
            s: 0.25 + rng() * 0.3,
            c: Math.floor(rng() * 5),
        }));
        rayDefs = Array.from({ length: budget.rays }, (_, i) => ({
            a: (i / budget.rays) * TAU + (rng() - 0.5) * 0.25,
            len: 3.2 + rng() * 3.6,
            w: 0.5 + rng() * 1.1,
            sp: (i % 2 ? 1 : -1) * (0.04 + rng() * 0.05),
            ph: rng() * TAU,
            spr: i % rays.length,
        }));
        buildBackground();
    }

    /**
     * Внутреннее разрешение холста. Сцена — мягкий свет, поэтому её можно считать в меньшем
     * разрешении почти без потери вида: потолок по числу пикселей и адаптивное снижение,
     * если кадры не успевают (программная растеризация без GPU, слабые ноутбуки, VDI).
     */
    function applyBacking() {
        const px = Math.max(1, width * height * dpr * dpr);
        const k = Math.min(renderScale, Math.sqrt(MAX_BACKING_PX / px), 1);
        const s = dpr * k;
        canvas.width = Math.max(1, Math.round(width * s));
        canvas.height = Math.max(1, Math.round(height * s));
        ctx?.setTransform(s, 0, 0, s, 0, 0);
    }

    function resize() {
        width = canvas.clientWidth || window.innerWidth;
        height = canvas.clientHeight || window.innerHeight;
        dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        applyBacking();
        unit = Math.min(width * 0.12, height * 0.14, 130);
        if (api.isRunning) {
            buildScene();
            if (reduced) draw(performance.now());
        }
    }

    // ------------------------------------------------------------------ рисование
    function spr(img, x, y, size, alpha) {
        if (alpha <= 0.01 || size <= 0.1 || !img) return;
        ctx.globalAlpha = Math.min(1, alpha);
        ctx.drawImage(img, x - size / 2, y - size / 2, size, size);
    }

    function drawNebula(cx, cy, t, alpha, flare) {
        if (!bg || alpha <= 0) return;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(t * 0.012);
        const sc = 1 + Math.sin(t * 0.21) * 0.025 + flare * 0.25;
        ctx.scale(sc, sc);
        ctx.globalAlpha = Math.min(1, alpha);
        ctx.drawImage(bg, -bgSize / 2, -bgSize / 2, bgSize, bgSize);
        ctx.restore();
    }

    /** Звёзды летят на камеру: z ∈ (0,1], проекция x/z. Длина штриха — от скорости. */
    function drawStars(cx, cy, travel, speed, alpha) {
        if (alpha <= 0) return;
        const f = Math.max(width, height) * 0.16;
        const dz = Math.min(0.5, 0.006 + speed * 0.06);
        const n = Math.floor(stars.length * quality);
        const buckets = [new Path2D(), new Path2D(), new Path2D(), new Path2D()];
        const colored = [];
        for (let i = 0; i < n; i++) {
            const s = stars[i];
            const z = 0.03 + frac(s.z0 - travel) * 0.97;
            const zb = Math.min(1, z + dz);
            const x1 = cx + (s.x / z) * f;
            const y1 = cy + (s.y / z) * f;
            if (x1 < -50 || x1 > width + 50 || y1 < -50 || y1 > height + 50) continue;
            const x0 = cx + (s.x / zb) * f;
            const y0 = cy + (s.y / zb) * f;
            const near = (1 - z) ** 2;
            const fadeIn = smooth((1 - z) / 0.25);
            const level = Math.min(3, Math.floor(near * 4 * fadeIn));
            if (s.c >= 0 && level >= 2) colored.push([x0, y0, x1, y1, s.c]);
            const p = buckets[level];
            p.moveTo(x0, y0);
            p.lineTo(x1 + 0.01, y1);
        }
        ctx.lineCap = 'round';
        const alphas = [0.18, 0.38, 0.65, 0.95];
        for (let l = 0; l < 4; l++) {
            ctx.globalAlpha = alpha * alphas[l];
            ctx.strokeStyle = 'rgba(226,232,255,1)';
            ctx.lineWidth = 0.6 + l * 0.55;
            ctx.stroke(buckets[l]);
        }
        ctx.lineWidth = 2.2;
        for (const [x0, y0, x1, y1, c] of colored) {
            ctx.globalAlpha = alpha * 0.8;
            ctx.strokeStyle = pal[c];
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            ctx.stroke();
        }
    }

    function drawRays(cx, cy, t, k, alpha, roll) {
        if (alpha <= 0) return;
        for (const r of rayDefs) {
            const a = r.a + t * r.sp + roll;
            const pulse = 0.65 + 0.35 * Math.sin(t * 0.9 + r.ph);
            const len = unit * r.len * k * (0.8 + 0.2 * pulse);
            const w = unit * r.w * (0.9 + 0.4 * pulse);
            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(a);
            ctx.globalAlpha = Math.min(1, alpha * 0.26 * pulse);
            ctx.drawImage(rays[r.spr], 0, -w / 2, len, w);
            ctx.restore();
        }
        // Тонкие белые лучи — вращаются в обратную сторону.
        for (let i = 0; i < 8; i++) {
            const a = (i / 8) * TAU - t * 0.06 + 0.2;
            const pulse = 0.5 + 0.5 * Math.sin(t * 1.7 + i * 1.3);
            const len = unit * (2.4 + 2.2 * pulse) * k;
            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(a);
            ctx.globalAlpha = Math.min(1, alpha * (0.12 + 0.22 * pulse));
            ctx.drawImage(whiteRay, 0, -unit * 0.09, len, unit * 0.18);
            ctx.restore();
        }
    }

    /** Аккреционный вихрь. Возвращает яркие частицы для спрайтов. */
    function drawVortex(cx, cy, t, roll, shrink, spinBoost, alpha) {
        if (alpha <= 0) return;
        const ci = Math.cos(DISK_INCLINATION);
        if (diskImg) {
            const D = R_MAX * unit * shrink * 2;
            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(roll);
            ctx.scale(1, ci);
            ctx.rotate(t * 0.22 + spinBoost);
            ctx.globalAlpha = Math.min(1, alpha * 0.85);
            ctx.drawImage(diskImg, -D / 2, -D / 2, D, D);
            ctx.restore();
        }
        const cr = Math.cos(roll);
        const sr = Math.sin(roll);
        const trail = 0.09;
        const n = Math.floor(vortex.length * quality);
        const levels = 3;
        const paths = Array.from({ length: pal.length * levels }, () => null);
        const hot = [];
        const proj = (r, th, hh) => {
            const x = r * Math.cos(th);
            const y = r * Math.sin(th) * ci + hh;
            return [cx + (x * cr - y * sr) * unit, cy + (x * sr + y * cr) * unit];
        };
        for (let i = 0; i < n; i++) {
            const p = vortex[i];
            const s1 = vortexState(p, t);
            const s0 = vortexState(p, t - trail);
            if (s0.a > s1.a) continue; // разрыв цикла — пропускаем кадр-переход
            const env = smooth(s1.a / 0.16) * smooth((1 - s1.a) / 0.06);
            if (env <= 0.02) continue;
            const r1 = s1.r * shrink;
            const r0 = s0.r * shrink;
            const th1 = s1.theta + spinBoost;
            const th0 = s0.theta + spinBoost * 0.86;
            const hh = p.h * (0.4 + s1.r * 0.3);
            const [x1, y1] = proj(r1, th1, hh);
            const [x0, y0] = proj(r0, th0, hh);
            // Доплер: сторона, летящая на зрителя, ярче.
            const dop = 0.72 + 0.28 * Math.cos(th1 - 0.4);
            const heat = 1 - (s1.r - R_MIN) / (R_MAX - R_MIN);
            const b = env * dop * (0.55 + 0.45 * heat);
            const level = Math.min(levels - 1, Math.floor(b * levels));
            const col = Math.min(
                pal.length - 1,
                Math.max(0, Math.floor((1 - heat) * pal.length + (p.j - 0.5) * 2)),
            );
            const key = col * levels + level;
            const path = paths[key] || (paths[key] = new Path2D());
            path.moveTo(x0, y0);
            path.lineTo(x1 + 0.01, y1);
            if (p.hot && b > 0.35) hot.push([x1, y1, p.s, b, col]);
        }
        ctx.lineCap = 'round';
        const la = [0.45, 0.75, 1];
        const lw = [1, 1.6, 2.3];
        for (let key = 0; key < paths.length; key++) {
            const path = paths[key];
            if (!path) continue;
            const col = Math.floor(key / levels);
            const level = key % levels;
            ctx.globalAlpha = Math.min(1, alpha * la[level]);
            ctx.strokeStyle = pal[col];
            ctx.lineWidth = lw[level];
            ctx.stroke(path);
        }
        // Белая сердцевина ярких штрихов внутренней части.
        for (const [x, y, s, b, col] of hot) {
            spr(glows[col], x, y, unit * 0.16 * s, alpha * b);
            spr(white, x, y, unit * 0.05 * s, alpha * b * 0.9);
        }
    }

    function drawJets(cx, cy, t, roll, k, alpha) {
        if (alpha <= 0) return;
        const ax = roll - Math.PI / 2;
        for (const side of [-1, 1]) {
            const a = ax + (side < 0 ? Math.PI : 0);
            const len = unit * 5.2 * k * (0.9 + 0.1 * Math.sin(t * 2.3 + side));
            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(a);
            ctx.globalAlpha = Math.min(1, alpha * 0.55);
            ctx.drawImage(rays[0], 0, -unit * 0.22, len, unit * 0.44);
            ctx.globalAlpha = Math.min(1, alpha * 0.8);
            ctx.drawImage(whiteRay, 0, -unit * 0.05, len * 0.8, unit * 0.1);
            ctx.restore();
        }
        const dx = Math.cos(ax);
        const dy = Math.sin(ax);
        for (const kn of knots) {
            const u = frac(kn.ph + t * kn.sp);
            const d = unit * (0.4 + u * 4.6) * k * kn.side;
            const fade = smooth(u / 0.1) * (1 - u) ** 1.5;
            spr(glows[kn.c], cx + dx * d, cy + dy * d, unit * kn.s * (1 + u), alpha * fade);
        }
    }

    function drawPulses(cx, cy, t, k, alpha) {
        if (alpha <= 0) return;
        const period = 2.4;
        ctx.lineCap = 'butt';
        for (let j = 0; j < 2; j++) {
            const age = frac(t / period + j * 0.5);
            const R = unit * (0.5 + age * 6.5) * k;
            const fade = (1 - age) ** 2 * smooth(age / 0.05);
            for (const [col, w, al] of [
                [pal[8], 7, 0.12],
                [pal[3], 3, 0.25],
                ['#ffffff', 1.2, 0.45],
            ]) {
                ctx.globalAlpha = Math.min(1, alpha * fade * al);
                ctx.strokeStyle = col;
                ctx.lineWidth = w * (1 + (1 - age));
                ctx.beginPath();
                ctx.ellipse(cx, cy, R, R * Math.cos(DISK_INCLINATION) * 1.4, 0, 0, TAU);
                ctx.stroke();
            }
        }
    }

    /** Электрические дуги: детерминированное расписание слотов по 0,5 с, мерцание 70 мс. */
    function drawArcs(cx, cy, t, k, alpha) {
        if (alpha <= 0) return;
        const slot = Math.floor(t / 0.5);
        for (let s = slot - 1; s <= slot; s++) {
            const rng = createRng(0xa5c0 + s * 7919);
            if (rng() > 0.7) continue;
            const local = t - s * 0.5;
            const env = smooth(local / 0.06) * (1 - smooth((local - 0.18) / 0.3));
            if (env <= 0.02) continue;
            const flick = createRng(0xf11c + Math.floor(t / 0.07) * 31 + s);
            const a = rng() * TAU;
            const len = unit * (1.6 + rng() * 2.2) * k;
            const col = pal[[1, 2, 5, 7][Math.floor(rng() * 4)]];
            const pts = [];
            const segs = 12;
            for (let i = 0; i <= segs; i++) {
                const u = i / segs;
                const jit = (flick() - 0.5) * unit * 0.32 * Math.sin(u * Math.PI);
                const d = unit * 0.25 + u * len;
                pts.push([
                    cx + Math.cos(a) * d - Math.sin(a) * jit,
                    cy + Math.sin(a) * d + Math.cos(a) * jit,
                ]);
            }
            for (const [w, al, c] of [
                [6, 0.16, col],
                [2.4, 0.5, col],
                [1, 0.95, '#ffffff'],
            ]) {
                ctx.globalAlpha = Math.min(1, alpha * env * al);
                ctx.strokeStyle = c;
                ctx.lineWidth = w;
                ctx.beginPath();
                pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
                ctx.stroke();
            }
            const [ex, ey] = pts[pts.length - 1];
            spr(glows[2], ex, ey, unit * 0.5, alpha * env);
        }
    }

    function drawCore(cx, cy, t, power, alpha) {
        if (alpha <= 0) return;
        const pulse = 1 + Math.sin(t * 2.1) * 0.06 + Math.sin(t * 5.3) * 0.025;
        const p = power * pulse;
        spr(glows[6], cx, cy, unit * 10 * p, alpha * 0.32);
        spr(glows[3], cx, cy, unit * 6 * p, alpha * 0.45);
        spr(glows[1], cx, cy, unit * 3.4 * p, alpha * 0.7);
        spr(glows[2], cx, cy, unit * 1.8 * p, alpha * 0.7);
        spr(white, cx, cy, unit * 1.15 * p, alpha);
        spr(white, cx, cy, unit * 0.7 * p, alpha);
        // Анаморфный блик во всю ширину.
        const sw = Math.max(width * 1.05, unit * 12) * Math.min(1.4, 0.6 + 0.4 * p);
        ctx.globalAlpha = Math.min(1, alpha * 0.85);
        ctx.drawImage(streak, cx - sw / 2, cy - unit * 0.07 * p, sw, unit * 0.14 * p);
        ctx.globalAlpha = Math.min(1, alpha * 0.35);
        ctx.drawImage(streak, cx - sw * 0.35, cy - unit * 0.22 * p, sw * 0.7, unit * 0.44 * p);
        // Дифракционные лучи.
        const rot = t * 0.05;
        for (let i = 0; i < 6; i++) {
            const a = rot + (i / 6) * TAU;
            const len = unit * (i % 2 ? 1.6 : 2.6) * p;
            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(a);
            ctx.globalAlpha = Math.min(1, alpha * 0.7);
            ctx.drawImage(whiteRay, 0, -unit * 0.035, len, unit * 0.07);
            ctx.restore();
        }
    }

    /** «Призраки» линзы вдоль оси, проходящей через ядро. */
    function drawFlares(cx, cy, t, alpha) {
        if (alpha <= 0) return;
        const ang = -0.55 + Math.sin(t * 0.17) * 0.25;
        const dx = Math.cos(ang);
        const dy = Math.sin(ang);
        const ghosts = [
            [-2.9, 0.9, 4, 0.12],
            [-1.6, 0.35, 2, 0.22],
            [1.1, 0.22, 9, 0.3],
            [2.0, 0.6, 5, 0.14],
            [3.4, 1.3, 7, 0.08],
        ];
        for (const [d, s, c, a] of ghosts) {
            spr(glows[c], cx + dx * d * unit, cy + dy * d * unit, unit * s * 2, alpha * a);
        }
        ctx.globalAlpha = Math.min(1, alpha * 0.08);
        ctx.strokeStyle = pal[2];
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(cx + dx * 2.6 * unit, cy + dy * 2.6 * unit, unit * 0.75, 0, TAU);
        ctx.stroke();
    }

    function drawExplosion(cx, cy, ph, e) {
        const dur = exitDuration() / 1000;
        const tau = Math.max(0, (e - 0.27) * dur);
        const diag = Math.hypot(width, height);
        // Ударные волны с хроматической аберрацией.
        if (ph.burst > 0) {
            const waves = [
                [1, 0.9],
                [0.62, 0.7],
                [0.36, 0.5],
            ];
            for (const [speed, strength] of waves) {
                const R = ph.burst * diag * 0.78 * speed;
                const fade = (1 - ph.fade) * strength * (1 - ph.burst * 0.5);
                const lw = Math.max(1.5, unit * 0.35 * (1 - ph.burst));
                for (const [col, off] of [
                    ['#ff3b6b', 1.03],
                    ['#3bffd0', 1],
                    ['#5b6bff', 0.97],
                ]) {
                    ctx.globalAlpha = Math.min(1, fade * 0.6);
                    ctx.strokeStyle = col;
                    ctx.lineWidth = lw;
                    ctx.beginPath();
                    ctx.ellipse(cx, cy, R * off, R * off * 0.82, 0, 0, TAU);
                    ctx.stroke();
                }
                ctx.globalAlpha = Math.min(1, fade * 0.25);
                ctx.strokeStyle = '#ffffff';
                ctx.lineWidth = lw * 3;
                ctx.beginPath();
                ctx.ellipse(cx, cy, R, R * 0.82, 0, 0, TAU);
                ctx.stroke();
            }
        }
        // Обломки: аналитическое торможение r = v·(1−e^(−kτ))/k, шлейф — разница положений.
        if (tau > 0) {
            const n = Math.floor(debris.length * quality);
            const paths = new Array(pal.length).fill(null);
            const hotPath = new Path2D();
            for (let i = 0; i < n; i++) {
                const d = debris[i];
                const life = clamp01(1 - tau / (dur * 0.73 * d.life));
                if (life <= 0) continue;
                const r1 = (d.v * (1 - Math.exp(-d.k * tau))) / d.k;
                const t0 = Math.max(0, tau - 0.07);
                const r0 = (d.v * (1 - Math.exp(-d.k * t0))) / d.k;
                const x1 = cx + d.dx * r1 * unit;
                const y1 = cy + d.dy * r1 * unit;
                const x0 = cx + d.dx * r0 * unit;
                const y0 = cy + d.dy * r0 * unit;
                if (tau < 0.35) {
                    hotPath.moveTo(x0, y0);
                    hotPath.lineTo(x1 + 0.01, y1);
                }
                const p = paths[d.c] || (paths[d.c] = new Path2D());
                p.moveTo(x0, y0);
                p.lineTo(x1 + 0.01, y1);
            }
            const fade = (1 - ph.fade) ** 1.2;
            ctx.lineCap = 'round';
            for (let c = 0; c < paths.length; c++) {
                if (!paths[c]) continue;
                ctx.globalAlpha = Math.min(1, fade * 0.85);
                ctx.strokeStyle = pal[c];
                ctx.lineWidth = 1.8;
                ctx.stroke(paths[c]);
            }
            ctx.globalAlpha = Math.min(1, fade * (1 - tau / 0.35));
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.2;
            ctx.stroke(hotPath);
        }
    }

    function drawFlash(cx, cy, ph) {
        if (ph.flash <= 0.01) return;
        const fr = Math.hypot(width, height) * (0.35 + ph.burst * 0.6);
        spr(white, cx, cy, fr * 2, ph.flash);
        spr(glows[5], cx, cy, fr * 3, ph.flash * 0.7);
        ctx.globalAlpha = Math.min(1, ph.flash);
        const sw = width * 2;
        ctx.drawImage(streak, cx - sw / 2, cy - unit * 0.25, sw, unit * 0.5);
        // Белая заливка на пике — ослепление.
        ctx.globalAlpha = Math.min(1, ph.flash * 0.55);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
    }

    function draw(now) {
        if (!ctx) return;
        const t = (now - started) / 1000;
        const e = exitStarted === null ? 0 : clamp01((now - exitStarted) / exitDuration());
        const fadeOnly = settings.finale === 'fade' || reduced;
        const ph =
            exitStarted === null
                ? { implode: 0, flash: 0, burst: 0, fade: 0 }
                : fadeOnly
                  ? { implode: 0, flash: 0, burst: 0, fade: easeInOutSine(e) }
                  : exitPhases(e);
        const intro = reduced ? 1 : easeOutCubic(clamp01(t / 1.8));
        const spark = reduced ? 0 : Math.max(0, 1 - t / 0.6) ** 2;
        const alive = 1 - ph.fade;
        energy = 0.45 + 0.55 * clamp01(progress / 100);
        const shake = ph.burst > 0 && ph.burst < 0.5 ? (1 - ph.burst / 0.5) ** 2 * unit * 0.08 : 0;
        const cx = width / 2 + Math.sin(now * 0.08) * shake;
        const cy = height * 0.44 + Math.cos(now * 0.1) * shake;
        const roll = -0.32 + Math.sin(t * 0.13) * 0.06;
        const shrink = (0.35 + 0.65 * intro) * (1 - ph.implode * 0.92);
        const spin = ph.implode * 9;
        // Путь звёзд: равномерный полёт + разгон с прогрессом + варп в финале.
        const warp = ph.burst * 2.2 + ph.implode * 0.25;
        const travel = t * (0.05 + 0.03 * energy) + warp;
        const speed =
            0.05 + 0.03 * energy + ph.implode * 1.5 + (ph.burst > 0 ? (1 - ph.burst) * 6 : 0);

        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        ctx.clearRect(0, 0, width, height);
        ctx.globalCompositeOperation = 'lighter';

        drawNebula(
            cx,
            cy,
            t,
            (0.35 + 0.65 * intro) * alive * (0.85 + 0.15 * energy),
            ph.burst * (1 - ph.fade),
        );
        drawStars(cx, cy, travel, speed, intro * alive);
        const life = intro * alive;
        const pre = life * (1 - ph.burst);
        drawRays(
            cx,
            cy,
            t,
            (0.5 + 0.5 * intro) * (0.85 + 0.25 * energy) * (1 + ph.implode * 0.6),
            pre * (0.8 + 0.4 * energy),
            roll,
        );
        drawPulses(cx, cy, t, 0.8 + 0.3 * energy, pre * (1 - ph.implode));
        drawVortex(cx, cy, t, roll, shrink, spin, pre);
        drawJets(
            cx,
            cy,
            t,
            roll,
            (0.4 + 0.6 * intro) * (1 - ph.implode * 0.5),
            pre * (0.7 + 0.3 * energy),
        );
        drawArcs(cx, cy, t, 0.9 + 0.2 * energy, pre * intro * (1 - ph.implode));
        const corePower =
            (0.55 + 0.45 * intro + spark * 1.5) *
            (0.85 + 0.3 * energy) *
            (1 + ph.implode * 1.8 + ph.flash * 3) *
            (1 - ph.burst * 0.8);
        drawCore(cx, cy, t, corePower, life);
        drawFlares(cx, cy, t, pre * (0.7 + 0.3 * energy));
        if (!fadeOnly && exitStarted !== null) drawExplosion(cx, cy, ph, e);
        drawFlash(cx, cy, ph);

        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
    }

    function tick(now) {
        frame = null;
        if (!api.isRunning) return;
        // Адаптивное качество: устойчиво медленные кадры → ниже разрешение, затем меньше частиц.
        if (lastFrameAt) {
            const dt = now - lastFrameAt;
            frameEma = frameEma * 0.85 + dt * 0.15;
            slowFrames = dt > 26 ? slowFrames + 1 : Math.max(0, slowFrames - 1);
            if (slowFrames > 5) {
                slowFrames = 0;
                if (renderScale > MIN_RENDER_SCALE) {
                    renderScale = Math.max(MIN_RENDER_SCALE, renderScale * 0.72);
                    applyBacking();
                } else if (quality > 0.45) {
                    quality = Math.max(0.45, quality * 0.8);
                }
            }
        }
        lastFrameAt = now;
        // Если кадр всё ещё тяжёл — рисуем через раз: загрузка приложения важнее анимации.
        // Пока идёт загрузка (до финала), то же при умеренно тяжёлых кадрах.
        const heavy = exitStarted === null ? 24 : 34;
        skip = frameEma > heavy ? !skip : false;
        if (!skip) draw(now);
        frame = requestAnimationFrame(tick);
    }

    function settleExit() {
        clearTimeout(exitTimer);
        exitTimer = null;
        const resolve = exitResolve;
        exitResolve = null;
        resolve?.();
    }

    function readReduced() {
        const motion = document.documentElement.dataset.motion;
        return (
            motion === 'reduce' ||
            (motion !== 'full' &&
                Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches))
        );
    }

    const api = {
        kind: 'nova',
        isRunning: false,
        start() {
            if (api.isRunning) return;
            settings = readOverlaySettings();
            reduced = readReduced();
            exitStarted = null;
            exitPromise = null;
            quality = 1;
            renderScale =
                typeof navigator !== 'undefined' && navigator.hardwareConcurrency <= 4 ? 0.75 : 1;
            slowFrames = 0;
            lastFrameAt = 0;
            frameEma = 16;
            skip = false;
            started = reduced ? performance.now() - 6000 : performance.now();
            api.isRunning = true;
            buildSprites();
            resize();
            buildScene();
            window.addEventListener('resize', resize);
            draw(performance.now());
            if (ctx && !reduced) frame = requestAnimationFrame(tick);
        },
        stop() {
            api.isRunning = false;
            if (frame !== null) cancelAnimationFrame(frame);
            frame = null;
            window.removeEventListener('resize', resize);
            settleExit();
        },
        resize,
        /** Прогресс загрузки 0..100: сцена разгоняется и разгорается. */
        setProgress(value) {
            const v = Number(value);
            if (Number.isFinite(v)) progress = Math.max(0, Math.min(100, v));
        },
        /** Детерминированно нарисовать кадр: t — секунды, exit — доля финала 0..1 или null. */
        renderAt(t, exit = null) {
            if (!glows.length) {
                settings = readOverlaySettings();
                buildSprites();
                resize();
                buildScene();
            }
            const base = 1_000_000;
            started = base - t * 1000;
            exitStarted = exit === null ? null : base - exit * exitDuration();
            draw(base);
        },
        /** Сцена всегда тёмная (свет на тёмном) — тема не меняет рендер. */
        setTheme() {},
        /** Запустить финал. Promise — по таймеру (не по кадрам): фоновая вкладка не держит оверлей. */
        finish() {
            if (exitPromise) return exitPromise;
            exitStarted = performance.now();
            exitPromise = new Promise((resolve) => {
                exitResolve = resolve;
                exitTimer = setTimeout(settleExit, !ctx ? 400 : exitDuration());
            });
            if (reduced && ctx && api.isRunning) draw(performance.now());
            return exitPromise;
        },
    };
    return api;
}
