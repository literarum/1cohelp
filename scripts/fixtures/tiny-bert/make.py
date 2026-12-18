"""Эталон для novice-bert.test.js: маленький BERT со случайными весами (не обученный, без
чьих-либо данных) и ответы transformers — части слов и векторы предложений.

Запуск: python make.py (нужны torch, transformers, safetensors). Пишет model.safetensors,
vocab.txt, config.json, tokenizer_config.json, expected.json рядом с собой.
"""
import json
import os

import torch
from safetensors.torch import save_file
from transformers import BertConfig, BertModel, BertTokenizer

HERE = os.path.dirname(os.path.abspath(__file__))
torch.manual_seed(7)

special = ['[PAD]', '[UNK]', '[CLS]', '[SEP]', '[MASK]']
letters = list('абвгдеёжзийклмнопрстуфхцчшщъыьэюяabcdefghijklmnopqrstuvwxyz0123456789')
words = ['ошибка', 'серт', 'сертификат', 'ключ', 'носител', 'не', 'найден', 'подпись', 'отчёт',
         'Ошибка', 'ФНС', 'МЧД', 'крипто', 'про', 'отправ', 'ить', 'ка', 'клиент', 'рут', 'окен',
         'флеш', 'компьютер', 'находит', 'с', 'й', 'и', 'е', 'ё']
cont = ['##' + x for x in letters + ['ить', 'ка', 'ки', 'ов', 'ер', 'ние', 'ия', 'ен', 'ую', 'ой', 'ый']]
punct = list('.,!?:;-()«»"\'/')
vocab = []
for t in special + words + letters + cont + punct:
    if t not in vocab:
        vocab.append(t)
with open(os.path.join(HERE, 'vocab.txt'), 'w', encoding='utf-8') as f:
    f.write('\n'.join(vocab) + '\n')

cfg = BertConfig(vocab_size=len(vocab), hidden_size=32, num_hidden_layers=2,
                 num_attention_heads=4, intermediate_size=64, max_position_embeddings=64,
                 hidden_act='gelu', layer_norm_eps=1e-12)
model = BertModel(cfg, add_pooling_layer=True).eval()
with torch.no_grad():
    for p in model.parameters():
        p.normal_(0, 0.4)
state = {k: v.contiguous() for k, v in model.state_dict().items() if v.dtype == torch.float32}
save_file(state, os.path.join(HERE, 'model.safetensors'))
d = cfg.to_dict()
d['_name_or_path'] = 'tiny-random-bert'
with open(os.path.join(HERE, 'config.json'), 'w') as f:
    json.dump(d, f, indent=1)
with open(os.path.join(HERE, 'tokenizer_config.json'), 'w') as f:
    json.dump({'do_lower_case': False, 'tokenizer_class': 'BertTokenizer'}, f)

texts = [
    'Ошибка: ключевой носитель не найден!',
    'компьютер не находит флешку с подписью',
    'КриптоПро не видит рутокен (МЧД, ФНС)',
    'отправить отчёт — «ошибка»… йод ёж',
    'Z' * 120 + ' 0x8009001A',
    '',
]
# Эталон считает с тем же 8-битным сжатием таблицы частей слов, что и браузер.
emb = model.embeddings.word_embeddings.weight.data
scale = emb.abs().max(dim=1, keepdim=True).values / 127
scale[scale == 0] = 1
with torch.no_grad():
    model.embeddings.word_embeddings.weight.copy_(torch.round(emb / scale) * scale)

out = {'cased': [], 'lower': [], 'vectors': [], 'mean': []}
for lower in (False, True):
    tok = BertTokenizer(os.path.join(HERE, 'vocab.txt'), do_lower_case=lower)
    for t in texts:
        out['lower' if lower else 'cased'].append(tok.encode(t, max_length=64, truncation=True))
tok = BertTokenizer(os.path.join(HERE, 'vocab.txt'), do_lower_case=False)
with torch.no_grad():
    for t in texts:
        ids = torch.tensor([tok.encode(t, max_length=64, truncation=True)])
        h = model(input_ids=ids).last_hidden_state[0]
        out['vectors'].append(torch.nn.functional.normalize(h[0], dim=0).tolist())
        out['mean'].append(torch.nn.functional.normalize(h.mean(0), dim=0).tolist())
out['texts'] = texts
with open(os.path.join(HERE, 'expected.json'), 'w', encoding='utf-8') as f:
    json.dump(out, f, ensure_ascii=False)
print('vocab', len(vocab), 'params', sum(p.numel() for p in model.parameters()))
