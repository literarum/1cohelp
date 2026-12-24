// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadBert, packBert, parseSafetensors } from './novice-bert.js';
import { createNeuralEngine } from './novice-neural.js';
import {
    BUILTIN_MODEL,
    modelChip,
    modelKind,
    modelName,
    probeModel,
    readModelHeader,
    storageVerdict,
    weakerThanBuiltin,
} from './novice-model-info.js';

const file = (p) => {
    const b = readFileSync(resolve(__dirname, '../../..', p));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};
const DIR = 'scripts/fixtures/tiny-bert/';
const text = (n) => new TextDecoder().decode(file(DIR + n));
/** Как упаковывала прежняя версия помощника, когда имени в config.json нет. */
const oldModel = () =>
    packBert({
        tensors: parseSafetensors(file(`${DIR}model.safetensors`)),
        config: JSON.parse(text('config.json')),
        vocabText: text('vocab.txt'),
        name: 'BERT',
    });

/** Хранилище браузера с одной записью модели; фоновый поток — настоящий код. */
async function engineWith(buf, headers = {}) {
    const store = new Map();
    if (buf) store.set('m', new Response(buf, { headers }));
    globalThis.caches = {
        open: async () => ({
            match: async (u) => store.get(u)?.clone(),
            put: async (u, r) => void store.set(u, r),
            delete: async (u) => store.delete(u),
        }),
    };
    const w = { onmessage: null, terminate() {} };
    globalThis.self = { postMessage: (m) => setTimeout(() => w.onmessage({ data: m }), 0) };
    const { vi } = await import('vitest');
    vi.resetModules();
    await import('./novice-neural-worker.js');
    const handle = globalThis.self.onmessage;
    w.postMessage = (data) => handle({ data });
    return createNeuralEngine({ name: 'x', modelUrl: 'm', vecUrl: 'v' }, () => w, { workers: 1 });
}

describe('паспорт модели', () => {
    it('встроенная модель: описание в коде совпадает с файлом приложения', () => {
        const buf = file('assets/novice-model/e5-ru.bin');
        const head = readModelHeader(buf);
        expect(buf.byteLength).toBe(BUILTIN_MODEL.bytes);
        expect(createHash('sha256').update(Buffer.from(buf)).digest('hex')).toBe(
            BUILTIN_MODEL.sha256,
        );
        for (const f of ['name', 'hidden', 'layers', 'vocab'])
            expect(head[f]).toBe(BUILTIN_MODEL[f]);
        expect(head.complete).toBe(true);
    });

    it('модель, загруженная прежней версией (без даты и имени), определяется по содержимому', async () => {
        const eng = await engineWith(oldModel(), { 'content-type': 'application/octet-stream' });
        expect((await eng.status()).hidden).toBe(32);
        const r = await eng.inspect();
        expect(r).toMatchObject({ stored: true, readable: true, savedAt: '' });
        expect(r.header.complete).toBe(true);
        expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(storageVerdict(r)).toEqual({ ok: true, text: 'Файл целый' });
        expect(modelKind(eng.info)).toBe('own');
    });

    it('оборванный файл — не «модели нет», а названная причина', async () => {
        const eng = await engineWith(oldModel().slice(0, 4000));
        expect(await eng.status()).toBeNull();
        expect(eng.problem).toBeTruthy();
        const r = await eng.inspect();
        expect(r.stored).toBe(true);
        expect(storageVerdict(r).ok).toBe(false);
        expect(modelChip({ info: null, error: eng.problem }).text).toBe('ИИ: не работает');
    });

    it('посторонний файл и пустое хранилище различаются', async () => {
        const bad = await engineWith(new ArrayBuffer(64));
        await bad.status();
        expect(storageVerdict(await bad.inspect()).text).toMatch(/повреждён/);
        const none = await engineWith(null);
        expect(await none.status()).toBeNull();
        expect(none.problem).toBe('');
        expect(storageVerdict(await none.inspect()).text).toMatch(/модели нет/);
    });

    it('имя без config: известная архитектура узнаётся по размерам', () => {
        const tiny2 = { name: 'BERT', hidden: 312, layers: 3, vocab: 83828 };
        expect(modelName(tiny2)).toEqual({ name: 'rubert-tiny2', guessed: true });
        expect(modelName({ ...tiny2, name: 'my-model' })).toEqual({
            name: 'my-model',
            guessed: false,
        });
        expect(weakerThanBuiltin(tiny2)).toBe(true);
        expect(weakerThanBuiltin({ hidden: 768, layers: 12 })).toBe(false);
        expect(weakerThanBuiltin({ ...BUILTIN_MODEL, builtin: true })).toBe(false);
    });

    it('встроенная модель прежней версии отличается от нынешней', () => {
        expect(modelKind(null)).toBe('none');
        expect(modelKind({ ...BUILTIN_MODEL, builtin: true })).toBe('builtin');
        expect(modelKind({ ...BUILTIN_MODEL, bytes: 1, builtin: true })).toBe('builtin-old');
    });
});

describe('проверка модели делом', () => {
    it('случайная модель проверку смысла не проходит уверенно, сбой чисел виден', async () => {
        const nan = await probeModel(async (t) => t.map(() => new Float32Array([NaN])));
        expect(nan).toMatchObject({ passed: 0, ok: false });
    });

    it('встроенная модель проходит', async () => {
        const m = loadBert(file('assets/novice-model/e5-ru.bin'));
        const r = await probeModel(async (t, kind) => t.map((x) => m.embed(x, 128, kind)));
        expect(r.passed).toBe(r.total);
        expect(r.ok).toBe(true);
    });
});
