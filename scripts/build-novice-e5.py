#!/usr/bin/env python3
"""
Собрать встроенную нейросеть помощника из multilingual-e5-small (intfloat, лицензия MIT).

Вход — ONNX с 8-битными весами (model_quantized.onnx) и tokenizer.json модели, выход — один файл
для js/features/novice/novice-bert.js: только русские и частые латинские части слов (остальные
~200 тысяч языков, которых в базе нет, убраны — токены русского текста от этого не меняются).

    python3 scripts/build-novice-e5.py <папка с моделью> assets/novice-model/e5-ru.bin
"""
import json
import re
import struct
import sys

import numpy as np
import onnx
from onnx import numpy_helper as nh

LATIN_LIMIT = 20000  # номера частей слов XLM-R упорядочены по частоте
KEEP = {'▁passage', '▁query'}  # приставки, с которыми модель училась
ALLOWED = re.compile(r'^[▁А-Яа-яЁё0-9 -~«»—–№“”„…°•·§€₽’‘]+$')
CYR = re.compile(r'[А-Яа-яЁё]')
PARTS = {
    'attention.self.query': 'attention/self/query',
    'attention.self.key': 'attention/self/key',
    'attention.self.value': 'attention/self/value',
    'attention.output.dense': 'attention/output/dense',
    'intermediate.dense': 'intermediate/dense',
    'output.dense': 'output/dense',
}


def main(src, dst):
    graph = onnx.load(f'{src}/model_quantized.onnx').graph
    init = {t.name: t for t in graph.initializer}
    arr = lambda n: nh.to_array(init[n])
    vocab = json.load(open(f'{src}/tokenizer.json', encoding='utf-8'))['model']['vocab']

    def dq(name):
        q = arr(f'{name}_quantized').astype(np.int32) - int(arr(f'{name}_zero_point'))
        return q * float(arr(f'{name}_scale'))

    keep = [0, 1, 2, 3]
    for i, (tok, _) in enumerate(vocab):
        if i > 3 and tok != '<mask>' and ALLOWED.match(tok):
            if CYR.search(tok) or i < LATIN_LIMIT or tok in KEEP or len(tok.lstrip('▁')) <= 1:
                keep.append(i)
    word = dq('embeddings.word_embeddings.weight')[keep]
    scale = np.maximum(np.abs(word).max(1) / 127, 1e-9)
    H = word.shape[1]
    out = []
    add = lambda n, a: out.append((n, a))
    add('word.q', np.round(word / scale[:, None]).astype(np.int8))
    add('word.scale', scale.astype(np.float32))
    add('vocab.score', np.array([vocab[i][1] for i in keep], np.float32))
    add('pos', dq('embeddings.position_embeddings.weight').astype(np.float32))
    add('type0', dq('embeddings.token_type_embeddings.weight')[0].astype(np.float32))
    add('emb.ln.w', arr('embeddings.LayerNorm.weight'))
    add('emb.ln.b', arr('embeddings.LayerNorm.bias'))
    # MatMulInteger → имя слоя видно по имени узла: /encoder/layer.0/attention/self/query/MatMul_quant
    mats = {}
    for n in graph.node:
        if n.op_type == 'MatMulInteger':
            mats[n.name] = n.input[1].removesuffix('_quantized')
    layers = 12
    for l in range(layers):
        for part, path in PARTS.items():
            node = [m for m in mats if f'/layer.{l}/{path}/' in m]
            assert len(node) == 1, (l, part, node)
            w = mats[node[0]]
            q = arr(f'{w}_quantized').astype(np.int32) - arr(f'{w}_zero_point').astype(np.int32)[None, :]
            s = arr(f'{w}_scale').astype(np.float32)
            assert np.abs(q).max() <= 128, np.abs(q).max()
            add(f'{l}.{part}.w', np.clip(q, -127, 127).astype(np.int8).T.copy())
            add(f'{l}.{part}.ws', s)
            add(f'{l}.{part}.b', arr(f'encoder.layer.{l}.{part}.bias'))
        for a, b in (('ln1', 'attention.output'), ('ln2', 'output')):
            add(f'{l}.{a}.w', arr(f'encoder.layer.{l}.{b}.LayerNorm.weight'))
            add(f'{l}.{a}.b', arr(f'encoder.layer.{l}.{b}.LayerNorm.bias'))
    head = dict(
        format='nvbert-2', name='multilingual-e5-small', license='MIT', hidden=H, layers=layers,
        heads=12, inter=1536, maxPos=512, vocabSize=len(keep), eps=1e-12, act='gelu',
        pooling='mean', tokenizer='unigram', query='query: ', passage='passage: ',
        vocab=[vocab[i][0] for i in keep], tensors=[],
    )
    off = 0
    for n, a in out:
        kind = 'i8' if a.dtype == np.int8 else 'f32'
        assert kind == 'i8' or a.dtype == np.float32, (n, a.dtype)
        head['tensors'].append(dict(name=n, kind=kind, offset=off, length=int(a.size)))
        off += (a.nbytes + 3) // 4 * 4
    h = json.dumps(head, ensure_ascii=False, separators=(',', ':')).encode()
    h += b' ' * (-len(h) % 4)
    with open(dst, 'wb') as f:
        f.write(struct.pack('<II', 0x4E564254, len(h)) + h)
        for _, a in out:
            b = a.tobytes()
            f.write(b + b'\0' * (-len(b) % 4))
    print(f'частей слов {len(keep)}, {(8 + len(h) + off) / 1e6:.1f} МБ')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
