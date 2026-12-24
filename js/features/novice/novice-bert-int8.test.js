// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { erf, loadBert } from './novice-bert.js';
import { createUnigramTokenizer } from './novice-bert-int8.js';

const VOCAB = [
    '<s>',
    '<pad>',
    '</s>',
    '<unk>',
    '▁',
    'о',
    'ш',
    'и',
    'б',
    'к',
    'а',
    '▁ошибка',
    'шиб',
    '▁о',
    '5',
];
const SCORE = [0, 0, 0, 0, -3, -5, -6, -5, -6, -5, -5, -8, -7, -4, -5];

describe('токенизатор Unigram', () => {
    const tok = createUnigramTokenizer(VOCAB, SCORE);
    const pieces = (t) => tok.tokenize(t).map((i) => VOCAB[i]);

    it('выбирает самое вероятное разбиение', () => {
        // «▁ошибка» целиком (−8) вероятнее, чем «▁о» + «шиб» + «к» + «а» (−21).
        expect(pieces('ошибка')).toEqual(['▁ошибка']);
        expect(pieces('ошиб')).toEqual(['▁о', 'шиб']);
    });

    it('подряд идущие незнакомые знаки — одна неизвестная часть; пробелы и ширина знаков сводятся', () => {
        expect(pieces('ошибка ЖЖЖ')).toEqual(['▁ошибка', '▁', '<unk>']);
        expect(pieces('  ошибка\n\t５ ')).toEqual(pieces('ошибка 5 '));
    });

    it('encode: <s> … </s>, не длиннее предела', () => {
        const ids = [...tok.encode('ошибка ошибка ошибка ошибка', 4)];
        expect(ids).toEqual([0, 11, 11, 2]);
    });
});

