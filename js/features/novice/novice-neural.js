'use strict';

/**
 * Нейросетевая модель смысла предложений: управление из основного потока. Модель и векторы
 * живут в фоновом потоке (novice-neural-worker.js), здесь — запросы к нему.
 *
 * Модель загружает специалист на вкладке «Обучение» (файлы со страницы модели), она хранится в
 * Cache Storage браузера: не попадает в резервные копии и не уходит в сеть.
 */

import { probeModel } from './novice-model-info.js';
import { VectorCache } from './novice-neural-files.js';

/** Сколько частей слов учитывать: материалы — начало текста, заметки — хвост (свежее). */
export const NEURAL_MAX_LEN = 128;

/**
 * @typedef {{name:string, hidden:number, layers:number, heads:number, vocab:number,
 *   maxPos:number, pooling:string, bytes:number, simd:boolean}} NeuralInfo
 */

/**
 * Сколько текстов отдавать фоновому потоку за раз (ход работы виден, потоки загружены ровно).
 * Вектор заметок ждёт в очереди основного потока, пока тот дочитает свою пачку базы: при 48
 * текстах это было до нескольких секунд, при 16 — меньше секунды-двух.
 */
const CHUNK = 16;
/** Как часто сохранять векторы, пока база читается, мс. */
const SAVE_EVERY = 30000;

/**
 * Движок модели: основной фоновый поток (загрузка модели, вектор заметок) и до трёх
 * дополнительных для векторов базы; кэш векторов текстов базы — здесь, в Cache Storage.
 * @param {{ name:string, modelUrl:string, vecUrl:string }} store адреса в Cache Storage
 * @param {() => Worker} [makeWorker]
 * @param {{ workers?: number, cacheIO?: {read:()=>Promise<ArrayBuffer|null>,
 *   write:(buf:ArrayBuffer)=>Promise<void>} }} [opts]
 */
