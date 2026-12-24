'use strict';

/**
 * «Мои образы»: оформление, которое человек сохранил под своим именем.
 * Хранятся одной записью в хранилище preferences — поэтому входят в резервную копию базы.
 * Чистые функции (sanitizeMyLooks, nextLookName, …) не зависят от DOM и базы.
 */

import { sanitizeFontSettings } from './font-settings.js';
import { getFromIndexedDB, saveToIndexedDB } from '../db/indexeddb.js';

export const MY_LOOKS_ID = 'myLooks';
export const MAX_MY_LOOKS = 12;
export const MAX_NAME = 30;

export const cleanLookName = (name) =>
    String(name ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_NAME)
        .trim();

/** Имя для нового образа: «Мой образ», «Мой образ 2», … */
export function nextLookName(looks) {
    const taken = new Set(looks.map((l) => l.name));
    if (!taken.has('Мой образ')) return 'Мой образ';
    let n = 2;
    while (taken.has(`Мой образ ${n}`)) n++;
    return `Мой образ ${n}`;
}

/**
 * Приводит прочитанное из базы или файла к списку образов: лишнее отбрасывается.
 * @param {unknown} raw
 * @param {(src: any) => Record<string, any>} pickAppearance проверка набора оформления
 */
export function sanitizeMyLooks(raw, pickAppearance) {
    if (!Array.isArray(raw)) return [];
    const ids = new Set();
    const out = [];
    for (const item of raw) {
        const name = cleanLookName(item?.name);
        if (!name || !item.appearance || typeof item.appearance !== 'object') continue;
        let id = typeof item.id === 'string' && /^[\w-]{1,40}$/.test(item.id) ? item.id : '';
        if (!id || ids.has(id)) id = newLookId();
        ids.add(id);
        out.push({
            id,
            name,
            appearance: pickAppearance(item.appearance),
            fonts: sanitizeFontSettings(item.fonts),
        });
        if (out.length === MAX_MY_LOOKS) break;
    }
    return out;
}

let counter = 0;
export function newLookId() {
    return `my-${Date.now().toString(36)}-${(counter++).toString(36)}`;
}

/** Добавляет образы из файла: одинаковые (имя и вид) не повторяются. */
export function mergeMyLooks(current, incoming) {
    const key = (l) => JSON.stringify([l.name, l.appearance, l.fonts]);
    const known = new Set(current.map(key));
    const ids = new Set(current.map((l) => l.id));
    const added = incoming
        .filter((l) => !known.has(key(l)))
        .map((l) => (ids.has(l.id) ? { ...l, id: newLookId() } : l));
    const free = Math.max(0, MAX_MY_LOOKS - current.length);
    return { looks: [...current, ...added.slice(0, free)], added: Math.min(free, added.length) };
}

export async function readMyLooks(pickAppearance) {
    const record = await getFromIndexedDB('preferences', MY_LOOKS_ID);
    return sanitizeMyLooks(record?.value, pickAppearance);
}

export async function writeMyLooks(looks) {
    await saveToIndexedDB('preferences', { id: MY_LOOKS_ID, value: looks });
}