/** Крошечная модель со случайными весами и её прямой проход «по определению» — эталон. */
function tiny() {
    const H = 16;
    const I = 32;
    const L = 2;
    const NH = 2;
    let s = 7;
    const rnd = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296 - 0.5) * 2;
    const f32 = (n, k = 1, add = 0) => Float32Array.from({ length: n }, () => rnd() * k + add);
    const i8 = (n) => Int8Array.from({ length: n }, () => Math.round(rnd() * 127));
    const T = [];
    const add = (name, a) => T.push([name, a]);
    add('word.q', i8(VOCAB.length * H));
    add('word.scale', f32(VOCAB.length, 0.002, 0.01));
    add('vocab.score', Float32Array.from(SCORE));
    add('pos', f32(32 * H, 0.2));
    add('type0', f32(H, 0.1));
    add('emb.ln.w', f32(H, 0.2, 1));
    add('emb.ln.b', f32(H, 0.2));
    const parts = [
        ['attention.self.query', H, H],
        ['attention.self.key', H, H],
        ['attention.self.value', H, H],
        ['attention.output.dense', H, H],
        ['intermediate.dense', H, I],
        ['output.dense', I, H],
    ];
    for (let l = 0; l < L; l++) {
        for (const [p, In, O] of parts) {
            add(`${l}.${p}.w`, i8(In * O));
            add(`${l}.${p}.ws`, f32(O, 0.001, 0.004));
            add(`${l}.${p}.b`, f32(O, 0.1));
        }
        for (const n of ['ln1', 'ln2']) {
            add(`${l}.${n}.w`, f32(H, 0.2, 1));
            add(`${l}.${n}.b`, f32(H, 0.2));
        }
    }
    const header = {
        format: 'nvbert-2',
        name: 'tiny',
        hidden: H,
        layers: L,
        heads: NH,
        inter: I,
        maxPos: 32,
        vocabSize: VOCAB.length,
        eps: 1e-12,
        query: 'о ',
        passage: 'к ',
        vocab: VOCAB,
        tensors: [],
    };
    let off = 0;
    for (const [name, a] of T) {
        header.tensors.push({
            name,
            kind: a instanceof Int8Array ? 'i8' : 'f32',
            offset: off,
            length: a.length,
        });
        off += Math.ceil(a.byteLength / 4) * 4;
    }
    let head = new TextEncoder().encode(JSON.stringify(header));
    const hl = Math.ceil(head.length / 4) * 4;
    const buf = new ArrayBuffer(8 + hl + off);
    const dv = new DataView(buf);
    dv.setUint32(0, 0x4e564254, true);
    dv.setUint32(4, hl, true);
    new Uint8Array(buf, 8, hl).fill(32).set(head);
    T.forEach(([, a], i) =>
        new Uint8Array(buf, 8 + hl + header.tensors[i].offset).set(
            new Uint8Array(a.buffer, a.byteOffset, a.byteLength),
        ),
    );
    const M = new Map(T);
    const norm = (x, l) => {
        const w = M.get(`${l}.w`);
        const b = M.get(`${l}.b`);
        return x.map((r) => {
            const mu = r.reduce((a, c) => a + c, 0) / H;
            const sd = Math.sqrt(r.reduce((a, c) => a + (c - mu) ** 2, 0) / H + 1e-12);
            return r.map((c, j) => ((c - mu) / sd) * w[j] + b[j]);
        });
    };
    const lin = (x, n, In, O) => {
        const w = M.get(`${n}.w`);
        const ws = M.get(`${n}.ws`);
        const b = M.get(`${n}.b`);
        return x.map((r) =>
            Array.from({ length: O }, (_, o) => {
                let z = 0;
                for (let i = 0; i < In; i++) z += r[i] * w[o * In + i];
                return z * ws[o] + b[o];
            }),
        );
    };
    const reference = (ids) => {
        let x = [...ids].map((id, t) =>
            Array.from(
                { length: H },
                (_, j) =>
                    M.get('word.q')[id * H + j] * M.get('word.scale')[id] +
                    M.get('pos')[t * H + j] +
                    M.get('type0')[j],
            ),
        );
        x = norm(x, 'emb.ln');
        const D = H / NH;
        for (let l = 0; l < L; l++) {
            const [q, k, v] = ['query', 'key', 'value'].map((n) =>
                lin(x, `${l}.attention.self.${n}`, H, H),
            );
            const ctx = x.map(() => new Array(H).fill(0));
            for (let h = 0; h < NH; h++)
                x.forEach((_, a) => {
                    const sc = x.map((__, b) => {
                        let z = 0;
                        for (let d = 0; d < D; d++) z += q[a][h * D + d] * k[b][h * D + d];
                        return Math.exp(z / Math.sqrt(D));
                    });
                    const sum = sc.reduce((p, c) => p + c, 0);
                    sc.forEach((p, b) => {
                        for (let d = 0; d < D; d++)
                            ctx[a][h * D + d] += (p / sum) * v[b][h * D + d];
                    });
                });
            const o = lin(ctx, `${l}.attention.output.dense`, H, H);
            x = norm(
                x.map((r, t) => r.map((c, j) => c + o[t][j])),
                `${l}.ln1`,
            );
            const mid = lin(x, `${l}.intermediate.dense`, H, I).map((r) =>
                r.map((c) => 0.5 * c * (1 + erf(c / Math.SQRT2))),
            );
            const f = lin(mid, `${l}.output.dense`, I, H);
            x = norm(
                x.map((r, t) => r.map((c, j) => c + f[t][j])),
                `${l}.ln2`,
            );
        }
        const out = Array.from({ length: H }, (_, j) => x.reduce((a, r) => a + r[j], 0) / x.length);
        const n = Math.hypot(...out);
        return out.map((c) => c / n);
    };
    return { buf, reference };
}

describe('модель с 8-битными весами', () => {
    const { buf, reference } = tiny();
    const model = loadBert(buf);

    it('совпадает с прямым проходом по определению — чётное и нечётное число частей', () => {
        for (const ids of [
            [0, 11, 2],
            [0, 13, 12, 2],
            [0, 4, 5, 6, 7, 8, 9, 10, 2],
        ]) {
            const v = model.forward(Int32Array.from(ids));
            const e = reference(ids);
            for (let j = 0; j < v.length; j++) expect(Math.abs(v[j] - e[j])).toBeLessThan(2e-3);
        }
    });

    it('повторный счёт — тот же вектор; вопрос и текст читаются со своими приставками', () => {
        const a = model.embed('ошибка', 32, 'query');
        expect([...model.embed('ошибка', 32, 'query')]).toEqual([...a]);
        expect([...model.embed('ошибка', 32, 'passage')]).not.toEqual([...a]);
        expect(Math.hypot(...a)).toBeCloseTo(1, 5);
        expect(model.info).toMatchObject({ builtin: true, hidden: 16, simd: true });
    });
});