export function createNeuralEngine(store, makeWorker, opts = {}) {
    let seq = 0;
    const pending = new Map();
    /** @type {NeuralInfo|null} */
    let info = null;
    let ready = null;
    /** Почему сохранённая модель не заработала ('' — всё в порядке или модели нет). */
    let problem = '';
    const listeners = new Set();
    // Не больше половины ядер: пока нейросеть читает базу, приложение и другие программы не тормозят.
    /** Потоки: [0] — основной; остальные создаются для векторов базы. */
    const pool = [];
    const poolSize =
        opts.workers ??
        Math.max(1, Math.min(4, Math.floor((globalThis.navigator?.hardwareConcurrency || 2) / 2)));
    let vectors = null;
    let vectorsFor = '';
    let saveTimer = 0;
    const io = opts.cacheIO || {
        async read() {
            if (typeof caches === 'undefined') return null;
            const res = await (await caches.open(store.name)).match(store.vecUrl);
            return res ? res.arrayBuffer() : null;
        },
        async write(buf) {
            if (typeof caches === 'undefined') return;
            await (
                await caches.open(store.name)
            ).put(
                store.vecUrl,
                new Response(buf, { headers: { 'content-type': 'application/octet-stream' } }),
            );
        },
    };

    const spawn = () => {
        const w = makeWorker
            ? makeWorker()
            : new Worker(new URL('./novice-neural-worker.js', import.meta.url), {
                  type: 'module',
                  name: 'novice-neural',
              });
        w.onmessage = (e) => {
            const msg = e.data || {};
            const p = pending.get(msg.id);
            if (!p) return;
            if (msg.type === 'progress') {
                p.onProgress?.(msg);
                return;
            }
            pending.delete(msg.id);
            if (msg.type === 'error') p.reject(new Error(msg.message));
            else p.resolve(msg);
        };
        w.onerror = (e) => {
            for (const [id, p] of pending)
                if (p.worker === w) {
                    pending.delete(id);
                    p.reject(new Error(e.message || 'Сбой фонового потока'));
                }
            const i = pool.indexOf(w);
            if (i >= 0) pool.splice(i, 1);
        };
        return w;
    };
    const main = () => pool[0] || (pool[0] = spawn());

    const call = (w, op, payload = {}, onProgress, transfer = []) =>
        new Promise((resolve, reject) => {
            const id = ++seq;
            pending.set(id, { resolve, reject, onProgress, worker: w });
            w.postMessage({ op, id, store, ...payload }, transfer);
        });

    const setInfo = (next) => {
        info = next;
        for (const fn of listeners) fn(info);
    };
    const modelKey = (i) => (i ? `${i.name}|${i.bytes}|${i.vocab}|${i.hidden}` : '');

    /** Кэш векторов для текущей модели (читается один раз). */
    const cacheFor = async () => {
        const key = modelKey(info);
        if (!key) return null;
        if (vectors && vectorsFor === key) return vectors;
        let c = null;
        try {
            const buf = await io.read();
            if (buf) c = VectorCache.decode(buf, key);
        } catch {
            c = null;
        }
        vectors = c || new VectorCache(key, info.hidden);
        vectorsFor = key;
        return vectors;
    };
    const scheduleSave = () => {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            if (vectors?.dirty) io.write(vectors.encode()).catch(() => {});
        }, 1500);
    };
    /** Закрыть дополнительные потоки (сменилась модель). */
    const shrink = () => {
        for (const w of pool.splice(1)) w.terminate?.();
    };

    return {
        /** Сведения о загруженной модели (null — нет). Первый вызов читает Cache Storage. */
        status() {
            if (!ready)
                ready = call(main(), 'init')
                    .then((r) => {
                        problem = r.problem || '';
                        setInfo(r.info);
                        return r.info;
                    })
                    .catch((e) => {
                        problem = String(e?.message || e);
                        return null;
                    });
            return ready;
        },
        /** Почему сохранённая в браузере модель не работает; пусто — ошибок нет. */
        get problem() {
            return problem;
        },
        /** Паспорт модели по содержимому хранилища (см. novice-model-info.js). */
        async inspect() {
            return (await call(main(), 'inspect')).report;
        },
        /** Проверить модель делом: близкие по смыслу фразы должны быть ближе посторонних. */
        async check() {
            if (!info) await this.status();
            if (!info) throw new Error(problem || 'Модель не загружена');
            return probeModel((texts, kind) => this.embed(texts, { cache: false, kind }));
        },
        get info() {
            return info;
        },
        /** Сколько векторов текстов в кэше. */
        get cached() {
            return vectors?.size || 0;
        },
        /** Подписка на смену модели (загрузили, удалили). */
        onChange(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        /**
         * Загрузить модель из файлов со страницы модели.
         * @param {File[]|Array<{name:string, arrayBuffer:()=>Promise<ArrayBuffer>}>} files
         * @param {(step:string)=>void} [onStep]
         */
        async importFiles(files, onStep) {
            const list = [];
            for (const f of files) list.push({ name: f.name, buffer: await f.arrayBuffer() });
            const r = await call(
                main(),
                'import',
                { files: list },
                (p) => p.step && onStep?.(p.step),
                list.map((x) => x.buffer),
            );
            shrink();
            vectors = null;
            vectorsFor = '';
            await io.write(new ArrayBuffer(0)).catch(() => {});
            problem = '';
            ready = Promise.resolve(r.info);
            setInfo(r.info);
            return r.info;
        },
        /**
         * Подключить встроенную модель (файл приложения, один раз ~36 МБ).
         * @param {string} url
         * @param {(p:{loaded:number,total:number})=>void} [onProgress]
         */
        async installBuiltin(url, onProgress) {
            const r = await call(main(), 'builtin', { url }, onProgress);
            // Дополнительные потоки берут модель из хранилища: если записать её туда не вышло,
            // считает один основной поток.
            shrink();
            vectors = null;
            vectorsFor = '';
            problem = '';
            ready = Promise.resolve(r.info);
            setInfo(r.info);
            return r.info;
        },
        async remove() {
            await call(main(), 'remove');
            shrink();
            vectors = null;
            vectorsFor = '';
            problem = '';
            ready = Promise.resolve(null);
            setInfo(null);
        },
        /**
         * Векторы текстов (нормированные). cache — запоминать (тексты базы, не заметки):
         * посчитанные раньше берутся из кэша, новые считаются в нескольких потоках.
         * @param {string[]} texts
         * kind — 'query' (вопрос) или 'passage' (текст): встроенная модель различает их.
         * @param {{cache?:boolean, maxLen?:number, kind?:'query'|'passage',
         *   onProgress?:(p:{done:number,total:number})=>void}} [o]
         * @returns {Promise<Float32Array[]>}
         */
        async embed(
            texts,
            { cache = true, maxLen = NEURAL_MAX_LEN, kind = 'passage', onProgress } = {},
        ) {
            if (!texts.length) return [];
            if (!info) await this.status();
            if (!info) throw new Error('Модель не загружена');
            const out = new Array(texts.length);
            // Один и тот же текст как вопрос и как материал — разные векторы.
            const keyOf = (t) => (info.builtin && kind === 'query' ? `?${t}` : t);
            const c = cache ? await cacheFor() : null;
            const todo = [];
            // Одинаковые тексты (повторы в базе и переписках) считаются один раз.
            const twins = new Map();
            const first = new Map();
            texts.forEach((t, i) => {
                const v = c?.get(keyOf(t));
                if (v) out[i] = v;
                else if (first.has(t)) {
                    const j = first.get(t);
                    if (!twins.has(j)) twins.set(j, []);
                    twins.get(j).push(i);
                } else {
                    first.set(t, i);
                    todo.push(i);
                }
            });
            let twinCount = 0;
            for (const list of twins.values()) twinCount += list.length;
            let done = texts.length - todo.length - twinCount;
            onProgress?.({ done, total: texts.length });
            if (todo.length) {
                // Потоки для векторов базы: сколько нужно, но не больше poolSize.
                const want = cache ? Math.min(poolSize, Math.ceil(todo.length / CHUNK)) : 1;
                while (pool.length < want) {
                    const w = spawn();
                    pool.push(w);
                    const r = await call(w, 'init');
                    if (!r.info) {
                        // Модели нет в хранилище (не хватило места) — считает основной поток.
                        w.terminate?.();
                        pool.pop();
                        break;
                    }
                }
                const workers = pool.slice(0, Math.max(1, want));
                let next = 0;
                let savedAt = Date.now();
                const run = async (w) => {
                    while (next < todo.length) {
                        const part = todo.slice(next, next + CHUNK);
                        next += CHUNK;
                        const r = await call(w, 'embed', {
                            texts: part.map((i) => texts[i]),
                            maxLen,
                            kind,
                        });
                        let n = 0;
                        part.forEach((i, j) => {
                            const v = r.data.slice(j * r.dim, (j + 1) * r.dim);
                            out[i] = v;
                            n += 1;
                            for (const t of twins.get(i) || []) {
                                out[t] = v;
                                n += 1;
                            }
                            if (c && String(texts[i]).trim()) c.set(keyOf(texts[i]), v);
                        });
                        done += n;
                        // Большая база читается минутами: закрыли вкладку — дочитается с этого места.
                        if (c?.dirty && Date.now() - savedAt > SAVE_EVERY) {
                            savedAt = Date.now();
                            io.write(c.encode()).catch(() => {});
                        }
                        onProgress?.({ done, total: texts.length });
                    }
                };
                await Promise.all(workers.map(run));
                if (c?.dirty) scheduleSave();
            }
            return out;
        },
        /** Вектор заметок (не запоминается). */
        async embedQuery(text) {
            const [v] = await this.embed([text], { cache: false, kind: 'query' });
            return v;
        },
        terminate() {
            for (const w of pool.splice(0)) w.terminate?.();
        },
    };
}

