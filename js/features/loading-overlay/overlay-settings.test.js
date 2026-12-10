import { describe, it, expect, beforeEach } from 'vitest';
import { sanitizeOverlaySettings, readOverlaySettings, writeOverlaySettings, accentPalette, readAccentHex } from './overlay-settings.js';

describe('overlay-settings', () => {
    beforeEach(() => localStorage.clear());
    it('значения по умолчанию и очистка мусора', () => {
        expect(readOverlaySettings()).toEqual({ duration: 'full', finale: 'explosion', palette: 'cosmic', style: 'nova' });
        expect(sanitizeOverlaySettings({ duration: 'x', finale: 'fade', palette: 1, style: 'neon' })).toEqual({ duration: 'full', finale: 'fade', palette: 'cosmic', style: 'nova' });
        expect(sanitizeOverlaySettings({ style: 'cosmic' }).style).toBe('cosmic');
        expect(sanitizeOverlaySettings({ style: 'calm' }).style).toBe('calm');
    });
    it('стиль, сохранённый до «Сверхновой» (без v:2), не учитывается; новый выбор — учитывается', () => {
        localStorage.setItem('copilot.loadingOverlay.v1', JSON.stringify({ duration: 'quick', finale: 'fade', palette: 'cosmic', style: 'calm' }));
        expect(readOverlaySettings()).toEqual({ duration: 'quick', finale: 'fade', palette: 'cosmic', style: 'nova' });
        writeOverlaySettings({ style: 'calm' });
        expect(readOverlaySettings().style).toBe('calm');
        expect(JSON.parse(localStorage.getItem('copilot.loadingOverlay.v1')).v).toBe(2);
        writeOverlaySettings({ duration: 'full' });
        expect(readOverlaySettings().style).toBe('calm');
    });
    it('запись частичная', () => {
        writeOverlaySettings({ duration: 'quick' });
        expect(readOverlaySettings().duration).toBe('quick');
        expect(readOverlaySettings().finale).toBe('explosion');
    });
    it('палитра от акцента: 12 валидных цветов, акцент из снимка оформления', () => {
        const p = accentPalette('#10b981', 'dark');
        expect(p).toHaveLength(12);
        p.forEach((c) => expect(c).toMatch(/^#[0-9a-f]{6}$/));
        expect(readAccentHex()).toBeNull();
        localStorage.setItem('copilot.loading-overlay.snapshot', JSON.stringify({ primary: '#10B981' }));
        expect(readAccentHex()).toBe('#10b981');
    });
});
