'use strict';

/**
 * Отображение встроенных изображений закладки (просмотр и редактор).
 *
 * Сохранённая разметка содержит только <figure data-shot="ID" …> без <img>: изображение
 * подставляется при показе из хранилища `screenshots`. Кадрирование неразрушающее —
 * исходный файл не меняется, видимая область задаётся долями (data-crop) и рисуется рамкой
 * с overflow:hidden и абсолютно позиционированным <img>. Так работает во всех браузерах
 * (CSS object-view-box в Safari и Firefox не поддерживается).
 */

import { readFigureModel } from './bookmark-rich-text.js';

export const FIGURE_SELECTOR = 'figure[data-shot], figure[data-shot-temp]';

export function figureKey(fig) {
    const shot = fig?.getAttribute('data-shot');
    if (shot) return `id:${shot}`;
    const temp = fig?.getAttribute('data-shot-temp');
    return temp || '';
}

/**
 * Применяет ширину, выравнивание и кадр к figure. `naturalRatio` — W/H исходника,
 * если data-ratio ещё не записан (старые или только что загружаемые изображения).
 */
/**
 * Геометрия изображения в рамке (чистая функция): кадр (доли исходника), затем поворот на
 * 0/90/180/270° и отражение. Всё в процентах от рамки, поэтому раскладка не зависит от ширины.
 * Отражение выполняется в собственных осях изображения, поворот — вокруг центра рамки.
 * @returns {{ frameRatio: number, img: { width: number, height: number, left: number, top: number, originX: number, originY: number }, transform: string } | null}
 */
export function figureGeometry({ ratio, crop, rotate = 0, flip = '' }) {
    if (!(ratio > 0)) return null;
    const c = crop || { x: 0, y: 0, w: 1, h: 1 };
    const contentRatio = (ratio * c.w) / c.h; // ширина/высота видимой области до поворота
    const quarter = rotate === 90 || rotate === 270;
    const frameRatio = quarter ? 1 / contentRatio : contentRatio;
    // Неповёрнутая область V в процентах рамки (для 90/270 её стороны меняются местами).
    const vw = quarter ? 100 * contentRatio : 100;
    const vh = quarter ? 100 / contentRatio : 100;
    const width = vw / c.w;
    const height = vh / c.h;
    const left = (100 - vw) / 2 - (c.x / c.w) * vw;
    const top = (100 - vh) / 2 - (c.y / c.h) * vh;
    // Центр рамки в координатах изображения (проценты от его размеров).
    const originX = ((50 - left) / width) * 100;
    const originY = ((50 - top) / height) * 100;
    const parts = [];
    if (rotate) parts.push(`rotate(${rotate}deg)`);
    const sx = flip.includes('h') ? -1 : 1;
    const sy = flip.includes('v') ? -1 : 1;
    if (sx !== 1 || sy !== 1) parts.push(`scale(${sx}, ${sy})`);
    const r = (n) => Math.round(n * 10000) / 10000;
    return {
        frameRatio: r(frameRatio),
        img: { width: r(width), height: r(height), left: r(left), top: r(top), originX: r(originX), originY: r(originY) },
        transform: parts.join(' '),
    };
}

export function layoutFigure(fig, naturalRatio = null) {
    const model = readFigureModel(fig);
    const frame = fig.querySelector(':scope > .bm-fig-frame');
    const img = frame?.querySelector('img');
    fig.style.setProperty('--bm-fig-w', `${model.align === 'wide' ? 100 : model.width}%`);
    if (!frame || !img) return model;
    const ratio = model.ratio || naturalRatio || fig._bmNaturalRatio || null;
    const transformed = !!(model.crop || model.rotate || model.flip);
    const geo = transformed && ratio ? figureGeometry({ ratio, ...model }) : null;
    if (geo) {
        frame.classList.add('is-cropped');
        frame.style.aspectRatio = String(geo.frameRatio);
        img.style.width = `${geo.img.width}%`;
        img.style.height = `${geo.img.height}%`;
        img.style.left = `${geo.img.left}%`;
        img.style.top = `${geo.img.top}%`;
        img.style.transformOrigin = geo.transform ? `${geo.img.originX}% ${geo.img.originY}%` : '';
        img.style.transform = geo.transform;
    } else {
        frame.classList.remove('is-cropped');
        frame.style.aspectRatio = ratio ? String(ratio) : '';
        for (const p of ['width', 'height', 'left', 'top', 'transform', 'transform-origin'])
            img.style.removeProperty(p);
    }
    return model;
}

/**
 * Копия изображения, повёрнутая на 90/180/270° и/или отражённая (для полноэкранного просмотра).
 * Исходный файл не меняется. Без поддержки canvas возвращает исходник.
 * @param {Blob} blob
 * @param {number} rotate
 * @param {string} flip
 */
