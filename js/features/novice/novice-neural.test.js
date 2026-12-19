// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { advise, attachNeural, buildKnowledge, neuralText } from './novice-knowledge.js';
import { calibrate, createNeuralEngine } from './novice-neural.js';
import { loadBert, packBert, parseSafetensors } from './novice-bert.js';

/**
 * Вымышленная база: материал о ненайденном ключевом носителе (с причиной и решением) и
 * посторонние. Заметки специалиста говорят о том же другими словами — общих слов нет.
 */
function deps() {
    const stores = {
        bookmarks: [
            {
                id: 1,
                title: 'Ключевой носитель не обнаружен',
                description:
                    'Ошибка: «Ключевой носитель не обнаружен».\nПричина: не установлен драйвер токена.\nРешение: переустановите драйвер и подключите токен в другой USB-порт.',
            },
            {
                id: 2,
                title: 'Продление тарифа',
                description: 'Тариф продлевается в личном кабинете после оплаты счёта.',
            },
            {
                id: 3,
                title: 'Печать квитанций',
                description: 'Квитанции печатаются из журнала документов кнопкой «Печать».',
            },
        ],
    };
    return { starter: false, getAll: async (s) => stores[s] || [], getOne: async () => null };
}

const NOTES = 'компьютер не видит флешку с ЭЦП';

/**
 * Модель-заглушка с заданным «смыслом»: тексты про носитель и флешку — один вектор, прочие —
 * свои, далёкие. Проверяет логику подключения, а не саму нейросеть.
 */
function fakeEngine() {
    const DIM = 8;
    const vec = (text) => {
        const v = new Float32Array(DIM);
        if (/носител|флешк/i.test(text)) v[0] = 1;
        else {
            let h = 7;
            for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
            v[1 + (h % (DIM - 1))] = 1;
        }
        return v;
    };
    const calls = [];
    return {
        calls,
        async status() {
            return { name: 'заглушка', hidden: DIM };
        },
        async embed(texts, opts) {
            calls.push({ n: texts.length, cache: opts?.cache });
            opts?.onProgress?.({ done: texts.length, total: texts.length });
            return texts.map(vec);
        },
        async embedQuery(text) {
            return vec(text);
        },
    };
}

