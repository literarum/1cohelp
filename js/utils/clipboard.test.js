import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    copyText,
    copyToClipboard,
    readClipboardText,
    setClipboardDependencies,
} from './clipboard.js';

const show = vi.fn();
let clip;

beforeEach(() => {
    show.mockClear();
    setClipboardDependencies({ showNotification: show });
    clip = { writeText: vi.fn(async () => {}), readText: vi.fn(async () => 'x') };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, get: () => clip });
    navigator.permissions = undefined;
    document.execCommand = vi.fn(() => true);
    document.body.innerHTML = '<input id="i" value="abcdef">';
});
afterEach(() => {
    delete document.execCommand;
    delete navigator.permissions;
    delete navigator.clipboard;
});

describe('буфер обмена', () => {
    it('копирует, не запрашивая чтение буфера', async () => {
        expect(await copyToClipboard('текст', 'Готово')).toBe(true);
        expect(clip.writeText).toHaveBeenCalledWith('текст');
        expect(clip.readText).not.toHaveBeenCalled();
        expect(show).toHaveBeenCalledWith('Готово', 'success', 3000);
    });

    it('с выданным разрешением проверяет и при расхождении копирует запасным способом', async () => {
        navigator.permissions = { query: async () => ({ state: 'granted' }) };
        expect(await copyText('текст')).toBe(true);
        expect(document.execCommand).toHaveBeenCalledWith('copy');
        clip.readText = vi.fn(async () => 'текст\r\n');
        document.execCommand.mockClear();
        expect(await copyText('текст')).toBe(true);
        expect(document.execCommand).not.toHaveBeenCalled();
    });

    it('запасной способ возвращает фокус и выделение и не оставляет следов', async () => {
        clip.writeText = vi.fn(async () => {
            throw new Error('NotAllowed');
        });
        const input = document.getElementById('i');
        input.focus();
        input.setSelectionRange(1, 3);
        let copied = '';
        document.execCommand = vi.fn(() => {
            const e = new Event('copy', { bubbles: true, cancelable: true });
            e.clipboardData = { setData: (_t, v) => (copied = v) };
            document.activeElement.dispatchEvent(e);
            return e.defaultPrevented;
        });
        expect(await copyText('длинный текст')).toBe(true);
        expect(copied).toBe('длинный текст');
        expect(document.activeElement).toBe(input);
        expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3]);
        expect(document.querySelector('textarea')).toBeNull();
    });

    it('неудача и пустой текст названы по-разному', async () => {
        clip = undefined;
        document.execCommand = vi.fn(() => false);
        expect(await copyToClipboard('т')).toBe(false);
        expect(show).toHaveBeenLastCalledWith('Не удалось скопировать', 'error', 3000);
        expect(await copyToClipboard('  ')).toBe(false);
        expect(show).toHaveBeenLastCalledWith('Нечего копировать', 'info', 3000);
    });

    it('вставка: null, если браузер не разрешил', async () => {
        expect(await readClipboardText()).toBe('x');
        clip = undefined;
        expect(await readClipboardText()).toBeNull();
    });
});
