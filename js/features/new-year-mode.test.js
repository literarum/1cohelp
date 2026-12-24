/** @vitest-environment jsdom */
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
    applyNewYearModeToDocument,
    NEW_YEAR_FIXED_LAYER_ID,
    applyNewYearModeFromSettings,
    computeGarlandGeometry,
    sanitizeNewYearEffects,
    snowflakeCountFor,
    swagCountForWidth,
    NEW_YEAR_LAYER_ID,
    NEW_YEAR_SNOW_ID,
    computeTopSpace,
    fitBaubleLength,
    NY_TOP_SPACE_VAR,
    NY_OFFSCREEN_CLASS,
    NY_BUSY_CLASS,
    NY_BUSY_QUIET_MS,
    isSoftwareRendering,
    snowMaxFps,
    __resetSoftwareRenderingCacheForTests,
} from './new-year-mode.js';
import { sanitizeUserPreferences } from '../app/user-preferences-sanitize.js';

afterEach(() => {
    applyNewYearModeToDocument(false);
    document.body.replaceChildren();
});

describe('новогодний режим: геометрия и параметры', () => {
    it('фестоны: число по ширине, лампы лежат на проводе, крайние точки — крепления', () => {
        expect(swagCountForWidth(300)).toBe(2);
        expect(swagCountForWidth(1500)).toBe(5);
        expect(swagCountForWidth(5000)).toBe(7);
        const g = computeGarlandGeometry(1200, { sag: 20, top: 4, bulbsPerSwag: 6 });
        expect(g.anchors[0]).toBe(0);
        expect(g.anchors.at(-1)).toBe(1200);
        expect(g.bulbs).toHaveLength(swagCountForWidth(1200) * 6);
        g.bulbs.forEach((b) => {
            expect(b.x).toBeGreaterThan(0);
            expect(b.x).toBeLessThan(1200);
            // провисание: ниже точки крепления, но не глубже sag
            expect(b.y).toBeGreaterThan(4);
            expect(b.y).toBeLessThanOrEqual(4 + 20 + 0.001);
        });
        expect(g.path.startsWith('M 0.0 4')).toBe(true);
    });

    it('плотность снега ограничена и для огромных экранов', () => {
        expect(snowflakeCountFor(0, 900)).toBe(0);
        expect(snowflakeCountFor(320, 568)).toBe(24);
        expect(snowflakeCountFor(1440, 900)).toBeGreaterThan(80);
        expect(snowflakeCountFor(7680, 4320)).toBe(140);
    });

    it('составляющие: мусор → значения по умолчанию', () => {
        expect(sanitizeNewYearEffects(null)).toEqual({ snow: true, garland: true, tinsel: true, baubles: true });
        expect(sanitizeNewYearEffects({ snow: false, garland: 'x' })).toEqual({ snow: false, garland: true, tinsel: true, baubles: true });
    });
});

describe('новогодний режим: документ', () => {
    it('включение создаёт декор (aria-hidden), выключение полностью убирает', () => {
        applyNewYearModeToDocument(true, { snow: false });
        const root = document.documentElement;
        expect(root.classList.contains('new-year-mode')).toBe(true);
        expect(root.classList.contains('ny-fx-snow')).toBe(false);
        expect(root.classList.contains('ny-fx-garland')).toBe(true);
        // флаги эффектов на <html> не должны совпадать с классами элементов декора
        expect(root.classList.contains('ny-garland')).toBe(false);
        const layer = document.getElementById(NEW_YEAR_LAYER_ID);
        expect(layer.getAttribute('aria-hidden')).toBe('true');
        expect(layer.querySelectorAll('.ny-bulb').length).toBeGreaterThan(5);
        const strands = layer.querySelectorAll('.ny-tinsel__strand');
        // Группы по три нити: анимаций втрое меньше, чем нитей (девять на пучок).
        expect(strands[0].style.clipPath.match(/ 0px/g)).toHaveLength(6);
        expect(layer.querySelectorAll('.ny-tinsel__strand').length).toBeGreaterThan(5);
        expect(layer.querySelectorAll('.ny-bauble').length).toBe(6);
        expect(['twinkle', 'chase', 'alternate', 'breathe', 'steady']).toContain(root.dataset.nyPattern);

        applyNewYearModeToDocument(false);
        expect(root.classList.contains('new-year-mode')).toBe(false);
        expect(document.getElementById(NEW_YEAR_LAYER_ID)).toBeNull();
        expect(document.getElementById(NEW_YEAR_SNOW_ID)).toBeNull();
        expect(document.getElementById(NEW_YEAR_FIXED_LAYER_ID)).toBeNull();
        expect(root.dataset.nyPattern).toBeUndefined();
    });

    it('повторное включение идемпотентно', () => {
        applyNewYearModeFromSettings({ newYearModeEnabled: true });
        applyNewYearModeFromSettings({ newYearModeEnabled: true });
        expect(document.querySelectorAll(`#${NEW_YEAR_LAYER_ID}`)).toHaveLength(1);
        expect(document.querySelectorAll(`#${NEW_YEAR_SNOW_ID}`)).toHaveLength(1);
    });

    it('по умолчанию режим включён (настройка не задана)', () => {
        applyNewYearModeFromSettings({});
        expect(document.documentElement.classList.contains('new-year-mode')).toBe(true);
        applyNewYearModeToDocument(false);
    });

    it('явное выключение пользователем соблюдается', () => {
        applyNewYearModeFromSettings({ newYearModeEnabled: false });
        expect(document.documentElement.classList.contains('new-year-mode')).toBe(false);
    });
});

