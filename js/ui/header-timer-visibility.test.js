'use strict';

/** @vitest-environment jsdom */

import { describe, it, expect, afterEach, vi } from 'vitest';
import {
    HEADER_TIMER_OFF_CLASS,
    applyHeaderTimerVisibility,
    headerTimerWanted,
    isHeaderTimerShown,
    onHeaderTimerHidden,
} from './header-timer-visibility.js';

describe('header-timer-visibility', () => {
    afterEach(() => {
        document.documentElement.classList.remove(HEADER_TIMER_OFF_CLASS);
        document.body.innerHTML = '';
    });

    it('по умолчанию таймер показан; выключает только явное false', () => {
        expect(isHeaderTimerShown()).toBe(true);
        expect(headerTimerWanted({})).toBe(true);
        expect(headerTimerWanted(undefined)).toBe(true);
        expect(headerTimerWanted({ showHeaderTimer: true })).toBe(true);
        expect(headerTimerWanted({ showHeaderTimer: false })).toBe(false);
    });

    it('скрытие ставит класс на <html> и aria-hidden на #appTimer, показ — снимает', () => {
        document.body.innerHTML = '<div id="appTimer"><button id="t">▶</button></div>';
        applyHeaderTimerVisibility(false);
        expect(document.documentElement.classList.contains(HEADER_TIMER_OFF_CLASS)).toBe(true);
        expect(isHeaderTimerShown()).toBe(false);
        expect(document.getElementById('appTimer').getAttribute('aria-hidden')).toBe('true');
        applyHeaderTimerVisibility(true);
        expect(isHeaderTimerShown()).toBe(true);
        expect(document.getElementById('appTimer').hasAttribute('aria-hidden')).toBe(false);
    });

    it('обработчик скрытия вызывается только при переходе «показан → скрыт»', () => {
        const fn = vi.fn();
        const off = onHeaderTimerHidden(fn);
        applyHeaderTimerVisibility(true);
        expect(fn).not.toHaveBeenCalled();
        applyHeaderTimerVisibility(false);
        applyHeaderTimerVisibility(false);
        expect(fn).toHaveBeenCalledTimes(1);
        off();
        applyHeaderTimerVisibility(true);
        applyHeaderTimerVisibility(false);
        expect(fn).toHaveBeenCalledTimes(1);
    });

    it('фокус уходит с кнопки скрываемого таймера', () => {
        document.body.innerHTML = '<div id="appTimer"><button id="t">▶</button></div>';
        const btn = document.getElementById('t');
        btn.focus();
        expect(document.activeElement).toBe(btn);
        applyHeaderTimerVisibility(false);
        expect(document.activeElement).not.toBe(btn);
    });
});
