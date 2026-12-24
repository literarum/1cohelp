'use strict';

/**
 * Фоновый поток нейросетевой модели смысла предложений (novice-bert.js): загрузка файлов
 * модели и векторы текстов без задержки интерфейса. Потоков может быть несколько (векторы
 * базы считаются параллельно); кэш векторов ведёт основной поток (novice-neural.js).
 * Протокол (каждый ответ несёт id запроса):
 *   { op:'init', id, store }               → { type:'status', id, info|null }
 *   { op:'import', id, store, files }      → { type:'progress', id, step } … { type:'status', id, info }
 *   { op:'builtin', id, store, url }        → { type:'progress', id, loaded, total } … { type:'status', id, info }
 *   { op:'remove', id, store }             → { type:'status', id, info:null }
 *   { op:'embed', id, texts, maxLen, kind } → { type:'vectors', id, dim, data }
 *   ошибка — { type:'error', id, message }.
 * store — { name, modelUrl, vecUrl }: адреса в Cache Storage строит основной поток.
 */

import { loadBert, packBert, parseSafetensors } from './novice-bert.js';
import { identifyModelFiles } from './novice-neural-files.js';

let model = null;

async function readBuffer(store, url) {
    if (typeof caches === 'undefined') return null;
    const res = await (await caches.open(store.name)).match(url);
    return res ? res.arrayBuffer() : null;
}

async function writeBuffer(store, url, buf) {
    if (typeof caches === 'undefined') return;
    await (
        await caches.open(store.name)
    ).put(url, new Response(buf, { headers: { 'content-type': 'application/octet-stream' } }));
}

const handlers = {
    async init(msg) {
        if (!model) {
            const buf = await readBuffer(msg.store, msg.store.modelUrl);
            if (buf) model = loadBert(buf);
        }
        return { type: 'status', info: model?.info || null };
    },
    async import(msg) {
        const post = (step) => self.postMessage({ type: 'progress', id: msg.id, step });
        post('Проверяю файлы модели…');
        const f = identifyModelFiles(msg.files);
        post('Читаю веса…');
        const tensors = parseSafetensors(f.weights);
        post('Сжимаю таблицу векторов…');
        const packed = packBert({
            tensors,
            config: f.config,
            vocabText: f.vocab,
            tokenizerConfig: f.tokenizerConfig,
            pooling: f.pooling,
            name: f.name,
        });
        post('Проверяю модель…');
        const test = loadBert(packed);
        const v = test.embed('проверка модели');
        if (!v.every(Number.isFinite)) throw new Error('Модель выдаёт неверные числа');
        post('Сохраняю…');
        await writeBuffer(msg.store, msg.store.modelUrl, packed);
        model = test;
        return { type: 'status', info: model.info };
    },
    /** Встроенная модель: файл приложения → Cache Storage (дальше — без сети). */
    async builtin(msg) {
        const res = await fetch(msg.url);
        if (!res.ok) throw new Error(`Файл модели недоступен (${res.status})`);
        const total = Number(res.headers.get('content-length')) || 0;
        const parts = [];
        let loaded = 0;
        let shown = 0;
        const reader = res.body.getReader();
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            parts.push(value);
            loaded += value.length;
            if (loaded - shown > 1e6) {
                shown = loaded;
                self.postMessage({ type: 'progress', id: msg.id, loaded, total });
            }
        }
        const buf = new Uint8Array(loaded);
        let o = 0;
        for (const p of parts) {
            buf.set(p, o);
            o += p.length;
        }
        const next = loadBert(buf.buffer);
        if (!next.embed('проверка модели', 128, 'query').every(Number.isFinite))
            throw new Error('Модель выдаёт неверные числа');
        // Нет места в хранилище — модель поработает до закрытия вкладки.
        await writeBuffer(msg.store, msg.store.modelUrl, buf.buffer).catch(() => {});
        model = next;
        return { type: 'status', info: model.info };
    },
    async remove(msg) {
        model = null;
        if (typeof caches !== 'undefined') {
            const c = await caches.open(msg.store.name);
            await c.delete(msg.store.modelUrl);
            await c.delete(msg.store.vecUrl);
        }
        return { type: 'status', info: null };
    },
    async embed(msg) {
        if (!model) throw new Error('Модель не загружена');
        const texts = msg.texts || [];
        const dim = model.dim;
        const data = new Float32Array(texts.length * dim);
        for (let i = 0; i < texts.length; i++) {
            const text = String(texts[i] ?? '');
            if (text.trim()) 
                data.set(model.embed(text, msg.maxLen || 128, msg.kind || 'passage'), i * dim);
        }
        return { type: 'vectors', dim, data, transfer: [data.buffer] };
    },
};

self.onmessage = async (e) => {
    const msg = e.data || {};
    const fn = handlers[msg.op];
    if (!fn) return;
    try {
        const { transfer, ...res } = await fn(msg);
        self.postMessage({ ...res, id: msg.id }, transfer || []);
    } catch (err) {
        self.postMessage({ type: 'error', id: msg.id, message: String(err?.message || err) });
    }
};