describe('санитизация настроек', () => {
    it('битые newYear-поля восстанавливаются', () => {
        const { prefs } = sanitizeUserPreferences(
            { newYearModeEnabled: 'yes', newYearEffects: { snow: 0 } },
            { newYearModeEnabled: false },
        );
        expect(prefs.newYearModeEnabled).toBe(false);
        expect(prefs.newYearEffects).toEqual({ snow: true, garland: true, tinsel: true, baubles: true });
    });
});

describe('регрессия: стили декора не попадают на <html>', () => {
    it('после включения всех эффектов html и body остаются кликабельными и не позиционированы', async () => {
        const { readFileSync } = await import('fs');
        const css = readFileSync('css/components/new-year-mode.css', 'utf8');
        const style = document.createElement('style');
        style.textContent = css;
        document.head.appendChild(style);
        applyNewYearModeToDocument(true, { snow: true, garland: true, tinsel: true, baubles: true });
        const html = getComputedStyle(document.documentElement);
        const body = getComputedStyle(document.body);
        expect(html.pointerEvents).not.toBe('none');
        expect(body.pointerEvents).not.toBe('none');
        expect(html.position).not.toBe('absolute');
        expect(html.position).not.toBe('fixed');
        applyNewYearModeToDocument(false);
        style.remove();
    });
});

describe('место под гирлянду сверху', () => {
    it('отступ покрывает лампочки и самый длинный дождик, без декора — 0', () => {
        expect(computeTopSpace({ garland: true, tinsel: true })).toBeGreaterThanOrEqual(75 + 10);
        expect(computeTopSpace({ garland: true, tinsel: false })).toBeGreaterThan(56);
        expect(computeTopSpace({ garland: true, tinsel: true })).toBeGreaterThan(
            computeTopSpace({ garland: true, tinsel: false }),
        );
        expect(computeTopSpace({ garland: false, tinsel: false, baubles: true })).toBe(0);
    });

    it('шар над содержимым подтягивается выше панели, шар в поле — не трогается', () => {
        const box = { width: 1280, contentLeft: 147, contentRight: 1133, topSpace: 89 };
        const inGutter = { side: 'left', x: 22, len: 70, size: 30 };
        expect(fitBaubleLength(inGutter, box)).toBe(70);
        const narrow = { ...box, contentLeft: 16, contentRight: 1264 };
        const len = fitBaubleLength({ side: 'right', x: 106, len: 120, size: 26 }, narrow);
        expect(len + 26).toBeLessThanOrEqual(89 - 10 + 1e-9);
    });

    it('включение задаёт переменную на <html>, выключение — убирает', () => {
        applyNewYearModeToDocument(true, { garland: true, tinsel: true, snow: false, baubles: true });
        const v = document.documentElement.style.getPropertyValue(NY_TOP_SPACE_VAR);
        expect(parseFloat(v)).toBe(computeTopSpace({ garland: true, tinsel: true }));
        applyNewYearModeToDocument(false);
        expect(document.documentElement.style.getPropertyValue(NY_TOP_SPACE_VAR)).toBe('');
    });
});

