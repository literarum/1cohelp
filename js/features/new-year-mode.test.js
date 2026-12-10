/** @vitest-environment jsdom */
import { describe, it, expect, afterEach } from 'vitest';
import {
    applyNewYearModeToDocument,
    applyNewYearModeFromSettings,
    computeGarlandGeometry,
    sanitizeNewYearEffects,
    snowflakeCountFor,
    swagCountForWidth,
    NEW_YEAR_LAYER_ID,
    NEW_YEAR_SNOW_ID,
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
        expect(root.classList.contains('ny-snow')).toBe(false);
        expect(root.classList.contains('ny-garland')).toBe(true);
        const layer = document.getElementById(NEW_YEAR_LAYER_ID);
        expect(layer.getAttribute('aria-hidden')).toBe('true');
        expect(layer.querySelectorAll('.ny-bulb').length).toBeGreaterThan(5);
        expect(layer.querySelectorAll('.ny-tinsel__strand').length).toBeGreaterThan(5);
        expect(layer.querySelectorAll('.ny-bauble').length).toBe(6);
        expect(['twinkle', 'chase', 'alternate', 'breathe', 'steady']).toContain(root.dataset.nyPattern);

        applyNewYearModeToDocument(false);
        expect(root.classList.contains('new-year-mode')).toBe(false);
        expect(document.getElementById(NEW_YEAR_LAYER_ID)).toBeNull();
        expect(document.getElementById(NEW_YEAR_SNOW_ID)).toBeNull();
        expect(root.dataset.nyPattern).toBeUndefined();
    });

    it('повторное включение идемпотентно', () => {
        applyNewYearModeFromSettings({ newYearModeEnabled: true });
        applyNewYearModeFromSettings({ newYearModeEnabled: true });
        expect(document.querySelectorAll(`#${NEW_YEAR_LAYER_ID}`)).toHaveLength(1);
        expect(document.querySelectorAll(`#${NEW_YEAR_SNOW_ID}`)).toHaveLength(1);
    });

    it('по умолчанию режим выключен', () => {
        applyNewYearModeFromSettings({});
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
