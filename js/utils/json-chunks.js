'use strict';

/**
 * Большой JSON частями. JSON.stringify на базе в десятки мегабайт держит страницу сотни
 * миллисекунд подряд; здесь та же строка выдаётся кусками, а между кусками интерфейс отвечает.
 */

/** Короткие массивы разбираются поэлементно; в длинных за раз берётся столько же и больше. */
const ARRAY_STEP = 50;
/** Желаемый размер куска: мельче — берём больше элементов за раз, крупнее — меньше. */
const CHUNK_CHARS = 32768;
/** Мелкие куски соединяются до этой длины, крупные делятся по ней. */
const JOIN_CHARS = 65536;
/** Глубже этого уровня значения сериализуются целиком. */
const MAX_DEPTH = 4;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Отдать управление браузеру. */
export function pause() {
    if (typeof globalThis.scheduler?.yield === 'function') return globalThis.scheduler.yield();
    return new Promise((r) => setTimeout(r, 0));
}

const isPlain = (v) =>
    v !== null &&
    typeof v === 'object' &&
    typeof v.toJSON !== 'function' &&
    [Object.prototype, null].includes(Object.getPrototypeOf(v));

/**
 * Куски, которые вместе дают ровно JSON.stringify(value).
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {Generator<string>}
 */
export function* jsonChunks(value, depth = 0) {
    if (depth < MAX_DEPTH && Array.isArray(value) && value.length) {
        const nested = depth < MAX_DEPTH - 1 && value.length <= ARRAY_STEP;
        yield '[';
        if (nested) {
            for (let i = 0; i < value.length; i++) {
                if (i) yield ',';
                yield* jsonChunks(value[i] === undefined ? null : value[i], depth + 1);
            }
        } else {
            let step = 1;
            for (let i = 0; i < value.length; ) {
                const part = JSON.stringify(value.slice(i, i + step));
                yield (i ? ',' : '') + part.slice(1, -1);
                i += step;
                if (part.length < CHUNK_CHARS) step *= 2;
                else if (part.length > CHUNK_CHARS * 2) step = Math.max(1, step >> 1);
            }
        }
        yield ']';
        return;
    }
    if (depth < MAX_DEPTH && isPlain(value)) {
        let first = true;
        yield '{';
        for (const key of Object.keys(value)) {
            const v = value[key];
            if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
            yield `${first ? '' : ','}${JSON.stringify(key)}:`;
            first = false;
            yield* jsonChunks(v, depth + 1);
        }
        yield '}';
        return;
    }
    yield JSON.stringify(value) ?? 'null';
}

/**
 * Пройти куски, уступая браузеру каждые sliceMs.
 * @param {unknown} value
 * @param {(chunk: string) => void} onChunk
 */
export async function eachJsonChunk(value, onChunk, sliceMs = 12) {
    let t = now();
    for (const chunk of jsonChunks(value)) {
        for (let at = 0; at < chunk.length; ) {
            let end = Math.min(chunk.length, at + JOIN_CHARS);
            // Не разрезать символ из двух половин (эмодзи).
            if (end < chunk.length && /[\ud800-\udbff]/.test(chunk[end - 1])) end++;
            onChunk(at || end < chunk.length ? chunk.slice(at, end) : chunk);
            at = end;
            if (now() - t > sliceMs) {
                await pause();
                t = now();
            }
        }
    }
}

/** JSON в UTF-8 частями: для Blob, Response или подсчёта хэша. */
export async function jsonBytes(value) {
    const encoder = new TextEncoder();
    const parts = [];
    let buf = '';
    const flush = () => {
        if (buf) parts.push(encoder.encode(buf));
        buf = '';
    };
    await eachJsonChunk(value, (c) => {
        buf += c;
        if (buf.length > JOIN_CHARS) flush();
    });
    flush();
    return parts;
}

/** Один массив байтов из частей. */
export function concatBytes(parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
}
