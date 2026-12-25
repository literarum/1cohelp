import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as sc from './screenshots.js';

const png = (n = 1) => new Blob([new Uint8Array(n)], { type: 'image/png' });
let n = 0;
let size;
let toBlob;
let canvases;

beforeEach(() => {
    n = 0;
    size = { w: 1600, h: 900 };
    canvases = [];
    URL.createObjectURL = vi.fn(() => `blob:${++n}`);
    URL.revokeObjectURL = vi.fn();
    globalThis.Image = class {
        set src(v) {
            this.naturalWidth = size.w;
            this.naturalHeight = size.h;
            this.width = size.w;
            this.height = size.h;
            queueMicrotask(() => (size.fail ? this.onerror?.() : this.onload?.()));
            this._v = v;
        }
    };
    toBlob = vi.fn((cb, type) => cb(new Blob(['x'], { type })));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function () {
        canvases.push(this);
        return { drawImage: vi.fn() };
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((...a) => toBlob(...a));
});
afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe('снимки экрана: обработка файла', () => {
    it.each([
        [1600, 900, 1280, 720],
        [1000, 2048, 500, 1024],
        [640, 480, 640, 480],
    ])('%i×%i → %i×%i, пропорции сохраняются', async (w, h, W, H) => {
        size = { w, h };
        const out = await sc.processImageFile(png());
        expect([canvases[0].width, canvases[0].height]).toEqual([W, H]);
        expect(out.type).toBe('image/webp');
    });

    it('нет WebP — сохраняется JPEG, нет ничего — ошибка', async () => {
        toBlob = vi.fn((cb, type) => cb(type === 'image/webp' ? null : new Blob(['x'], { type })));
        expect((await sc.processImageFile(png())).type).toBe('image/jpeg');
        toBlob = vi.fn((cb) => cb(null));
        await expect(sc.processImageFile(png())).rejects.toThrow();
    });

    it('не файл, битое и пустое изображение — понятная ошибка', async () => {
        await expect(sc.processImageFile('x')).rejects.toThrow();
        size = { fail: true };
        await expect(sc.processImageFile(png())).rejects.toThrow();
        size = { w: 0, h: 0 };
        await expect(sc.processImageFile(png())).rejects.toThrow(/размеры/);
    });

    it('кнопка блокируется на время обработки и возвращается даже при ошибке', async () => {
        const showNotification = vi.fn();
        sc.setScreenshotsDependencies({ showNotification });
        const btn = document.createElement('button');
        btn.innerHTML = '<b>Загрузить</b>';
        await sc.handleImageFileForStepProcessing(
            png(),
            async () => {
                expect(btn.disabled).toBe(true);
                throw new Error('сбой');
            },
            btn,
        );
        expect(btn.disabled).toBe(false);
        expect(btn.innerHTML).toBe('<b>Загрузить</b>');
        expect(showNotification).toHaveBeenCalledWith(expect.stringContaining('сбой'), 'error');
    });
});

describe('снимки экрана: показ', () => {
    it('миниатюры: негодные записи пропущены, щелчок открывает нужный снимок', () => {
        const box = document.createElement('div');
        document.body.append(box);
        const open = vi.fn();
        const shots = [{ id: 1, blob: png(1) }, null, { id: 2 }, { id: 3, blob: png(3) }];
        sc.renderScreenshotThumbnails(box, shots, open);
        const urls = [...box.querySelectorAll('img')].map((i) => i.dataset.objectUrl);
        expect(urls).toHaveLength(2);
        const items = box.querySelectorAll('.view-item');
        expect(items).toHaveLength(2);
        items[1].click();
        expect(open.mock.calls[0][0]).toEqual([shots[0].blob, shots[3].blob]);
        expect(open.mock.calls[0][1]).toBe(1);
        // повторная отрисовка освобождает прежние адреса
        sc.renderScreenshotThumbnails(box, [], open);
        expect(URL.revokeObjectURL.mock.calls.flat().sort()).toEqual([...urls].sort());
    });

    it('список: пустой и с ошибкой данных', () => {
        const box = document.createElement('div');
        sc.renderScreenshotList(box, [], vi.fn());
        expect(box.textContent).toContain('пуст');
        sc.renderScreenshotList(box, null, vi.fn());
        expect(box.textContent).toContain('Ошибка');
    });

    it('новый снимок удаляется из шага, остальные перенумеровываются', () => {
        const step = document.createElement('div');
        const box = document.createElement('div');
        const [a, b, c] = [png(1), png(2), png(3)];
        step._tempScreenshotBlobs = [a, b, c];
        [a, b, c].forEach((x, i) => sc.renderTemporaryThumbnail(x, i, box, step));
        box.children[1].querySelector('.delete-temp-screenshot-btn').click();
        expect(step._tempScreenshotBlobs).toEqual([a, c]);
        box.children[1].querySelector('.delete-temp-screenshot-btn').click();
        expect(step._tempScreenshotBlobs).toEqual([a]);
        expect(box.children).toHaveLength(1);
        expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
    });

    it('кнопка «Изображения»: выключена без снимков, пустая при неверных данных', () => {
        const box = document.createElement('div');
        box.innerHTML = sc.renderScreenshotIcon('a"b', 2, true);
        expect(box.firstElementChild.dataset).toMatchObject({ algorithmId: 'ab', stepIndex: '2' });
        expect(box.firstElementChild.disabled).toBe(false);
        box.innerHTML = sc.renderScreenshotIcon('a', 0);
        expect(box.firstElementChild.disabled).toBe(true);
        expect(sc.renderScreenshotIcon(null, 0, true)).toBe('');
    });
});
