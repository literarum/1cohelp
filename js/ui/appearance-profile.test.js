import { describe, it, expect } from 'vitest';
import { buildAppearanceProfile, parseAppearanceProfile, PROFILE_FORMAT } from './appearance-profile.js';

describe('appearance-profile', () => {
    it('экспорт → импорт возвращает те же значения', () => {
        const prof = buildAppearanceProfile({ theme: 'light', primaryColor: '#112233', borderRadius: 6, other: 1 }, { ui: 'serif', scale: 110 });
        expect(prof.format).toBe(PROFILE_FORMAT);
        expect('other' in prof.appearance).toBe(false);
        const res = parseAppearanceProfile(JSON.stringify(prof), {});
        expect(res.ok).toBe(true);
        expect(res.appearance.theme).toBe('light');
        expect(res.appearance.primaryColor).toBe('#112233');
        expect(res.fonts.scale).toBe(110);
    });
    it('отклоняет мусор, чужие форматы и новые версии', () => {
        expect(parseAppearanceProfile('', {}).ok).toBe(false);
        expect(parseAppearanceProfile('{oops', {}).ok).toBe(false);
        expect(parseAppearanceProfile('{"format":"x"}', {}).ok).toBe(false);
        expect(parseAppearanceProfile(JSON.stringify({ format: PROFILE_FORMAT, version: 99 }), {}).ok).toBe(false);
        expect(parseAppearanceProfile('x'.repeat(70000), {}).ok).toBe(false);
    });
    it('санитизирует значения из файла', () => {
        const res = parseAppearanceProfile(
            JSON.stringify({ format: PROFILE_FORMAT, version: 1, appearance: { theme: 'neon', primaryColor: '#12', borderRadius: 'x' }, fonts: { ui: 'hack', scale: 999 } }),
            { theme: 'dark', primaryColor: '#3b82f6' },
        );
        expect(res.ok).toBe(true);
        expect(res.appearance.theme).toBe('dark');
        expect(res.appearance.primaryColor).toBe('#3b82f6');
        expect(res.fonts.ui).toBe('default');
        expect(res.fonts.scale).toBe(130);
        expect(res.fixes.length).toBeGreaterThan(0);
    });
    it('картинка фона и свои образы переносятся; чужая разметка вместо картинки — нет', () => {
        const image = 'data:image/png;base64,aW1n';
        const looks = [{ id: 'a', name: 'Мой', appearance: {}, fonts: {} }];
        const file = buildAppearanceProfile({ backgroundAnchor: 'dark' }, {}, new Date(), { background: image, looks });
        const res = parseAppearanceProfile(JSON.stringify(file), {});
        expect(res).toMatchObject({ ok: true, background: image, looks, appearance: { backgroundAnchor: 'dark' } });
        for (const background of ['https://example.com/a.png', 'data:image/svg+xml;base64,aW1n', `${image}) ; x:url(y`])
            expect(parseAppearanceProfile(JSON.stringify({ ...file, background }), {}).background).toBeNull();
        expect(parseAppearanceProfile(JSON.stringify({ ...file, looks: 'x' }), {}).looks).toEqual([]);
    });

    it('нечисловое скругление заменяется дефолтом', () => {
        const res = parseAppearanceProfile(
            JSON.stringify({ format: PROFILE_FORMAT, version: 1, appearance: { borderRadius: 'x' } }),
            { borderRadius: 8 },
        );
        expect(res.appearance.borderRadius).toBe(8);
    });
});
