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
    setWindowKeys,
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
const back = (target, init = {}) => press({ key: 'Backspace', code: 'Backspace', ...init }, target);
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
    setWindowKeys(null);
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

describe('Esc и Backspace', () => {
    it('Backspace закрывает верхнее окно, Esc — все', () => {
        const log = [];
        const open = (id, z) => {
            const el = win(id, z);
            keep(pushEscape(() => (log.push(id), el.remove()), { element: el }));
        };
        open('high', 90);
        open('low', 50);
        back();
        expect(log).toEqual(['high']);
        open('mid', 70);
        esc();
        expect(log).toEqual(['high', 'mid', 'low']);
        expect(esc().defaultPrevented).toBe(false);
    });

    it('Backspace в поле ввода стирает текст, удержанный и с модификатором окна не закрывает', () => {
        const run = vi.fn();
        const el = win('w', 5);
        el.innerHTML = '<input id="t"><div id="q" tabindex="0"></div>';
        keep(pushEscape(run, { element: el }));
        const field = document.getElementById('t');
        field.focus();
        expect(back(field).defaultPrevented).toBe(false);
        document.getElementById('q').focus();
        back(document.getElementById('q'), { repeat: true });
        back(document.getElementById('q'), { ctrlKey: true });
        expect(run).not.toHaveBeenCalled();
        back(document.getElementById('q'));
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('вопрос отвечает один, окна под ним остаются; удержанный Esc на него не отвечает', () => {
        const log = [];
        const q = win('q', 1);
        keep(pushEscape(() => log.push('window'), { element: win('w', 900) }));
        keep(pushEscape(() => (log.push('нет'), q.remove()), { element: q, level: 'question' }));
        press({ key: 'Escape', repeat: true });
        expect(log).toEqual([]);
        esc();
        expect(log).toEqual(['нет']);
    });

    it('поле окна разобрало Esc само (preventDefault) — окна не закрываются', () => {
        const run = vi.fn();
        const el = win('w', 5);
        el.innerHTML = '<input id="t">';
        keep(pushEscape(run, { element: el }));
        const field = document.getElementById('t');
        field.addEventListener('keydown', (e) => e.preventDefault());
        esc(field);
        expect(run).not.toHaveBeenCalled();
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