describe('новогодний режим: экономия ресурсов', () => {
    const origIO = globalThis.IntersectionObserver;
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    afterEach(() => {
        globalThis.IntersectionObserver = origIO;
        HTMLCanvasElement.prototype.getContext = origGetContext;
        __resetSoftwareRenderingCacheForTests();
        applyNewYearModeToDocument(false);
    });

    it('слой декора за пределами экрана — анимации на паузе, вернулся — снова идут', () => {
        let cb = null;
        let observed = null;
        globalThis.IntersectionObserver = class {
            constructor(fn) {
                cb = fn;
            }
            observe(el) {
                observed = el;
            }
            disconnect() {}
        };
        applyNewYearModeToDocument(true, { snow: false });
        const layer = document.getElementById(NEW_YEAR_LAYER_ID);
        expect(observed).toBe(layer);
        cb([{ isIntersecting: false }]);
        expect(layer.classList.contains(NY_OFFSCREEN_CLASS)).toBe(true);
        cb([{ isIntersecting: true }]);
        expect(layer.classList.contains(NY_OFFSCREEN_CLASS)).toBe(false);
    });

    it('CSS: на паузу ставятся только анимации слоя декора', async () => {
        const { readFileSync } = await import('fs');
        const css = readFileSync('css/components/new-year-mode.css', 'utf8');
        expect(css).toMatch(
            /\.ny-layer\.ny-offscreen \*,\s*\.ny-layer\.ny-offscreen \*::before,\s*\.ny-layer\.ny-offscreen \*::after,[^{]*\.ny-layer\.ny-busy \*,\s*\.ny-layer\.ny-busy \*::before,\s*\.ny-layer\.ny-busy \*::after\s*\{\s*animation-play-state: paused;/,
        );
    });

    it('активность пользователя ставит анимации декора на паузу, тишина — снова идут', () => {
        vi.useFakeTimers();
        try {
            applyNewYearModeToDocument(true, { snow: false });
            const layer = document.getElementById(NEW_YEAR_LAYER_ID);
            expect(layer.classList.contains(NY_BUSY_CLASS)).toBe(false);
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
            // пауза ставится не в самом обработчике ввода, а после ближайшего кадра
            expect(layer.classList.contains(NY_BUSY_CLASS)).toBe(false);
            vi.advanceTimersByTime(50);
            expect(layer.classList.contains(NY_BUSY_CLASS)).toBe(true);
            vi.advanceTimersByTime(NY_BUSY_QUIET_MS - 150);
            document.dispatchEvent(new Event('pointerdown'));
            vi.advanceTimersByTime(NY_BUSY_QUIET_MS - 100);
            expect(layer.classList.contains(NY_BUSY_CLASS)).toBe(true);
            vi.advanceTimersByTime(200);
            expect(layer.classList.contains(NY_BUSY_CLASS)).toBe(false);
            // выключение режима снимает слушатели
            applyNewYearModeToDocument(false);
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
            expect(document.getElementById(NEW_YEAR_LAYER_ID)).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('программный рендеринг: WebGL с failIfMajorPerformanceCaveat не создаётся → 30 к/с', () => {
        HTMLCanvasElement.prototype.getContext = () => null;
        expect(isSoftwareRendering()).toBe(true);
        expect(snowMaxFps()).toBe(30);
    });

    it('SwiftShader в имени рендерера — тоже программный; обычный GPU — 60 к/с', () => {
        const fakeGl = (renderer) => () => ({
            getExtension: (n) =>
                n === 'WEBGL_debug_renderer_info'
                    ? { UNMASKED_RENDERER_WEBGL: 1 }
                    : { loseContext() {} },
            getParameter: () => renderer,
        });
        HTMLCanvasElement.prototype.getContext = fakeGl('ANGLE (Google, SwiftShader Device)');
        expect(isSoftwareRendering()).toBe(true);
        __resetSoftwareRenderingCacheForTests();
        HTMLCanvasElement.prototype.getContext = fakeGl('ANGLE (NVIDIA GeForce RTX 3060)');
        expect(isSoftwareRendering()).toBe(false);
        expect(snowMaxFps()).toBe(60);
    });
});
