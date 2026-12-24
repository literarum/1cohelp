'use strict';

/**
 * Нейросетевая модель смысла предложений в браузере, без библиотек и без сети: свой разбор
 * весов (safetensors), свой токенизатор WordPiece (как BertTokenizer из transformers) и прямой
 * проход трансформера BERT на Float32Array.
 *
 * Для чего: вектор предложения от обученного на миллионах текстов трансформера понимает
 * перефразировки («компьютер не находит флешку с подписью» ≈ «ключевой носитель не
 * обнаружен»), которые не ловит ни поиск по словам, ни векторы слов глубокой модели.
 *
 * Рассчитано на компактные модели для русского языка (например, rubert-tiny2: 3 слоя, 312
 * измерений, словарь 83 828 частей слов, лицензия MIT): файлы model.safetensors, vocab.txt и
 * config.json со страницы модели загружаются на вкладке «Обучение». Таблица векторов частей слов
 * (самая большая) хранится в 8 битах с масштабом на строку — модель занимает ~30 МБ вместо 118.
 *
 * Проверено против эталона transformers (BertModel + BertTokenizer) на модели со случайными
 * весами: совпадение токенов и векторов до 1e-5 (novice-bert.test.js).
 */

import { loadInt8Bert } from './novice-bert-int8.js';
import { createSimdKernel } from './novice-bert-simd.js';

export const BERT_FORMAT = 'nvbert-1';
/** Встроенная модель: 8-битные веса и токенизатор Unigram (novice-bert-int8.js). */
export const BERT_INT8_FORMAT = 'nvbert-2';

// ---------------------------------------------------------------------------
// safetensors
// ---------------------------------------------------------------------------

/** Половинная точность → float32. */
function f16ToF32(h) {
    const s = (h & 0x8000) >> 15;
    const e = (h & 0x7c00) >> 10;
    const f = h & 0x03ff;
    let v;
    if (e === 0) v = (f / 1024) * 2 ** -14;
    else if (e === 31) v = f ? NaN : Infinity;
    else v = (1 + f / 1024) * 2 ** (e - 15);
    return s ? -v : v;
}

/**
 * Разобрать файл safetensors: 8 байт длины заголовка (little-endian), заголовок JSON
 * { имя: { dtype, shape, data_offsets:[начало, конец] } }, затем данные.
 * @param {ArrayBuffer} buf
 * @returns {Map<string, {shape:number[], data:Float32Array}>}
 */
export function parseSafetensors(buf) {
    const dv = new DataView(buf);
    if (buf.byteLength < 16) throw new Error('Файл весов слишком короткий');
    const lo = dv.getUint32(0, true);
    const hi = dv.getUint32(4, true);
    if (hi !== 0 || lo > buf.byteLength - 8) throw new Error('Это не файл safetensors');
    const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, lo)));
    const base = 8 + lo;
    const out = new Map();
    for (const [name, t] of Object.entries(header)) {
        if (name === '__metadata__') continue;
        const [a, b] = t.data_offsets;
        const n = t.shape.reduce((x, y) => x * y, 1);
        const bytes = new Uint8Array(buf, base + a, b - a);
        let data;
        if (t.dtype === 'F32') {
            data = new Float32Array(n);
            new Uint8Array(data.buffer).set(bytes);
        } else if (t.dtype === 'F16' || t.dtype === 'BF16') {
            const u = new Uint16Array(n);
            new Uint8Array(u.buffer).set(bytes);
            data = new Float32Array(n);
            if (t.dtype === 'F16') for (let i = 0; i < n; i++) data[i] = f16ToF32(u[i]);
            else {
                const tmp = new Uint32Array(data.buffer);
                for (let i = 0; i < n; i++) tmp[i] = u[i] << 16;
            }
        } else continue; // целочисленные тензоры (position_ids) модели не нужны
        out.set(name, { shape: t.shape, data });
    }
    return out;
}

// ---------------------------------------------------------------------------
// Токенизатор (BertTokenizer: BasicTokenizer + WordpieceTokenizer)
// ---------------------------------------------------------------------------

const CONTROL_RE = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/u;
const SPACE_RE = /[\s\p{Zs}]/u;
const PUNCT_RE = /\p{P}/u;
const MARK_RE = /\p{Mn}/gu;