describe('нейросетевая модель в подсказках', () => {
    it('без вектора заметок — как раньше; с ним — материал и причина по смыслу', async () => {
        const k = await buildKnowledge(deps());
        const plain = advise(k, { notes: NOTES });
        expect(plain.materials.map((m) => m.title)).not.toContain('Ключевой носитель не обнаружен');

        const eng = fakeEngine();
        const progress = [];
        expect(await attachNeural(k, eng, { onProgress: (p) => progress.push(p) })).toBe(true);
        expect(k.neural.mat.keys.length).toBe(3);
        expect(k.neural.graph.keys.length).toBeGreaterThan(0);
        expect(progress.at(-1).done).toBe(progress.at(-1).total);
        // Тексты базы запоминаются (кэш векторов).
        expect(eng.calls.every((c) => c.cache)).toBe(true);

        const vec = await eng.embedQuery(neuralText(NOTES));
        const a = advise(k, { notes: NOTES, neuralQuery: { text: neuralText(NOTES), vec } });
        const m = a.materials.find((x) => x.title === 'Ключевой носитель не обнаружен');
        expect(m).toBeTruthy();
        expect(m.why).toContain('по смыслу');
        expect(a.causes[0]?.cause).toMatch(/драйвер/);
        expect(a.causes[0].why).toContain('по смыслу');
        // Посторонние материалы смыслом не поднимаются.
        expect(a.materials.map((x) => x.title)).not.toContain('Продление тарифа');
    });

    it('вектор от других заметок не используется', async () => {
        const k = await buildKnowledge(deps());
        const eng = fakeEngine();
        await attachNeural(k, eng);
        const vec = await eng.embedQuery('флешка');
        const a = advise(k, { notes: NOTES, neuralQuery: { text: 'другие заметки', vec } });
        expect(a.materials.map((m) => m.title)).not.toContain('Ключевой носитель не обнаружен');
    });

    it('знания пересобраны — подключение прерывается', async () => {
        const k = await buildKnowledge(deps());
        expect(await attachNeural(k, fakeEngine(), { isStale: () => true })).toBe(false);
        expect(k.neural).toBeUndefined();
    });

    it('части базы подключаются по готовности: сначала симптомы ошибок', async () => {
        const k = await buildKnowledge(deps());
        const seen = [];
        await attachNeural(k, fakeEngine(), {
            onPart: (name) =>
                seen.push([name, !!k.neural?.graph, !!k.neural?.mat, k.neural?.partial]),
        });
        expect(seen[0]).toEqual(['graph', true, false, true]);
        expect(seen[1].slice(0, 3)).toEqual(['mat', true, true]);
        expect(seen.at(-1)[3]).toBe(false);
        // Пока материалы не прочитаны, подсказки работают без них.
        const k2 = await buildKnowledge(deps());
        const eng = fakeEngine();
        await attachNeural(k2, eng, { onPart: () => {}, isStale: () => !!k2.neural?.graph });
        expect(k2.neural.mat).toBeNull();
        const vec = await eng.embedQuery(neuralText(NOTES));
        const a = advise(k2, { notes: NOTES, neuralQuery: { text: neuralText(NOTES), vec } });
        expect(a.materials).toBeTruthy();
    });

    it('дообучение: пар мало — слой не включается, итог виден', async () => {
        const k = await buildKnowledge(deps());
        await attachNeural(k, fakeEngine());
        expect(k.neural.tune).toBeTruthy();
        expect(k.neural.tune.on).toBe(false);
        expect(k.neural.mat.adapter).toBeUndefined();
        // Без дообучения — как раньше.
        const k2 = await buildKnowledge(deps());
        await attachNeural(k2, fakeEngine(), { adapter: false });
        expect(k2.neural.tune).toBeNull();
    });

    it('модели нет — ничего не меняется', async () => {
        const k = await buildKnowledge(deps());
        const none = { status: async () => null };
        expect(await attachNeural(k, none)).toBe(false);
    });
});

describe('пороги по данным', () => {
    it('квантили по случайным парам, устойчиво', () => {
        const vecs = Array.from({ length: 200 }, (_, i) => {
            const v = new Float32Array(4);
            v[0] = Math.cos(i);
            v[1] = Math.sin(i);
            v[2] = 0.3;
            const n = Math.hypot(...v);
            return v.map((x) => x / n);
        });
        const a = calibrate(vecs);
        expect(a).toEqual(calibrate(vecs));
        expect(a.q90).toBeLessThanOrEqual(a.q99);
        expect(a.q99).toBeLessThanOrEqual(a.q998);
        expect(calibrate([])).toEqual({ q90: 0.7, q99: 0.8, q998: 0.88 });
    });
});

