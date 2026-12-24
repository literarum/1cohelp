/** @vitest-environment jsdom */
import { describe, it, expect, beforeEach } from 'vitest';
import { setupHotkeys } from './hotkeys-handler.js';
import { pushEscape } from '../services/hotkeys.js';

describe('Escape в поле поиска', () => {
    beforeEach(() => {
        document.body.innerHTML =
            '<input id="searchInput" /><button id="clearSearchInputBtn"></button>';
        setupHotkeys();
    });

    it('поле с текстом: Escape очищает поиск и дальше не уходит', () => {
        const input = document.getElementById('searchInput');
        let cleared = false;
        document.getElementById('clearSearchInputBtn').addEventListener('click', () => {
            cleared = true;
        });
        input.value = 'акт';
        input.focus();
        const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        input.dispatchEvent(ev);
        expect(cleared).toBe(true);
        expect(ev.defaultPrevented).toBe(true);
    });

    it('пустое поле: Escape снимает фокус', () => {
        const input = document.getElementById('searchInput');
        input.focus();
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(document.activeElement).not.toBe(input);
    });

    it('открыто окно: Escape закрывает его, набранный запрос остаётся', () => {
        const input = document.getElementById('searchInput');
        input.value = 'акт';
        input.focus();
        let windowClosed = false;
        const off = pushEscape(() => {
            windowClosed = true;
        });
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(windowClosed).toBe(true);
        expect(input.value).toBe('акт');
        off();
    });
});
