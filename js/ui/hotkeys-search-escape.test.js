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

    it('пустое поле: Escape снимает фокус и уходит дальше (закрыть окно впереди)', () => {
        const input = document.getElementById('searchInput');
        let windowClosed = false;
        const off = pushEscape(() => {
            windowClosed = true;
        });
        input.focus();
        expect(document.activeElement).toBe(input);
        const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        input.dispatchEvent(ev);
        expect(document.activeElement).not.toBe(input);
        expect(windowClosed).toBe(true);
        off();
    });
});
