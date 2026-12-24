/** @vitest-environment jsdom */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    bindHotkey,
    blockKeys,
    compareStack,
    listenKeys,
    matchHotkeys,
    onKeyActivity,
    pushEscape,
    setTopWindowProbe,
} from './hotkeys.js';
import { HOTKEYS, HOTKEY_GROUPS, hotkeyTexts } from './hotkeys-registry.js';

let offs = [];
const keep = (off) => (offs.push(off), off);
const press = (init, target = document.body) => {
    const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(e);
    return e;
};
const esc = (target) => press({ key: 'Escape', code: 'Escape' }, target);
const win = (id, z, parent = document.body) => {
    const el = document.createElement('div');
    el.id = id;
    el.style.cssText = `position:fixed;z-index:${z}`;
    parent.append(el);
    return el;
};

beforeEach(() => {
    document.body.innerHTML = '';
});
afterEach(() => {
    offs.forEach((off) => off());
    offs = [];
    setTopWindowProbe(null);
});

describe('сочетания', () => {
    it('одно сочетание — одно действие', () => {
        const seen = new Map();
        for (const [id, h] of Object.entries(HOTKEYS)) {
            if (h.local) continue;
            for (const k of h.keys) {
                expect(seen.get(k), `${k}: ${id}`).toBeUndefined();
                seen.set(k, id);
            }
        }
    });

    it('каждая запись справки подписана и отнесена к разделу', () => {
        const groups = HOTKEY_GROUPS.map((g) => g.id);
        for (const [id, h] of Object.entries(HOTKEYS)) {
            expect(groups, id).toContain(h.group);
            if (h.hidden) continue;
            expect(h.label, id).toBeTruthy();
            expect(hotkeyTexts(id, false).length, id).toBeGreaterThan(0);
        }
    });

    it('работает в русской раскладке, на Mac с ⌘ и без event.code', () => {
        expect(matchHotkeys({ altKey: true, code: 'KeyH', key: 'р' })).toEqual(['nav.main']);
        expect(matchHotkeys({ metaKey: true, code: 'KeyK', key: 'k' })).toEqual(['nav.palette']);
        expect(matchHotkeys({ ctrlKey: true, code: '', key: 'k' })).toEqual(['nav.palette']);
        expect(matchHotkeys({ altKey: true, shiftKey: true, code: 'KeyH', key: 'Р' })).toEqual([]);
    });

    it('в поле ввода молчит, если не разрешено; флажок полем не считается', () => {
        const run = vi.fn();
        keep(bindHotkey('nav.main', run));
        document.body.innerHTML = '<input id="t"><input id="c" type="checkbox">';
        const text = document.getElementById('t');
        text.focus();
        expect(press({ altKey: true, code: 'KeyH' }, text).defaultPrevented).toBe(false);
        expect(run).not.toHaveBeenCalled();
        const box = document.getElementById('c');
        box.focus();
        expect(press({ altKey: true, code: 'KeyH' }, box).defaultPrevented).toBe(true);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('не к месту — нажатие остаётся браузеру; удержание не повторяет действие', () => {
        const run = vi.fn();
        let ready = false;
        keep(bindHotkey('ui.theme', run, { when: () => ready }));
        expect(press({ altKey: true, code: 'KeyT' }).defaultPrevented).toBe(false);
        ready = true;
        press({ altKey: true, code: 'KeyT' });
        expect(press({ altKey: true, code: 'KeyT', repeat: true }).defaultPrevented).toBe(true);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('назначить можно только описанное сочетание', () => {
        expect(() => bindHotkey('нет.такого', () => {})).toThrow();
        expect(() => bindHotkey('ui.escape', () => {})).toThrow();
    });
});

describe('Esc', () => {
    it('одно нажатие закрывает одно окно — то, что сверху, а не то, что открыто раньше', () => {
        const log = [];
        const low = win('low', 50);
        const high = win('high', 90);
        keep(pushEscape(() => (log.push('high'), high.remove()), { element: high }));
        keep(pushEscape(() => (log.push('low'), low.remove()), { element: low }));
        esc();
        expect(log).toEqual(['high']);
        esc();
        expect(log).toEqual(['high', 'low']);
        expect(esc().defaultPrevented).toBe(false);
    });

    it('меню раньше окна, даже если окно выше', () => {
        const log = [];
        keep(pushEscape(() => log.push('window'), { element: win('w', 900) }));
        keep(pushEscape(() => log.push('menu'), { element: win('m', 10), level: 'popup' }));
        esc();
        expect(log).toEqual(['menu']);
    });

    it('скрытое, свёрнутое и удалённое окно нажатия не получает', () => {
        const run = vi.fn();
        const a = win('a', 5);
        keep(pushEscape(run, { element: a }));
        a.classList.add('hidden');
        esc();
        a.classList.remove('hidden');
        a.dataset.mwDocked = '1';
        esc();
        a.remove();
        esc();
        expect(run).not.toHaveBeenCalled();
    });

    it('поверх окно без своего слоя — нижнее не трогаем', () => {
        const run = vi.fn();
        const panel = win('panel', 50);
        const other = win('otherModal', 80);
        keep(pushEscape(run, { element: panel }));
        setTopWindowProbe(() => other);
        expect(esc().defaultPrevented).toBe(false);
        expect(run).not.toHaveBeenCalled();
        setTopWindowProbe(() => panel);
        esc();
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('«не моё» (false) отдаёт нажатие следующему слою; сбой одного не ломает остальных', () => {
        const run = vi.fn();
        keep(pushEscape(run, { element: win('w', 5) }));
        keep(pushEscape(() => false, { element: win('f', 1), level: 'field' }));
        esc();
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('вложенная панель выше своего окна', () => {
        const outer = win('outer', 50);
        const inner = win('inner', 1, outer);
        expect(compareStack(inner, outer)).toBeGreaterThan(0);
        expect(compareStack(inner, win('next', 40))).toBeGreaterThan(0);
        expect(compareStack(win('later', 50), outer)).toBeGreaterThan(0);
    });
});

describe('остальные клавиши', () => {
    it('последний открывшийся перехватчик первый и может остановить остальных', () => {
        const log = [];
        keep(listenKeys(() => log.push('old'), { phase: 'capture' }));
        const off = keep(
            listenKeys((e) => (log.push('new'), e.stopPropagation()), { phase: 'capture' }),
        );
        press({ key: 'Tab' });
        expect(log).toEqual(['new']);
        off();
        press({ key: 'Tab' });
        expect(log).toEqual(['new', 'old']);
    });

    it('экран блокировки: сочетания, Esc и перехватчики молчат, активность отмечается', () => {
        const run = vi.fn();
        const seen = vi.fn();
        keep(bindHotkey('privacy.demo', run));
        keep(pushEscape(run, { element: win('w', 5) }));
        keep(listenKeys(run));
        keep(onKeyActivity(seen));
        const release = blockKeys();
        press({ altKey: true, shiftKey: true, code: 'KeyP' });
        esc();
        expect(run).not.toHaveBeenCalled();
        expect(seen).toHaveBeenCalledTimes(2);
        release();
        press({ altKey: true, shiftKey: true, code: 'KeyP' });
        expect(run).toHaveBeenCalledTimes(1);
    });
});