function isPunct(ch) {
    const cp = ch.codePointAt(0);
    if ((cp >= 33 && cp <= 47) || (cp >= 58 && cp <= 64) || (cp >= 91 && cp <= 96))
        return true;
    if (cp >= 123 && cp <= 126) return true;
    return PUNCT_RE.test(ch);
}

function isCjk(cp) {
    return (
        (cp >= 0x4e00 && cp <= 0x9fff) ||
        (cp >= 0x3400 && cp <= 0x4dbf) ||
        (cp >= 0x20000 && cp <= 0x2a6df) ||
        (cp >= 0x2a700 && cp <= 0x2b73f) ||
        (cp >= 0x2b740 && cp <= 0x2b81f) ||
        (cp >= 0x2b820 && cp <= 0x2ceaf) ||
        (cp >= 0xf900 && cp <= 0xfaff) ||
        (cp >= 0x2f800 && cp <= 0x2fa1f)
    );
}

/**
 * Токенизатор по словарю vocab.txt (по части слова в строке).
 * @param {string} vocabText
 * @param {{lowercase?:boolean, stripAccents?:boolean|null}} [opts] как do_lower_case и
 *   strip_accents в tokenizer_config.json; без указания — по словарю: есть заглавные части
 *   слов — регистр различается
 */
export function createTokenizer(vocabText, opts = {}) {
    const vocab = String(vocabText).split(/\r?\n/);
    while (vocab.length && vocab[vocab.length - 1] === '') vocab.pop();
    const ids = new Map();
    vocab.forEach((t, i) => {
        if (!ids.has(t)) ids.set(t, i);
    });
    const special = (t) => {
        const i = ids.get(t);
        if (i === undefined) throw new Error(`В словаре нет ${t}`);
        return i;
    };
    const unk = special('[UNK]');
    const cls = special('[CLS]');
    const sep = special('[SEP]');
    let upper = 0;
    for (const t of vocab) if (t.length > 1 && /\p{Lu}/u.test(t) && !/^\[.*\]$/.test(t)) upper++;
    const lowercase = opts.lowercase ?? upper < vocab.length * 0.01;
    const strip = opts.stripAccents ?? lowercase;

    const basic = (text) => {
        let s = '';
        for (const ch of String(text ?? '').normalize('NFC')) {
            const cp = ch.codePointAt(0);
            if (cp === 0 || cp === 0xfffd) continue;
            if (ch === '\t' || ch === '\n' || ch === '\r' || SPACE_RE.test(ch)) s += ' ';
            else if (CONTROL_RE.test(ch)) continue;
            else if (isCjk(cp)) s += ` ${ch} `;
            else s += ch;
        }
        const out = [];
        for (let w of s.split(' ')) {
            if (!w) continue;
            if (lowercase) w = w.toLowerCase();
            if (strip) w = w.normalize('NFD').replace(MARK_RE, '');
            let cur = '';
            for (const ch of w) {
                if (isPunct(ch)) {
                    if (cur) out.push(cur);
                    out.push(ch);
                    cur = '';
                } else cur += ch;
            }
            if (cur) out.push(cur);
        }
        return out;
    };

    const wordpiece = (word, into) => {
        const chars = [...word];
        if (chars.length > 100) {
            into.push(unk);
            return;
        }
        const pieces = [];
        let start = 0;
        while (start < chars.length) {
            let end = chars.length;
            let found = -1;
            while (start < end) {
                let sub = chars.slice(start, end).join('');
                if (start > 0) sub = `##${sub}`;
                const id = ids.get(sub);
                if (id !== undefined) {
                    found = id;
                    break;
                }
                end--;
            }
            if (found < 0) {
                into.push(unk);
                return;
            }
            pieces.push(found);
            start = end;
        }
        for (const p of pieces) into.push(p);
    };

    return {
        size: vocab.length,
        lowercase,
        stripAccents: strip,
        vocab,
        /** Части слов текста без служебных. */
        tokenize(text) {
            const out = [];
            for (const w of basic(text)) wordpiece(w, out);
            return out;
        },
        /**
         * Номера частей слов с [CLS] и [SEP], не длиннее maxLen.
         * @returns {Int32Array}
         */
        encode(text, maxLen = 128) {
            const body = this.tokenize(text).slice(0, Math.max(0, maxLen - 2));
            const out = new Int32Array(body.length + 2);
            out[0] = cls;
            out.set(body, 1);
            out[body.length + 1] = sep;
            return out;
        },
    };
}