describe('движок: протокол с фоновым потоком', () => {
    // Фоновый поток-заглушка отвечает так же, как novice-neural-worker.js, на настоящей
    // маленькой модели BERT (scripts/fixtures/tiny-bert).
    const DIR = resolve(__dirname, '../../../scripts/fixtures/tiny-bert');
    const read = (n) => {
        const b = readFileSync(resolve(DIR, n));
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    };
    const model = loadBert(
        packBert({
            tensors: parseSafetensors(read('model.safetensors')),
            config: JSON.parse(new TextDecoder().decode(read('config.json'))),
            vocabText: new TextDecoder().decode(read('vocab.txt')),
        }),
    );
    let embedCalls = 0;
    const workers = [];
    const fakeWorker = () => {
        const w = {
            onmessage: null,
            texts: 0,
            postMessage(msg) {
                const reply = (data) =>
                    setTimeout(() => w.onmessage({ data: { ...data, id: msg.id } }), 1);
                if (msg.op === 'init') reply({ type: 'status', info: model.info });
                else if (msg.op === 'embed') {
                    embedCalls++;
                    w.texts += msg.texts.length;
                    const data = new Float32Array(msg.texts.length * model.dim);
                    msg.texts.forEach((t, i) => data.set(model.embed(t), i * model.dim));
                    reply({ type: 'vectors', dim: model.dim, data });
                } else if (msg.op === 'remove') reply({ type: 'status', info: null });
                else reply({ type: 'error', message: 'нет такой операции' });
            },
            terminate() {},
        };
        workers.push(w);
        return w;
    };
    const memoryIO = () => {
        let saved = null;
        return {
            read: async () => saved,
            write: async (buf) => {
                saved = buf;
            },
        };
    };

    it('статус, векторы с ходом работы, кэш, удаление', async () => {
        embedCalls = 0;
        const eng = createNeuralEngine({ name: 'x', modelUrl: 'm', vecUrl: 'v' }, fakeWorker, {
            workers: 1,
            cacheIO: memoryIO(),
        });
        const changes = [];
        eng.onChange((i) => changes.push(i));
        expect((await eng.status()).name).toBe('tiny-random-bert');
        const seen = [];
        const vecs = await eng.embed(['ошибка', 'ключ не найден'], {
            onProgress: (p) => seen.push(p.done),
        });
        expect(vecs).toHaveLength(2);
        expect(vecs[0]).toHaveLength(32);
        expect(Math.hypot(...vecs[1])).toBeCloseTo(1, 5);
        expect(seen).toEqual([0, 2]);
        // Второй раз — из кэша (8 бит: совпадение до тысячных), поток не нужен.
        const calls = embedCalls;
        const again = await eng.embed(['ошибка', 'ключ не найден']);
        expect(embedCalls).toBe(calls);
        expect(eng.cached).toBe(2);
        for (let j = 0; j < 32; j++) expect(Math.abs(again[0][j] - vecs[0][j])).toBeLessThan(0.01);
        // Заметки не запоминаются.
        const q = await eng.embedQuery('ошибка');
        expect(embedCalls).toBe(calls + 1);
        expect(Array.from(q)).toEqual(Array.from(vecs[0]));
        expect(eng.cached).toBe(2);
        await eng.remove();
        expect(eng.info).toBeNull();
        expect(changes.map((i) => i?.name ?? null)).toEqual(['tiny-random-bert', null]);
    });

    it('векторы базы считаются в нескольких потоках, порядок сохраняется', async () => {
        workers.length = 0;
        const eng = createNeuralEngine({ name: 'x', modelUrl: 'm', vecUrl: 'v' }, fakeWorker, {
            workers: 3,
            cacheIO: memoryIO(),
        });
        await eng.status();
        const texts = Array.from({ length: 200 }, (_, i) => `ошибка ${i} ключ`);
        const vecs = await eng.embed(texts);
        expect(workers.length).toBe(3);
        expect(workers.every((w) => w.texts > 0)).toBe(true);
        expect(Array.from(vecs[137])).toEqual(Array.from(model.embed(texts[137])));
    });

    it('одинаковые тексты считаются один раз', async () => {
        workers.length = 0;
        const eng = createNeuralEngine({ name: 'x', modelUrl: 'm', vecUrl: 'v' }, fakeWorker, {
            workers: 1,
            cacheIO: memoryIO(),
        });
        await eng.status();
        const seen = [];
        const texts = ['ключ не найден', 'ошибка', 'ключ не найден', 'ключ не найден'];
        const vecs = await eng.embed(texts, { onProgress: (p) => seen.push(p.done) });
        expect(workers[0].texts).toBe(2);
        expect(Array.from(vecs[3])).toEqual(Array.from(vecs[0]));
        expect(seen).toEqual([0, 4]);
    });

    it('ошибка потока — отказ промиса', async () => {
        const eng = createNeuralEngine({ name: 'x', modelUrl: 'm', vecUrl: 'v' }, fakeWorker, {
            cacheIO: memoryIO(),
        });
        await expect(eng.importFiles([])).rejects.toThrow(/нет такой операции/);
    });
});
