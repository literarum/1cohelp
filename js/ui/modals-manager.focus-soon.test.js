// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { focusFieldSoon } from './modals-manager.js';

describe('focusFieldSoon', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        document.body.innerHTML =
            '<div role="dialog"><input id="title"><textarea id="text"></textarea></div>';
    });
    afterEach(() => {
        vi.useRealTimers();
        document.body.innerHTML = '';
    });
    const el = (id) => document.getElementById(id);

    it('ставит курсор в поле, когда окно показалось', () => {
        focusFieldSoon(el('title'));
        vi.advanceTimersByTime(60);
        expect(document.activeElement).toBe(el('title'));
    });

    it('не отбирает курсор у того, кто уже щёлкнул в окне', () => {
        focusFieldSoon(el('title'));
        el('text').dispatchEvent(new Event('pointerdown', { bubbles: true }));
        el('text').focus();
        vi.advanceTimersByTime(60);
        expect(document.activeElement).toBe(el('text'));
    });
});