// ---------------------------------------------------------------------------
// Модель
// ---------------------------------------------------------------------------

const LAYER_PARTS = [
    'attention.self.query',
    'attention.self.key',
    'attention.self.value',
    'attention.output.dense',
    'intermediate.dense',
    'output.dense',
];

/**
 * Найти тензор по имени без учёта префикса («bert.», «model.») и старых имён LayerNorm
 * (gamma/beta).
 */
function pick(tensors, name) {
    const alts = [name, name.replace(/\.weight$/, '.gamma'), name.replace(/\.bias$/, '.beta')];
    for (const a of alts) {
        if (tensors.has(a)) return tensors.get(a);
        for (const p of ['bert.', 'model.', 'encoder.', '0.auto_model.']) {
            if (tensors.has(p + a)) return tensors.get(p + a);
        }
    }
    return null;
}

/**
 * Упаковать модель: config.json + веса + словарь → один ArrayBuffer для Cache Storage.
 * Таблица векторов частей слов — в 8 битах с масштабом на строку.
 * @param {{tensors: Map<string,{shape:number[], data:Float32Array}>, config: object,
 *   vocabText: string, tokenizerConfig?: object, pooling?: 'cls'|'mean', name?: string}} src
 * @returns {ArrayBuffer}
 */
export function packBert(src) {
    const cfg = src.config || {};
    const tok = createTokenizer(src.vocabText, {
        lowercase: src.tokenizerConfig?.do_lower_case,
        stripAccents: src.tokenizerConfig?.strip_accents,
    });
    const word = pick(src.tensors, 'embeddings.word_embeddings.weight');
    if (!word) throw new Error('В весах нет таблицы векторов частей слов — это не модель BERT');
    const [V, H] = word.shape;
    if (V !== tok.size)
        throw new Error(`Словарь (${tok.size}) не подходит к весам (${V}) — файлы от разных моделей`);
    const layers = cfg.num_hidden_layers ?? countLayers(src.tensors);
    const heads = cfg.num_attention_heads ?? Math.max(1, Math.round(H / 64));
    if (H % heads) throw new Error('Размер модели не делится на число голов внимания');
    const maxPos = Math.min(512, pick(src.tensors, 'embeddings.position_embeddings.weight')?.shape[0] || 512);
    const parts = [];
    const add = (name, arr, kind = 'f32') => parts.push({ name, arr, kind });
    // Векторы частей слов: int8 + масштаб строки.
    const q = new Int8Array(V * H);
    const scale = new Float32Array(V);
    for (let v = 0; v < V; v++) {
        let m = 0;
        const o = v * H;
        for (let j = 0; j < H; j++) m = Math.max(m, Math.abs(word.data[o + j]));
        const s = m / 127 || 1;
        scale[v] = s;
        for (let j = 0; j < H; j++) q[o + j] = Math.round(word.data[o + j] / s);
    }
    add('word.q', q, 'i8');
    add('word.scale', scale);
    const need = (name) => {
        const t = pick(src.tensors, name);
        if (!t) throw new Error(`В весах нет ${name}`);
        return t.data;
    };
    add('pos', need('embeddings.position_embeddings.weight').subarray(0, maxPos * H));
    const tt = pick(src.tensors, 'embeddings.token_type_embeddings.weight');
    add('type0', tt ? tt.data.subarray(0, H) : new Float32Array(H));
    add('emb.ln.w', need('embeddings.LayerNorm.weight'));
    add('emb.ln.b', need('embeddings.LayerNorm.bias'));
    for (let l = 0; l < layers; l++) {
        const p = `encoder.layer.${l}.`;
        for (const part of LAYER_PARTS) {
            add(`${l}.${part}.w`, need(`${p}${part}.weight`));
            add(`${l}.${part}.b`, need(`${p}${part}.bias`));
        }
        add(`${l}.ln1.w`, need(`${p}attention.output.LayerNorm.weight`));
        add(`${l}.ln1.b`, need(`${p}attention.output.LayerNorm.bias`));
        add(`${l}.ln2.w`, need(`${p}output.LayerNorm.weight`));
        add(`${l}.ln2.b`, need(`${p}output.LayerNorm.bias`));
    }
    const inter = pick(src.tensors, 'encoder.layer.0.intermediate.dense.weight').shape[0];
    const header = {
        format: BERT_FORMAT,
        name: String(src.name || cfg._name_or_path || 'model').slice(0, 120),
        hidden: H,
        layers,
        heads,
        inter,
        maxPos,
        vocabSize: V,
        eps: cfg.layer_norm_eps ?? 1e-12,
        act: cfg.hidden_act || 'gelu',
        pooling: src.pooling === 'mean' ? 'mean' : 'cls',
        lowercase: tok.lowercase,
        stripAccents: tok.stripAccents,
        vocab: tok.vocab,
        tensors: [],
    };
    let offset = 0;
    for (const p of parts) {
        const bytes = p.arr.byteLength;
        header.tensors.push({ name: p.name, kind: p.kind, offset, length: p.arr.length });
        offset += Math.ceil(bytes / 4) * 4;
    }
    const head = new TextEncoder().encode(JSON.stringify(header));
    const headLen = Math.ceil(head.length / 4) * 4;
    const buf = new ArrayBuffer(8 + headLen + offset);
    const dv = new DataView(buf);
    dv.setUint32(0, 0x4e564254, true); // «NVBT»
    dv.setUint32(4, headLen, true);
    new Uint8Array(buf, 8, head.length).set(head);
    const base = 8 + headLen;
    header.tensors.forEach((t, i) => {
        const a = parts[i].arr;
        new Uint8Array(buf, base + t.offset, a.byteLength).set(
            new Uint8Array(a.buffer, a.byteOffset, a.byteLength),
        );
    });
    return buf;
}

