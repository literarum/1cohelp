import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    MIME,
    downloadFile,
    readAsBase64,
    readAsBuffer,
    readAsText,
    safeFileName,
    saveFile,
} from './files.js';

let clicked;
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    clicked = [];
    URL.createObjectURL = vi.fn(() => 'blob:1');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
        clicked.push([this.download, this.isConnected]);
    });
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete window.showSaveFilePicker;
});

const named = (name) => Object.assign(new Error(name), { name });
function picker({ write = async () => {}, open = null } = {}) {
    const w = { write: vi.fn(write), close: vi.fn(async () => {}), abort: vi.fn(async () => {}) };
    window.showSaveFilePicker = vi.fn(async () => {
        if (open) throw open;
        return { createWritable: async () => w };
    });
    return w;
}

describe('скачивание', () => {
    it('ссылка живёт, пока браузер не начал загрузку', () => {
        downloadFile('{}', 'a.json', MIME.json);
        expect(clicked).toEqual([['a.json', true]]);
        expect(document.querySelector('a[download]')).toBeNull();
        vi.advanceTimersByTime(5000);
        expect(URL.revokeObjectURL).not.toHaveBeenCalled();
        vi.advanceTimersByTime(60000);
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1');
    });

    it('имя файла годится для любой системы', () => {
        expect(safeFileName('Отчёт: 1/2 "итог"?.txt')).toBe('Отчёт_ 1_2 _итог_.txt');
        expect(safeFileName('  имя. ')).toBe('имя');
        expect(safeFileName('con.txt')).toBe('_con.txt');
        expect(safeFileName('///')).toBe('file');
        expect(safeFileName('')).toBe('file');
        const long = safeFileName(`${'я'.repeat(300)}.pdf`);
        expect(long).toHaveLength(180);
        expect(long.endsWith('.pdf')).toBe(true);
    });
});

describe('сохранение с выбором места', () => {
    it('записывает туда, куда указал пользователь', async () => {
        const w = picker();
        expect(await saveFile('текст', 'a.txt', { mime: MIME.text })).toBe('saved');
        expect(window.showSaveFilePicker.mock.calls[0][0]).toMatchObject({
            suggestedName: 'a.txt',
            types: [{ accept: { 'text/plain': ['.txt'] } }],
        });
        expect(w.close).toHaveBeenCalled();
        expect(clicked).toEqual([]);
    });

    it('отмена — не ошибка и не скачивание', async () => {
        picker({ open: named('AbortError') });
        expect(await saveFile('т', 'a.txt')).toBe('cancelled');
        expect(clicked).toEqual([]);
    });

    it('окно недоступно (долго готовили данные) — скачивает', async () => {
        picker({ open: named('SecurityError') });
        expect(await saveFile('т', 'a.txt')).toBe('downloaded');
        expect(clicked).toHaveLength(1);
        delete window.showSaveFilePicker;
        expect(await saveFile('т', 'a.txt')).toBe('downloaded');
    });

    it('нет места на диске — ошибка, а недописанное отменено', async () => {
        const w = picker({
            write: async () => {
                throw named('QuotaExceededError');
            },
        });
        await expect(saveFile('т', 'a.txt')).rejects.toThrow('недостаточно места');
        expect(w.abort).toHaveBeenCalled();
        expect(clicked).toEqual([]);
    });
});

describe('чтение', () => {
    it('текст, байты, base64', async () => {
        const b = new Blob(['привет']);
        expect(await readAsText(b)).toBe('привет');
        const share = vi.fn();
        expect((await readAsBuffer(b, share)).byteLength).toBe(12);
        expect(share).toHaveBeenLastCalledWith(1);
        expect(await readAsBase64(new Blob(['abc']))).toBe('YWJj');
        await expect(readAsText(null)).rejects.toThrow('Нет данных');
    });
});