/**
 * Пороги близости, подобранные по самим данным: доля случайных пар текстов базы, похожих
 * сильнее порога. Так пороги не зависят от модели: у одной «не связаны» — 0,2, у другой — 0,5.
 * @param {Float32Array[]} vecs
 * @param {number} [pairs]
 * @returns {{q90:number, q99:number, q998:number}}
 */
export function calibrate(vecs, pairs = 20000) {
    // Пустые тексты (нулевой вектор) в пороги не входят.
    const list = vecs.filter((v) => v && v.some((x) => x !== 0));
    if (list.length < 20) return { q90: 0.7, q99: 0.8, q998: 0.88 };
    // Детерминированный генератор: одинаковые данные — одинаковые пороги.
    let s = 12345;
    const rnd = () => {
        s = (Math.imul(s, 1103515245) + 12345) >>> 0;
        return s / 4294967296;
    };
    const sims = [];
    for (let k = 0; k < pairs; k++) {
        const a = list[Math.floor(rnd() * list.length)];
        const b = list[Math.floor(rnd() * list.length)];
        if (a === b) continue;
        let d = 0;
        for (let j = 0; j < a.length; j++) d += a[j] * b[j];
        sims.push(d);
    }
    sims.sort((x, y) => x - y);
    const q = (p) => sims[Math.min(sims.length - 1, Math.floor(p * sims.length))];
    return { q90: q(0.9), q99: q(0.99), q998: q(0.998) };
}