export async function orientImageBlob(blob, rotate = 0, flip = '') {
    if (!(blob instanceof Blob) || (!rotate && !flip)) return blob;
    if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return blob;
    const bmp = await createImageBitmap(blob);
    const quarter = rotate === 90 || rotate === 270;
    const canvas = document.createElement('canvas');
    canvas.width = quarter ? bmp.height : bmp.width;
    canvas.height = quarter ? bmp.width : bmp.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return blob;
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotate * Math.PI) / 180);
    ctx.scale(flip.includes('h') ? -1 : 1, flip.includes('v') ? -1 : 1);
    ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
    bmp.close?.();
    const type = /^image\/(png|jpeg|webp)$/.test(blob.type) ? blob.type : 'image/png';
    return (await new Promise((resolve) => canvas.toBlob(resolve, type, 0.92))) || blob;
}

export function revokeObjectUrlsIn(root) {
    root?.querySelectorAll?.('img[data-object-url]').forEach((img) => {
        try {
            URL.revokeObjectURL(img.dataset.objectUrl);
        } catch {
            /* уже освобождён */
        }
        delete img.dataset.objectUrl;
    });
}

async function defaultLoadShot(id) {
    const { getFromIndexedDB } = await import('../db/indexeddb.js');
    return getFromIndexedDB('screenshots', id);
}

function toBlob(value) {
    if (value instanceof Blob) return value;
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return new Blob([value]);
    return null;
}

/**
 * Подставляет изображения в отрисованное описание закладки (режим просмотра).
 * Клик или Enter открывает полноэкранный просмотр всех встроенных изображений.
 * @returns {Promise<{ids:Set<number>, dispose:Function}>}
 */
export async function hydrateBookmarkFigures(root, options = {}) {
    const loadShot = options.loadShot || defaultLoadShot;
    const openLightbox =
        options.openLightbox ||
        (typeof window !== 'undefined' && typeof window.openLightbox === 'function'
            ? window.openLightbox
            : null);
    const figures = Array.from(root?.querySelectorAll?.('figure[data-shot]') || []);
    const ids = new Set();
    const entries = [];
    await Promise.all(
        figures.map(async (fig) => {
            const id = Number(fig.getAttribute('data-shot'));
            ids.add(id);
            const model = readFigureModel(fig);
            const frame = document.createElement('div');
            frame.className = 'bm-fig-frame';
            fig.prepend(frame);
            let record = null;
            try {
                record = await loadShot(id);
            } catch (e) {
                console.warn('[bookmark-inline-images] Не удалось загрузить изображение', id, e);
            }
            const blob = toBlob(record?.blob);
            if (!blob || !fig.isConnected) {
                frame.classList.add('is-missing');
                frame.setAttribute('role', 'img');
                frame.setAttribute('aria-label', 'Изображение недоступно');
                frame.innerHTML =
                    '<span class="bm-fig-missing"><i class="far fa-image" aria-hidden="true"></i> Изображение недоступно</span>';
                layoutFigure(fig);
                return;
            }
            const img = document.createElement('img');
            const url = URL.createObjectURL(blob);
            img.dataset.objectUrl = url;
            img.alt = model.alt || model.caption || 'Изображение';
            img.decoding = 'async';
            img.draggable = false;
            img.addEventListener(
                'load',
                () => {
                    if (img.naturalHeight) {
                        fig._bmNaturalRatio = img.naturalWidth / img.naturalHeight;
                        layoutFigure(fig);
                    }
                },
                { once: true },
            );
            img.src = url;
            frame.append(img);
            layoutFigure(fig);
            entries.push({ fig, frame, blob });
        }),
    );
    // Порядок просмотра совпадает с порядком в тексте.
    entries.sort((a, b) =>
        a.fig.compareDocumentPosition(b.fig) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    );
    const blobs = entries.map((e) => e.blob);
    // Полноэкранный просмотр показывает изображение так же развёрнутым и отражённым, как в тексте
    // (кадр не применяется: в просмотре виден весь исходник).
    let oriented = null;
    const orientedBlobs = async () => {
        if (!oriented)
            oriented = Promise.all(
                entries.map(({ fig, blob }) => {
                    const m = readFigureModel(fig);
                    return m.rotate || m.flip ? orientImageBlob(blob, m.rotate, m.flip) : blob;
                }),
            );
        return oriented;
    };
    entries.forEach(({ frame }, index) => {
        if (typeof openLightbox !== 'function') return;
        frame.tabIndex = 0;
        frame.setAttribute('role', 'button');
        frame.setAttribute(
            'aria-label',
            `Открыть изображение ${index + 1} из ${entries.length} в полноэкранном просмотре`,
        );
        const open = async () => {
            let list = blobs;
            try {
                list = await orientedBlobs();
            } catch {
                list = blobs;
            }
            openLightbox(list, index);
        };
        frame.addEventListener('click', open);
        frame.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                open();
            }
        });
    });
    return { ids, dispose: () => revokeObjectUrlsIn(root) };
}
