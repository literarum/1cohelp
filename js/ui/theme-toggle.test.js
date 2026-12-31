import { describe, it, expect, beforeEach } from 'vitest';
import { initThemeToggle, setThemeToggleDependencies } from './theme-toggle.js';

describe('theme-toggle: каждое нажатие меняет то, что видно', () => {
    let calls;
    beforeEach(() => {
        calls = [];
        document.body.innerHTML = '<button id="themeToggle"></button>';
    });

    const click = async (stored, resolved) => {
        document.documentElement.dataset.theme = resolved;
        const State = { userPreferences: { theme: stored } };
        setThemeToggleDependencies({
            State,
            DEFAULT_UI_SETTINGS: { themeMode: 'dark' },
            setTheme: (t) => {
                calls.push(t);
                State.userPreferences.theme = t;
            },
            saveUserPreferences: async () => true,
            showNotification: () => {},
        });
        const fresh = document.getElementById('themeToggle').cloneNode(true);
        document.getElementById('themeToggle').replaceWith(fresh);
        initThemeToggle();
        fresh.click();
        await new Promise((r) => setTimeout(r, 20));
    };

    it('dark → light', async () => {
        await click('dark', 'dark');
        expect(calls).toEqual(['light']);
    });
    it('light → dark с первого нажатия', async () => {
        await click('light', 'light');
        expect(calls).toEqual(['dark']);
    });
    it('auto: переключает на противоположную тому, что на экране', async () => {
        await click('auto', 'light');
        await click('auto', 'dark');
        expect(calls).toEqual(['dark', 'light']);
    });
});
