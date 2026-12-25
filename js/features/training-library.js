/**
 * Библиотека наставника: любые файлы в базе приложения. Файлы, пришедшие ученику вместе с
 * тестом, лежат здесь же с пометкой received и открываются только со страницы теста.
 */

import { base64ToBlob } from '../utils/helpers.js';
import { readAsBase64 } from '../services/files.js';
import {
    deleteFromIndexedDB,
    getAllFromIndexedDB,
    getFromIndexedDB,
    saveToIndexedDB,
} from '../db/indexeddb.js';

const STORE = 'mentorLibrary';
export const MAX_FILE = 50 * 1024 * 1024;

const newId = () => `file-${crypto.randomUUID()}`;
const text = (x, max = 300) =>
    String(x ?? '')
        .trim()
        .slice(0, max);

export async function listFiles({ received = false } = {}) {
    const all = (await getAllFromIndexedDB(STORE)) || [];
    return all
        .filter((f) => f?.id && !!f.received === received)
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

export const getFile = (id) => getFromIndexedDB(STORE, id);
export const deleteFile = (id) => deleteFromIndexedDB(STORE, id);

export async function addFile(file, folder = '') {
    if (!file.size) throw new Error(`Файл «${file.name}» пустой`);
    if (file.size > MAX_FILE) throw new Error(`Файл «${file.name}» больше 50 МБ`);
    const now = new Date().toISOString();
    const record = {
        id: newId(),
        name: text(file.name) || 'Файл',
        type: text(file.type, 120),
        size: file.size,
        folder: text(folder, 80),
        note: '',
        blob: file.slice(0, file.size, file.type),
        createdAt: now,
        updatedAt: now,
    };
    await saveToIndexedDB(STORE, record);
    return record;
}

export async function updateFile(id, change) {
    const record = await getFile(id);
    if (!record) throw new Error('Файл не найден');
    const next = {
        ...record,
        name: text(change.name) || record.name,
        folder: text(change.folder, 80),
        note: text(change.note, 1000),
        updatedAt: new Date().toISOString(),
    };
    await saveToIndexedDB(STORE, next);
    return next;
}

/** Файлы для передачи внутри JSON. */
export async function packFiles(ids) {
    const out = [];
    for (const id of new Set(ids)) {
        const f = await getFile(id);
        if (!f?.blob) continue;
        const { name, type, size } = f;
        out.push({ id, name, type, size, base64: await readAsBase64(f.blob) });
    }
    return out;
}

/** Файлы из полученного комплекта: те же id, чтобы ссылки из тестов работали. */
export async function receiveFiles(list) {
    let saved = 0;
    for (const f of Array.isArray(list) ? list : []) {
        if (!/^file-[\w-]{4,60}$/.test(String(f?.id)) || typeof f.base64 !== 'string') continue;
        const known = await getFile(f.id);
        if (known && !known.received) continue;
        const blob = base64ToBlob(f.base64, text(f.type, 120));
        if (!(blob instanceof Blob) || !blob.size || blob.size > MAX_FILE) continue;
        const now = new Date().toISOString();
        await saveToIndexedDB(STORE, {
            id: f.id,
            name: text(f.name) || 'Файл',
            type: text(f.type, 120),
            size: blob.size,
            folder: '',
            note: '',
            blob,
            received: true,
            createdAt: known?.createdAt || now,
            updatedAt: now,
        });
        saved += 1;
    }
    return saved;
}

const KINDS = [
    [/^image\//, /\.(png|jpe?g|gif|webp|bmp|svg)$/i, 'fa-file-image'],
    [/pdf$/, /\.pdf$/i, 'fa-file-pdf'],
    [/word|opendocument\.text/, /\.(docx?|odt|rtf)$/i, 'fa-file-word'],
    [/excel|spreadsheet|csv/, /\.(xlsx?|ods|csv)$/i, 'fa-file-excel'],
    [/powerpoint|presentation/, /\.(pptx?|odp)$/i, 'fa-file-powerpoint'],
    [/^video\//, /\.(mp4|webm|mov|avi|mkv)$/i, 'fa-file-video'],
    [/^audio\//, /\.(mp3|wav|ogg|m4a)$/i, 'fa-file-audio'],
    [/zip|compressed/, /\.(zip|rar|7z)$/i, 'fa-file-zipper'],
    [/^text\//, /\.(txt|md|log|xml|json)$/i, 'fa-file-lines'],
];
export const fileIcon = (f) =>
    KINDS.find(([type, ext]) => type.test(f.type || '') || ext.test(f.name || ''))?.[2] ||
    'fa-file';

/** Браузер покажет такой файл сам, остальные — только скачать. HTML и SVG не открываем: в них может быть код. */
export const canPreview = (f) =>
    /^(image\/(png|jpe?g|gif|webp|bmp)|application\/pdf|video\/|audio\/|text\/plain)/.test(
        f.type || '',
    );
