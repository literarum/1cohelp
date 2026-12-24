'use strict';

/**
 * Нейросеть смысла с 8-битными весами (встроенная модель помощника, формат nvbert-2): токенизатор
 * SentencePiece Unigram и прямой проход BERT целиком в WebAssembly SIMD.
 *
 * Ядро — scripts/novice-bert-int8.c (сборка: scripts/build-novice-kernel.sh), файл модели —
 * scripts/build-novice-e5.py. Без SIMD (браузеры до 2021–2023 годов) модель не загружается:
 * счёт на JS был бы в десятки раз медленнее, помощник работает без неё.
 */

const WASM_B64 =
    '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';

/** Ниже этого адреса — стек и служебные данные модуля. */
const HEAP = 4096;

// ---------------------------------------------------------------------------
// Токенизатор
// ---------------------------------------------------------------------------

const DROP_RE =
    /[\u0000-\u0008\u000b\u000e-\u001f\u007f\u008f\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/gu;
const SPACES_RE = /[\s\u2581]+/gu;

/**
 * Токенизатор Unigram (SentencePiece): разбиение на части слов с наибольшей суммарной
 * вероятностью (алгоритм Витерби), как у XLM-RoBERTa.
 * @param {string[]} vocab части слов; первые четыре — <s>, <pad>, </s>, <unk>
 * @param {Float32Array|number[]} score логарифмы вероятностей
 */
export function createUnigramTokenizer(vocab, score) {
    const ids = new Map();
    let maxLen = 1;
    let min = 0;
    for (let i = 4; i < vocab.length; i++) {
        ids.set(vocab[i], i);
        if (vocab[i].length > maxLen) maxLen = vocab[i].length;
        if (score[i] < min) min = score[i];
    }
    const BOS = 0;
    const EOS = 2;
    const UNK = 3;
    const unkScore = min - 10;

    /** Одно «слово» с ведущим ▁ — части. Слова независимы: ▁ внутри частей не встречается. */
    const split = (s) => {
        const n = s.length;
        const best = new Float64Array(n + 1).fill(-Infinity);
        const from = new Int32Array(n + 1);
        const id = new Int32Array(n + 1);
        best[0] = 0;
        for (let i = 0; i < n; i++) {
            if (best[i] === -Infinity) continue;
            const c = s.charCodeAt(i);
            const one = c >= 0xd800 && c < 0xdc00 && i + 1 < n ? 2 : 1;
            let single = false;
            for (let len = 1; len <= maxLen && i + len <= n; len++) {
                const t = ids.get(s.substr(i, len));
                if (t === undefined) continue;
                if (len === one) single = true;
                const v = best[i] + score[t];
                if (v > best[i + len]) {
                    best[i + len] = v;
                    from[i + len] = i;
                    id[i + len] = t;
                }
            }
            if (!single && best[i] + unkScore > best[i + one]) {
                best[i + one] = best[i] + unkScore;
                from[i + one] = i;
                id[i + one] = UNK;
            }
        }
        const out = [];
        for (let e = n; e > 0; e = from[e]) {
            // Подряд идущие незнакомые знаки — одна неизвестная часть.
            if (id[e] === UNK && out[out.length - 1] === UNK) continue;
            out.push(id[e]);
        }
        return out.reverse();
    };
    // Слова повторяются: разбиение запоминается.
    const memo = new Map();
    const word = (w) => {
        let r = memo.get(w);
        if (!r) {
            r = split(w);
            if (memo.size > 50000) memo.clear();
            memo.set(w, r);
        }
        return r;
    };

    const tokenize = (text, limit = Infinity) => {
        const s = String(text ?? '')
            .replace(DROP_RE, '')
            .normalize('NFKC')
            .replace(SPACES_RE, ' ');
        const out = [];
        for (const w of s.replace(/^ /, '').split(' ')) {
            for (const t of word(`\u2581${w}`)) out.push(t);
            if (out.length >= limit) break;
        }
        return out.length > limit ? out.slice(0, limit) : out;
    };

    return {
        size: vocab.length,
        vocab,
        tokenize,
        /** Номера частей с <s> и </s>, не длиннее maxLen. */
        encode(text, maxLen = 128) {
            const body = tokenize(text, Math.max(0, maxLen - 2));
            const out = new Int32Array(body.length + 2);
            out[0] = BOS;
            out.set(body, 1);
            out[body.length + 1] = EOS;
            return out;
        },
    };
}

// ---------------------------------------------------------------------------
// Модель
// ---------------------------------------------------------------------------

/** Есть ли в браузере WebAssembly SIMD (без него встроенная нейросеть не работает). */
export function simdSupported() {
    try {
        return !!module();
    } catch {
        return false;
    }
}

let compiled = null;
function module() {
    compiled ||= new WebAssembly.Module(Uint8Array.from(atob(WASM_B64), (c) => c.charCodeAt(0)));
    return compiled;
}

/**
 * Модель формата nvbert-2: заголовок и раздел данных разобраны в novice-bert.js (loadBert).
 * @param {object} header
 * @param {ArrayBuffer} buf
 * @param {number} base начало раздела данных
 * @param {{maxTokens?: number}} [opts] самый длинный текст в частях слов
 */
export function loadInt8Bert(header, buf, base, opts = {}) {
    let kernel;
    try {
        kernel = new WebAssembly.Instance(module(), {}).exports;
    } catch {
        throw new Error('Браузер не поддерживает WebAssembly SIMD — обновите его');
    }
    const { hidden: H, inter: I, layers: L, heads: NH, eps } = header;
    const maxTok = Math.min(header.maxPos, opts.maxTokens || 256);
    const at = new Map(header.tensors.map((t) => [t.name, t]));
    const view = (name) => {
        const t = at.get(name);
        if (!t) throw new Error(`В модели нет ${name}`);
        return t.kind === 'i8'
            ? new Int8Array(buf, base + t.offset, t.length)
            : new Float32Array(buf, base + t.offset, t.length);
    };
    const align = (n) => Math.ceil(n / 16) * 16;
    // Веса слоёв и рабочие массивы — в памяти ядра.
    const names = header.tensors.filter((t) => /^\d+\./.test(t.name) || /^emb\.ln/.test(t.name));
    let size = HEAP;
    for (const t of names) size += align(t.kind === 'i8' ? t.length : t.length * 4);
    const row = align(maxTok * H * 4);
    size +=
        row * 6 +
        align(maxTok * I * 4) +
        align(maxTok * I * 2 + maxTok * 4) +
        align(maxTok * 4 + 16);
    const mem = kernel.memory;
    const pages = Math.ceil(size / 65536) - mem.buffer.byteLength / 65536;
    if (pages > 0) mem.grow(pages);
    let top = HEAP;
    const alloc = (bytes) => {
        const p = top;
        top += align(bytes);
        return p;
    };
    const ptr = new Map();
    for (const t of names) {
        const v = view(t.name);
        const p = alloc(v.byteLength);
        new Uint8Array(mem.buffer, p, v.byteLength).set(
            new Uint8Array(v.buffer, v.byteOffset, v.byteLength),
        );
        ptr.set(t.name, p);
    }
    const [x, q, k, v, ctx, att] = Array.from({ length: 6 }, () => alloc(row));
    const mid = alloc(maxTok * I * 4);
    const tmp = alloc(maxTok * I * 2 + maxTok * 4);
    const sc = alloc(maxTok * 4 + 16);
    const X = new Float32Array(mem.buffer, x, maxTok * H);
    const lin = (l, part, from, n, In, O, to) => {
        const p = `${l}.${part}`;
        kernel.linear8(
            from,
            n,
            In,
            ptr.get(`${p}.w`),
            ptr.get(`${p}.ws`),
            ptr.get(`${p}.b`),
            O,
            to,
            tmp,
        );
    };
    const wq = view('word.q').slice();
    const ws = view('word.scale').slice();
    const pos = view('pos').slice();
    const type0 = view('type0').slice();
    const tokenizer = createUnigramTokenizer(header.vocab, view('vocab.score').slice());

    /** Вектор текста по номерам частей слов (с <s> и </s>), нормированный. */
    const forward = (ids0) => {
        const ids = ids0.length > maxTok ? ids0.subarray(0, maxTok) : ids0;
        const n = ids.length;
        for (let t = 0; t < n; t++) {
            const s = ws[ids[t]];
            const o = t * H;
            const w = ids[t] * H;
            for (let j = 0; j < H; j++) X[o + j] = wq[w + j] * s + pos[o + j] + type0[j];
        }
        kernel.add_norm(x, 0, n, H, ptr.get('emb.ln.w'), ptr.get('emb.ln.b'), eps);
        for (let l = 0; l < L; l++) {
            lin(l, 'attention.self.query', x, n, H, H, q);
            lin(l, 'attention.self.key', x, n, H, H, k);
            lin(l, 'attention.self.value', x, n, H, H, v);
            kernel.attention(q, k, v, ctx, n, H, NH, sc);
            lin(l, 'attention.output.dense', ctx, n, H, H, att);
            kernel.add_norm(x, att, n, H, ptr.get(`${l}.ln1.w`), ptr.get(`${l}.ln1.b`), eps);
            lin(l, 'intermediate.dense', x, n, H, I, mid);
            kernel.gelu(mid, n * I);
            lin(l, 'output.dense', mid, n, I, H, att);
            kernel.add_norm(x, att, n, H, ptr.get(`${l}.ln2.w`), ptr.get(`${l}.ln2.b`), eps);
        }
        const out = new Float32Array(H);
        for (let t = 0; t < n; t++) for (let j = 0; j < H; j++) out[j] += X[t * H + j];
        let norm = 0;
        for (let j = 0; j < H; j++) norm += out[j] * out[j];
        norm = Math.sqrt(norm) || 1;
        for (let j = 0; j < H; j++) out[j] /= norm;
        return out;
    };

    const prefixes = { query: header.query || '', passage: header.passage || '' };
    return {
        info: {
            name: header.name,
            hidden: H,
            layers: L,
            heads: NH,
            vocab: header.vocabSize,
            maxPos: header.maxPos,
            pooling: 'mean',
            bytes: buf.byteLength,
            simd: true,
            // Встроенная модель: свои приставки вопроса и текста и сдвинутая шкала близости.
            builtin: true,
        },
        dim: H,
        tokenizer,
        forward,
        /** kind: 'query' — вопрос (заметки, симптом), 'passage' — текст материала. */
        embed(text, maxLen = 128, kind = 'passage') {
            return forward(
                tokenizer.encode((prefixes[kind] || '') + text, Math.min(maxLen, maxTok)),
            );
        },
    };
}
