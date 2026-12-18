// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    createTokenizer,
    erf,
    loadBert,
    packBert,
    parseSafetensors,
} from './novice-bert.js';
import { identifyModelFiles, textHash, VectorCache } from './novice-neural-files.js';

// Эталон — маленький BERT со случайными весами и ответы transformers (scripts/fixtures/tiny-bert).
const DIR = resolve(__dirname, '../../../scripts/fixtures/tiny-bert');
const file = (n) => readFileSync(resolve(DIR, n));
const buf = (n) => {
    const b = file(n);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};
const expected = JSON.parse(file('expected.json').toString('utf8'));
const vocabText = file('vocab.txt').toString('utf8');
const config = JSON.parse(file('config.json').toString('utf8'));

const maxDiff = (a, b) => {
    let m = 0;
    for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
    return m;
};

describe('токенизатор WordPiece', () => {
    it('совпадает с BertTokenizer (регистр различается)', () => {
        const tok = createTokenizer(vocabText, { lowercase: false });
        expected.texts.forEach((t, i) => {
            expect([...tok.encode(t, 64)]).toEqual(expected.cased[i]);
        });
    });

    it('совпадает с BertTokenizer (нижний регистр, без диакритики: й → и, ё → е)', () => {
        const tok = createTokenizer(vocabText, { lowercase: true });
        expected.texts.forEach((t, i) => {
            expect([...tok.encode(t, 64)]).toEqual(expected.lower[i]);
        });
    });

    it('регистр по словарю: есть заглавные части слов — различает', () => {
        expect(createTokenizer(vocabText).lowercase).toBe(false);
        expect(createTokenizer('[PAD]\n[UNK]\n[CLS]\n[SEP]\nа\nб').lowercase).toBe(true);
    });

    it('без служебных частей словарь не принимается', () => {
        expect(() => createTokenizer('а\nб')).toThrow(/UNK/);
    });
});

describe('модель BERT', () => {
    const tensors = parseSafetensors(buf('model.safetensors'));
    const packed = packBert({ tensors, config, vocabText, tokenizerConfig: { do_lower_case: false } });

    it('safetensors: все тензоры с формой', () => {
        const w = tensors.get('embeddings.word_embeddings.weight');
        expect(w.shape).toEqual([config.vocab_size, config.hidden_size]);
        expect(w.data.length).toBe(config.vocab_size * config.hidden_size);
    });

    it('вектор [CLS] совпадает с transformers (WebAssembly SIMD и JS)', () => {
        for (const simd of [true, false]) {
            const m = loadBert(packed, { simd });
            expected.texts.forEach((t, i) => {
                expect(maxDiff(m.embed(t, 64), expected.vectors[i])).toBeLessThan(2e-5);
            });
        }
    });

    it('усреднение по частям слов (sentence-transformers mean)', () => {
        const m = loadBert(packBert({ tensors, config, vocabText, pooling: 'mean' }));
        expected.texts.forEach((t, i) => {
            expect(maxDiff(m.embed(t, 64), expected.mean[i])).toBeLessThan(2e-5);
        });
    });

    it('сведения о модели и сжатие таблицы частей слов', () => {
        const m = loadBert(packed);
        expect(m.info).toMatchObject({
            name: 'tiny-random-bert',
            hidden: 32,
            layers: 2,
            heads: 4,
            vocab: config.vocab_size,
        });
        expect(m.dim).toBe(32);
        // Таблица частей слов — 1 байт на число вместо 4.
        expect(packed.byteLength).toBeLessThan(buf('model.safetensors').byteLength);
    });

    it('словарь от другой модели — понятная ошибка', () => {
        expect(() =>
            packBert({ tensors, config, vocabText: `${vocabText}\nлишнее` }),
        ).toThrow(/разных моделей/);
    });

    it('длинный текст обрезается по длине модели', () => {
        const m = loadBert(packed);
        const v = m.embed('ошибка '.repeat(500), 512);
        expect(v.every(Number.isFinite)).toBe(true);
    });
});

describe('файлы модели и кэш векторов', () => {
    const files = [
        { name: 'model.safetensors', buffer: buf('model.safetensors') },
        { name: 'vocab.txt', buffer: buf('vocab.txt') },
        { name: 'config.json', buffer: buf('config.json') },
        { name: 'tokenizer_config.json', buffer: buf('tokenizer_config.json') },
    ];

    it('файлы распознаются по содержимому', () => {
        const f = identifyModelFiles(files);
        expect(f.config.hidden_size).toBe(32);
        expect(f.tokenizerConfig.do_lower_case).toBe(false);
        expect(f.pooling).toBe('cls');
        expect(f.name).toBe('tiny-random-bert');
        const pool = new TextEncoder().encode(
            JSON.stringify({ pooling_mode_cls_token: false, pooling_mode_mean_tokens: true }),
        ).buffer;
        expect(identifyModelFiles([...files, { name: 'config.json', buffer: pool }]).pooling).toBe(
            'mean',
        );
    });

    it('без весов, словаря или настроек — понятная ошибка', () => {
        expect(() => identifyModelFiles(files.slice(1))).toThrow(/safetensors/);
        expect(() => identifyModelFiles([files[0], files[2]])).toThrow(/vocab/);
        expect(() => identifyModelFiles(files.slice(0, 2))).toThrow(/config/);
    });

    it('кэш векторов: 8 бит, сохранение и привязка к модели', () => {
        const c = new VectorCache('m1', 32);
        const v = Float32Array.from({ length: 32 }, (_, i) => Math.sin(i) / 4);
        c.set('текст', v);
        expect(maxDiff(c.get('текст'), v)).toBeLessThan(0.003);
        expect(c.get('другой')).toBeNull();
        const back = VectorCache.decode(c.encode(), 'm1');
        expect(back.size).toBe(1);
        expect(maxDiff(back.get('текст'), v)).toBeLessThan(0.003);
        expect(VectorCache.decode(c.encode(), 'm2')).toBeNull();
    });

    it('хеш текста устойчив', () => {
        expect(textHash('abc')).toEqual(textHash('abc'));
        expect(textHash('abc')).not.toEqual(textHash('abd'));
    });
});

it('erf точна до 1e-6', () => {
    const ref = [
        [0, 0],
        [0.5, 0.5204998778],
        [1, 0.8427007929],
        [-1.5, -0.9661051465],
        [3, 0.9999779095],
    ];
    for (const [x, y] of ref) expect(Math.abs(erf(x) - y)).toBeLessThan(1e-6);
});
