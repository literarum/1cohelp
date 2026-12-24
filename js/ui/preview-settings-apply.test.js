/** @vitest-environment jsdom */
'use strict';

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { applyPreviewSettings, setPreviewSettingsDependencies } from './preview-settings.js';
import { contrastRatio } from './color-settings-engine.js';
import { calculateSecondaryColor, hexToHsl, hslToHex, adjustHsl } from '../utils/color.js';

describe('applyPreviewSettings custom background', () => {
    beforeEach(() => {
        document.documentElement.removeAttribute('style');
        document.body.removeAttribute('class');
        document.body.innerHTML = '<div id="appContent"></div><div id="staticHeaderWrapper"></div>';
        setPreviewSettingsDependencies({
            DEFAULT_UI_SETTINGS: { primaryColor: '#7e22ce', themeMode: 'dark' },
            calculateSecondaryColor,
            hexToHsl,
            hslToHex,
            adjustHsl,
            setTheme: vi.fn(),
        });
    });

    it('в dark mode сохраняет выбранный фон как active-theme background без провала в черный', async () => {
        const selectedBg = '#c4d4ff';
        await applyPreviewSettings({
            primaryColor: '#7e22ce',
            themeMode: 'dark',
            isBackgroundCustom: true,
            backgroundColor: selectedBg,
        });

        const appliedDarkBg = document.documentElement.style
            .getPropertyValue('--override-background-dark')
            .trim()
            .toLowerCase();
        expect(appliedDarkBg).toBe(selectedBg);
    });

    it('в dark mode не производит почти белый border для кастомного фона', async () => {
        await applyPreviewSettings({
            primaryColor: '#7e22ce',
            themeMode: 'dark',
            isBackgroundCustom: true,
            backgroundColor: '#c4d4ff',
        });

        const borderDark = document.documentElement.style
            .getPropertyValue('--override-border-dark')
            .trim()
            .toLowerCase();
        const borderHsl = hexToHsl(borderDark);
        expect(borderHsl).toBeTruthy();
        expect(borderHsl.l).toBeLessThan(85);
    });

    it('тёмные цветные фоны: панели светлее фона, своего оттенка, вторичный текст читается', async () => {
        const v = (name) => document.documentElement.style.getPropertyValue(`--override-${name}-dark`).trim();
        for (const bg of ['#0b1020', '#06202b', '#0b1f17']) {
            await applyPreviewSettings({
                primaryColor: '#10b981',
                themeMode: 'dark',
                isBackgroundCustom: true,
                backgroundColor: bg,
            });
            for (const name of ['surface-1', 'surface-2']) {
                expect(hexToHsl(v(name)).l).toBeGreaterThan(hexToHsl(bg).l);
                expect(Math.abs(hexToHsl(v(name)).h - hexToHsl(bg).h)).toBeLessThan(12);
                expect(contrastRatio(v('text-secondary'), v(name))).toBeGreaterThanOrEqual(4.5);
            }
        }
    });

    it('светлый тёплый фон не даёт голубых панелей', async () => {
        await applyPreviewSettings({
            primaryColor: '#f97316',
            themeMode: 'light',
            isBackgroundCustom: true,
            backgroundColor: '#fff7ed',
        });
        const surface = document.documentElement.style.getPropertyValue('--override-surface-2-light').trim();
        const { h, s: sat } = hexToHsl(surface);
        expect(sat < 3 || h < 70).toBe(true);
    });

    it('при legacy rgb backgroundColor в dark mode сохраняет кастомный фон как active-theme background', async () => {
        await applyPreviewSettings({
            primaryColor: '#7e22ce',
            themeMode: 'dark',
            isBackgroundCustom: true,
            backgroundColor: 'rgb(17, 24, 39)',
        });

        const appliedDarkBg = document.documentElement.style
            .getPropertyValue('--override-background-dark')
            .trim()
            .toLowerCase();
        expect(appliedDarkBg).toBe('#111827');
    });

    it('при birthdayModeEnabled включает праздничные атрибуты на documentElement', async () => {
        window.matchMedia = vi.fn().mockReturnValue({
            matches: false,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });
        await applyPreviewSettings({
            primaryColor: '#7e22ce',
            themeMode: 'dark',
            birthdayModeEnabled: true,
        });
        expect(document.documentElement.dataset.birthdayMode).toBe('on');
        expect(document.documentElement.classList.contains('birthday-mode')).toBe(true);
    });
});

describe('applyPreviewSettings: последний пишущий побеждает', () => {
    it('прямое применение отменяет отложенный кадр со старым снимком', async () => {
        const mod = await import('./preview-settings.js');
        let rafCb = null;
        vi.stubGlobal('requestAnimationFrame', (cb) => {
            rafCb = cb;
            return 1;
        });
        vi.stubGlobal('cancelAnimationFrame', () => {
            rafCb = null;
        });
        void mod.applyPreviewSettingsCoalesced({ primaryColor: '#ec4899', theme: 'dark' });
        await mod.applyPreviewSettings({ primaryColor: '#9933ff', theme: 'dark' }, { preview: true });
        expect(rafCb).toBeNull();
        expect(document.documentElement.style.getPropertyValue('--color-primary').toLowerCase()).toBe('#9933ff');
        vi.unstubAllGlobals();
    });
});