function countLayers(tensors) {
    let n = 0;
    for (const name of tensors.keys()) {
        const m = /encoder\.layer\.(\d+)\./.exec(name);
        if (m) n = Math.max(n, +m[1] + 1);
    }
    return n;
}

/**
 * Разобрать упакованную модель (packBert) и подготовить к работе.
 * @param {ArrayBuffer} buf
 * @param {{simd?: boolean}} [opts] simd: false — без WebAssembly (для проверки)
 */
export function loadBert(buf, opts = {}) {
    const dv = new DataView(buf);
    if (buf.byteLength < 8 || dv.getUint32(0, true) !== 0x4e564254)
        throw new Error('Неизвестный формат модели');
    const headLen = dv.getUint32(4, true);
    const header = JSON.parse(
        new TextDecoder().decode(new Uint8Array(buf, 8, headLen)).replace(/\0+$/, ''),
    );
    if (header.format === BERT_INT8_FORMAT) return loadInt8Bert(header, buf, 8 + headLen, opts);
    if (header.format !== BERT_FORMAT) throw new Error('Неизвестная версия модели');
    const base = 8 + headLen;
    const T = new Map();
    for (const t of header.tensors) {
        T.set(
            t.name,
            t.kind === 'i8'
                ? new Int8Array(buf, base + t.offset, t.length)
                : new Float32Array(buf, base + t.offset, t.length),
        );
    }
    const tokenizer = createTokenizer(header.vocab.join('\n'), {
        lowercase: header.lowercase,
        stripAccents: header.stripAccents,
    });
    const H = header.hidden;
    const I = header.inter;
    const L = header.layers;
    const NH = header.heads;
    const D = H / NH;
    const eps = header.eps;
    const gelu =
        header.act === 'gelu_new' || header.act === 'gelu_pytorch_tanh'
            ? (x) => 0.5 * x * (1 + Math.tanh(0.7978845608028654 * (x + 0.044715 * x * x * x)))
            : (x) => 0.5 * x * (1 + erf(x / Math.SQRT2));
    const wq = T.get('word.q');
    const ws = T.get('word.scale');
    const pos = T.get('pos');
    const type0 = T.get('type0');
    const maxTok = Math.min(header.maxPos, 512);
    // Ядро WebAssembly SIMD: веса слоёв и рабочие массивы — в его памяти (без копирования).
    const perLayer = 4 * H * H + 2 * H * I + 6 * H + I;
    const kernel =
        opts.simd !== false && H % 4 === 0 && I % 4 === 0
            ? createSimdKernel(L * (perLayer + 64) + maxTok * (6 * H + I) + 64)
            : null;
    const layers = [];
    for (let l = 0; l < L; l++) {
        const g = kernel
            ? (n) => {
                  const src = T.get(`${l}.${n}`);
                  const dst = kernel.alloc(src.length);
                  dst.set(src);
                  return dst;
              }
            : (n) => T.get(`${l}.${n}`);
        layers.push({
            q: [g('attention.self.query.w'), g('attention.self.query.b')],
            k: [g('attention.self.key.w'), g('attention.self.key.b')],
            v: [g('attention.self.value.w'), g('attention.self.value.b')],
            o: [g('attention.output.dense.w'), g('attention.output.dense.b')],
            i: [g('intermediate.dense.w'), g('intermediate.dense.b')],
            f: [g('output.dense.w'), g('output.dense.b')],
            ln1: [g('ln1.w'), g('ln1.b')],
            ln2: [g('ln2.w'), g('ln2.b')],
        });
    }
    const lnE = [T.get('emb.ln.w'), T.get('emb.ln.b')];

    /**
     * out[n×O] = x[n×In] · Wᵀ + b, W — [O×In] построчно (как в PyTorch). Строка весов
     * читается один раз на четыре токена: в разы меньше обращений к памяти.
     */
    const linearJs = (x, n, In, [W, b], O, out) => {
        let t = 0;
        for (; t + 3 < n; t += 4) {
            const x0 = t * In;
            const x1 = x0 + In;
            const x2 = x1 + In;
            const x3 = x2 + In;
            for (let o = 0; o < O; o++) {
                const wo = o * In;
                let s0 = 0;
                let s1 = 0;
                let s2 = 0;
                let s3 = 0;
                for (let i = 0; i < In; i++) {
                    const w = W[wo + i];
                    s0 += x[x0 + i] * w;
                    s1 += x[x1 + i] * w;
                    s2 += x[x2 + i] * w;
                    s3 += x[x3 + i] * w;
                }
                const bo = b[o];
                out[t * O + o] = s0 + bo;
                out[(t + 1) * O + o] = s1 + bo;
                out[(t + 2) * O + o] = s2 + bo;
                out[(t + 3) * O + o] = s3 + bo;
            }
        }
        for (; t < n; t++) {
            const xo = t * In;
            for (let o = 0; o < O; o++) {
                const wo = o * In;
                let s0 = 0;
                for (let i = 0; i < In; i++) s0 += x[xo + i] * W[wo + i];
                out[t * O + o] = s0 + b[o];
            }
        }
        return out;
    };
    const linear = kernel
        ? (x, n, In, [W, b], O, out) => {
              kernel.linear(x.byteOffset, n, In, W.byteOffset, b.byteOffset, O, out.byteOffset);
              return out;
          }
        : linearJs;
    // Рабочие массивы на самый длинный текст: выделяются один раз.
    const work = kernel
        ? {
              x: kernel.alloc(maxTok * H),
              q: kernel.alloc(maxTok * H),
              k: kernel.alloc(maxTok * H),
              v: kernel.alloc(maxTok * H),
              ctx: kernel.alloc(maxTok * H),
              att: kernel.alloc(maxTok * H),
              mid: kernel.alloc(maxTok * I),
          }
        : null;
    const area = (name, len) => (work ? work[name].subarray(0, len) : new Float32Array(len));
    const layerNorm = (x, n, [w, b]) => {
        for (let t = 0; t < n; t++) {
            const o = t * H;
            let mu = 0;
            for (let j = 0; j < H; j++) mu += x[o + j];
            mu /= H;
            let v = 0;
            for (let j = 0; j < H; j++) v += (x[o + j] - mu) ** 2;
            const inv = 1 / Math.sqrt(v / H + eps);
            for (let j = 0; j < H; j++) x[o + j] = (x[o + j] - mu) * inv * w[j] + b[j];
        }
    };

    /**
     * Вектор текста по номерам частей слов (с [CLS] и [SEP]).
     * @param {Int32Array} ids
     * @returns {Float32Array} нормированный вектор длины hidden
     */
    const forward = (ids0) => {
        const ids = ids0.length > maxTok ? ids0.subarray(0, maxTok) : ids0;
        const n = ids.length;
        const x = area('x', n * H);
        for (let t = 0; t < n; t++) {
            const id = ids[t];
            const s = ws[id];
            const o = t * H;
            const wo = id * H;
            const po = t * H;
            for (let j = 0; j < H; j++) x[o + j] = wq[wo + j] * s + pos[po + j] + type0[j];
        }
        layerNorm(x, n, lnE);
        const q = area('q', n * H);
        const k = area('k', n * H);
        const v = area('v', n * H);
        const ctx = area('ctx', n * H);
        const att = area('att', n * H);
        const mid = area('mid', n * I);
        // Выход второго слоя — в att (он уже прибавлен к x).
        const ff = att;
        const sc = new Float32Array(n);
        const scale = 1 / Math.sqrt(D);
        for (const ly of layers) {
            linear(x, n, H, ly.q, H, q);
            linear(x, n, H, ly.k, H, k);
            linear(x, n, H, ly.v, H, v);
            for (let h = 0; h < NH; h++) {
                const ho = h * D;
                for (let a = 0; a < n; a++) {
                    const ao = a * H + ho;
                    let mx = -Infinity;
                    for (let b = 0; b < n; b++) {
                        const bo = b * H + ho;
                        let s = 0;
                        for (let d = 0; d < D; d++) s += q[ao + d] * k[bo + d];
                        s *= scale;
                        sc[b] = s;
                        if (s > mx) mx = s;
                    }
                    let sum = 0;
                    for (let b = 0; b < n; b++) {
                        sc[b] = Math.exp(sc[b] - mx);
                        sum += sc[b];
                    }
                    for (let d = 0; d < D; d++) ctx[ao + d] = 0;
                    for (let b = 0; b < n; b++) {
                        const p = sc[b] / sum;
                        const bo = b * H + ho;
                        for (let d = 0; d < D; d++) ctx[ao + d] += p * v[bo + d];
                    }
                }
            }
            linear(ctx, n, H, ly.o, H, att);
            for (let j = 0; j < n * H; j++) x[j] += att[j];
            layerNorm(x, n, ly.ln1);
            linear(x, n, H, ly.i, I, mid);
            for (let j = 0; j < n * I; j++) mid[j] = gelu(mid[j]);
            linear(mid, n, I, ly.f, H, ff);
            for (let j = 0; j < n * H; j++) x[j] += ff[j];
            layerNorm(x, n, ly.ln2);
        }
        const out = new Float32Array(H);
        if (header.pooling === 'mean') {
            for (let t = 0; t < n; t++) for (let j = 0; j < H; j++) out[j] += x[t * H + j] / n;
        } else out.set(x.subarray(0, H));
        let norm = 0;
        for (let j = 0; j < H; j++) norm += out[j] * out[j];
        norm = Math.sqrt(norm) || 1;
        for (let j = 0; j < H; j++) out[j] /= norm;
        return out;
    };

    return {
        info: {
            name: header.name,
            hidden: H,
            layers: L,
            heads: NH,
            vocab: header.vocabSize,
            maxPos: header.maxPos,
            pooling: header.pooling,
            bytes: buf.byteLength,
            simd: !!kernel,
        },
        dim: H,
        tokenizer,
        forward,
        /** Вектор текста (нормированный). maxLen — сколько частей слов учитывать. */
        embed(text, maxLen = 128) {
            return forward(tokenizer.encode(text, Math.min(maxLen, header.maxPos)));
        },
    };
}

/**
 * Функция ошибок: рациональное приближение erfc (Numerical Recipes, относительная ошибка
 * < 1,2·10⁻⁷) — точнее, чем нужно для float32, и в разы быстрее ряда.
 */
export function erf(x) {
    const z = Math.abs(x);
    const t = 1 / (1 + 0.5 * z);
    const erfc =
        t *
        Math.exp(
            -z * z -
                1.26551223 +
                t *
                    (1.00002368 +
                        t *
                            (0.37409196 +
                                t *
                                    (0.09678418 +
                                        t *
                                            (-0.18628806 +
                                                t *
                                                    (0.27886807 +
                                                        t *
                                                            (-1.13520398 +
                                                                t *
                                                                    (1.48851587 +
                                                                        t *
                                                                            (-0.82215223 +
                                                                                t * 0.17087277)))))))),
        );
    return x >= 0 ? 1 - erfc : erfc - 1;
}
