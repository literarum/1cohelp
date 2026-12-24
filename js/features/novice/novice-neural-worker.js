'use strict';

/**
 * Фоновый поток нейросетевой модели смысла предложений (novice-bert.js): загрузка файлов
 * модели и векторы текстов без задержки интерфейса. Потоков может быть несколько (векторы
 * базы считаются параллельно); кэш векторов ведёт основной поток (novice-neural.js).
 * Протокол (каждый ответ несёт id запроса):
 *   { op:'init', id, store }               → { type:'status', id, info|null, problem }
 *   { op:'inspect', id, store }            → { type:'report', id, report }
 *   { op:'import', id, store, files }      → { type:'progress', id, step } … { type:'status', id, info }
 *   { op:'builtin', id, store, url }        → { type:'progress', id, loaded, total } … { type:'status', id, info }
 *   { op:'remove', id, store }             → { type:'status', id, info:null }
 *   { op:'embed', id, texts, maxLen, kind } → { type:'vectors', id, dim, data }
 *   ошибка — { type:'error', id, message }.
 * store — { name, modelUrl, vecUrl }: адреса в Cache Storage строит основной поток.
 */

import { loadBert, packBert, parseSafetensors } from './novice-bert.js';
import { readModelHeader } from './novice-model-info.js';
import { identifyModelFiles } from './novice-neural-files.js';

let model = null;

async function readBuffer(store, url) {
    if (typeof caches === 'undefined') return null;
    const res = await (await caches.open(store.name)).match(url);
    return res ? res.arrayBuffer() : null;
}

/** Когда модель записана в браузер (у загруженных до версии 4.25 этой отметки нет). */
const SAVED_AT = 'x-saved-at';

async function writeBuffer(store, url, buf) {
    if (typeof caches === 'undefined') return;
    await (
        await caches.open(store.name)
    ).put(
        url,
        new Response(buf, {
            headers: {
                'content-type': 'application/octet-stream',
                [SAVED_AT]: new Date().toISOString(),
            },
        }),
    );
}

async function sha256(buf) {
    if (!globalThis.crypto?.subtle) return null;
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
    return [...d].map((x) => x.toString(16).padStart(2, '0')).join('');
}

const handlers = {
    async init(msg) {
        // Модель в браузере есть, но не читается (обрыв записи, старый браузер) — это не то же
        // самое, что «модели нет»: причина уходит в problem.
        let problem = '';
        if (!model) {
            const buf = await readBuffer(msg.store, msg.store.modelUrl);
            if (buf)
                try {
                    model = loadBert(buf);
                } catch (err) {
                    problem = String(err?.message || err);
                }
        }
        return { type: 'status', info: model?.info || null, problem };
    },
    /** Паспорт того, что лежит в браузере, — по содержимому файла, а не по записям о нём. */
    async inspect(msg) {
        const res =
            typeof caches === 'undefined'
                ? null
                : await (await caches.open(msg.store.name)).match(msg.store.modelUrl);
        const report = {
            active: model?.info || null,
            stored: !!res,
            readable: false,
            error: '',
            bytes: 0,
            savedAt: '',
            sha256: null,
            header: null,
        };
        if (res) {
            report.savedAt = res.headers.get(SAVED_AT) || '';
            const buf = await res.arrayBuffer();
            report.bytes = buf.byteLength;
            report.header = readModelHeader(buf);
            report.sha256 = await sha256(buf);
            try {
                if (!model) loadBert(buf);
                report.readable = !!report.header?.complete;
            } catch (err) {
                report.error = String(err?.message || err);
            }
        }
        return { type: 'report', report };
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
