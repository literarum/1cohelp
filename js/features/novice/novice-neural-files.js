'use strict';

/**
 * Файлы нейросетевой модели и кэш векторов текстов (для novice-neural-worker.js).
 */

const dec = (buf) => new TextDecoder().decode(buf);

/**
 * Разобрать выбранные файлы модели со страницы модели: веса (*.safetensors), словарь
 * (vocab.txt), настройки (config.json), необязательно — tokenizer_config.json и настройки
 * усреднения sentence-transformers (1_Pooling/config.json, файл с pooling_mode_*).
 * @param {Array<{name:string, buffer:ArrayBuffer}>} files
 * @returns {{weights:ArrayBuffer, vocab:string, config:object, tokenizerConfig:object|null,
 *   pooling:'cls'|'mean', name:string}}
 */
export function identifyModelFiles(files) {
    let weights = null;
    let vocab = null;
    let config = null;
    let tokenizerConfig = null;
    let pooling = null;
    let name = '';
    for (const f of files || []) {
        const n = String(f.name || '').toLowerCase();
        if (n.endsWith('.safetensors')) {
            if (weights) throw new Error('Выбрано несколько файлов весов — нужен один');
            weights = f.buffer;
            continue;
        }
        if (n.endsWith('.txt')) {
            const text = dec(f.buffer);
            if (/^\[PAD\]$/m.test(text) && /^\[CLS\]$/m.test(text)) vocab = text;
            continue;
        }
        if (!n.endsWith('.json')) continue;
        let j;
        try {
            j = JSON.parse(dec(f.buffer));
        } catch {
            throw new Error(`Файл ${f.name} — не JSON`);
        }
        if (!j || typeof j !== 'object') continue;
        if ('pooling_mode_cls_token' in j || 'pooling_mode_mean_tokens' in j) {
            pooling = j.pooling_mode_mean_tokens && !j.pooling_mode_cls_token ? 'mean' : 'cls';
        } else if ('hidden_size' in j && 'num_hidden_layers' in j) {
            config = j;
            name = j._name_or_path || name;
        } else if ('do_lower_case' in j || 'tokenizer_class' in j) tokenizerConfig = j;
    }
    if (!weights) throw new Error('Не выбран файл весов model.safetensors');
    if (!vocab) throw new Error('Не выбран словарь vocab.txt');
    if (!config) throw new Error('Не выбран файл настроек config.json');
    if (config.model_type && config.model_type !== 'bert')
        throw new Error(`Модель типа «${config.model_type}» не поддерживается — нужна BERT`);
    return {
        weights,
        vocab,
        config,
        tokenizerConfig,
        pooling: pooling || 'cls',
        name: String(name || 'BERT').replace(/^.*[\\/]/, '') || 'BERT',
    };
}

/** Два 32-битных хеша строки (FNV-1a и вариант djb2) — ключ кэша. */
export function textHash(text) {
    let a = 0x811c9dc5;
    let b = 5381;
    const s = String(text);
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        a = Math.imul(a ^ c, 0x01000193) >>> 0;
        b = (Math.imul(b, 33) ^ c) >>> 0;
    }
    return [a, b];
}

/** Сколько векторов хранить (новые вытесняют старые). */
export const MAX_CACHED_VECTORS = 80000;

/**
 * Кэш векторов текстов: ключ — хеш текста, вектор — 8 бит со своим масштабом (точность
 * косинуса ~1e-3, в 4 раза меньше места). Привязан к модели: другая модель — пустой кэш.
 */
export class VectorCache {
    constructor(modelKey, dim) {
        this.modelKey = modelKey;
        this.dim = dim;
        this.map = new Map();
        this.dirty = false;
    }
    get size() {
        return this.map.size;
    }
    key(text) {
        const [a, b] = textHash(text);
        return `${a.toString(36)}.${b.toString(36)}`;
    }
    get(text) {
        const e = this.map.get(this.key(text));
        if (!e) return null;
        const out = new Float32Array(this.dim);
        for (let j = 0; j < this.dim; j++) out[j] = e.q[j] * e.s;
        return out;
    }
    set(text, vec) {
        let m = 0;
        for (let j = 0; j < this.dim; j++) m = Math.max(m, Math.abs(vec[j]));
        const s = m / 127 || 1;
        const q = new Int8Array(this.dim);
        for (let j = 0; j < this.dim; j++) q[j] = Math.round(vec[j] / s);
        const k = this.key(text);
        this.map.delete(k);
        this.map.set(k, { q, s });
        while (this.map.size > MAX_CACHED_VECTORS) this.map.delete(this.map.keys().next().value);
        this.dirty = true;
    }
    /** В двоичный вид: заголовок JSON, затем по записи: 2×uint32 хеша, float32, int8×dim. */
    encode() {
        const head = new TextEncoder().encode(
            JSON.stringify({ modelKey: this.modelKey, dim: this.dim, n: this.map.size }),
        );
        const hl = Math.ceil(head.length / 4) * 4;
        const rec = 12 + Math.ceil(this.dim / 4) * 4;
        const buf = new ArrayBuffer(4 + hl + rec * this.map.size);
        const dv = new DataView(buf);
        dv.setUint32(0, hl, true);
        new Uint8Array(buf, 4, head.length).set(head);
        let o = 4 + hl;
        for (const [k, e] of this.map) {
            const [a, b] = k.split('.').map((x) => parseInt(x, 36));
            dv.setUint32(o, a, true);
            dv.setUint32(o + 4, b, true);
            dv.setFloat32(o + 8, e.s, true);
            new Int8Array(buf, o + 12, this.dim).set(e.q);
            o += rec;
        }
        this.dirty = false;
        return buf;
    }
    /** Из двоичного вида; null — другая модель или испорчен. */
    static decode(buf, modelKey) {
        if (!buf || buf.byteLength < 8) return null;
        const dv = new DataView(buf);
        const hl = dv.getUint32(0, true);
        if (hl > buf.byteLength - 4) return null;
        const head = JSON.parse(
            new TextDecoder().decode(new Uint8Array(buf, 4, hl)).replace(/\0+$/, ''),
        );
        if (head.modelKey !== modelKey) return null;
        const c = new VectorCache(modelKey, head.dim);
        const rec = 12 + Math.ceil(head.dim / 4) * 4;
        let o = 4 + hl;
        for (let i = 0; i < head.n && o + rec <= buf.byteLength; i++, o += rec) {
            const k = `${dv.getUint32(o, true).toString(36)}.${dv.getUint32(o + 4, true).toString(36)}`;
            c.map.set(k, { s: dv.getFloat32(o + 8, true), q: new Int8Array(buf.slice(o + 12, o + 12 + head.dim)) });
        }
        return c;
    }
}
