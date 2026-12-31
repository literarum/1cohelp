'use strict';

/**
 * Глубокое обучение помощника (novice-deep.js) и его применение: гибридные подсказки, ответы
 * из переписок, «Обработать». Все тексты — вымышленные.
 */

import { describe, it, expect } from 'vitest';
import {
    scrubText,
    corpusFromChats,
    mergeCorpus,
    trainDeep,
    reviveDeep,
    termWeigher,
    tokens,
    MAX_CORPUS_TEXTS,
} from './novice-deep.js';
import { buildKnowledge, advise, answerQuality } from './novice-knowledge.js';
import { rewriteText } from './novice-rewrite.js';

/** Детерминированный генератор вымышленного корпуса. */
function rng(seed) {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 2 ** 32;
    };
}
const pick = (r, list) => list[Math.floor(r() * list.length)];

const FILLER = ['сегодня', 'снова', 'опять', 'утром', 'вечером', 'срочно', 'вдруг', 'потом'];
const WHO = ['клиент', 'бухгалтер', 'директор', 'партнер', 'оператор'];
/** «кукумбер» — вымышленный сленг для «сертификат»: встречается в тех же контекстах. */
const CERT_CTX = [
    (x) => `${x} истек нужно продлить ${x} в удостоверяющем центре`,
    (x) => `новый ${x} установили в хранилище и привязали к учетной записи`,
    (x) => `срок действия ${x} закончился продлите ${x} заранее`,
    (x) => `закрытый ключ ${x} лежит на токене пин код от токена`,
];
const PRINT_CTX = [
    () => 'принтер не печатает бумага застряла в лотке',
    () => 'драйвер принтера переустановили печать пошла',
    () => 'картридж принтера закончился замените картридж',
];
const MAIL_CTX = [
    () => 'почта не приходит письма застряли в папке спам',
    () => 'настройки почтового ящика проверьте сервер входящих писем',
];
const VY_CTX = [
    [
        'почисть кэш браузера и перезапусти программу',
        'почистите кэш браузера и перезапустите программу',
    ],
    ['скопируй текст ошибки целиком', 'скопируйте текст ошибки целиком'],
    ['почисти историю и попробуй снова', 'почистите историю и попробуйте снова'],
];

function syntheticCorpus(n = 1400, seed = 7) {
    const r = rng(seed);
    const chat = [];
    for (let i = 0; i < n; i++) {
        const kind = r();
        const head = `${pick(r, FILLER)} ${pick(r, WHO)} говорит`;
        if (kind < 0.45)
            chat.push(`${head} ${pick(r, CERT_CTX)(r() < 0.6 ? 'кукумбер' : 'сертификат')} протух`);
        else if (kind < 0.65) chat.push(`${head} ${pick(r, PRINT_CTX)()}`);
        else if (kind < 0.8) chat.push(`${head} ${pick(r, MAIL_CTX)()}`);
        else if (kind < 0.9)
            chat.push(`подскажите пожалуйста ${pick(r, WHO)} ${pick(r, FILLER)} ждет`);
        else chat.push(pick(r, VY_CTX)[r() < 0.5 ? 0 : 1]);
    }
    const base = [
        'Продление сертификата\nСертификат продлевается в удостоверяющем центре до окончания срока действия.',
        'Установка сертификата\nУстановите сертификат в хранилище и привяжите к учетной записи.',
        'Закрытый ключ сертификата\nКлюч хранится на токене, нужен пин код токена.',
        'Принтер не печатает\nПроверьте лоток, бумагу, картридж и драйвер принтера.',
        'Почта не приходит\nПроверьте папку спам и настройки сервера входящих писем.',
        'Кэш браузера\nПочистите кэш браузера и перезапустите программу.',
    ];
    const pairs = [];
    for (let i = 0; i < 120; i++)
        pairs.push([
            `подскажите ${pick(r, WHO)} кукумбер истек что делать`,
            'продлите сертификат в удостоверяющем центре заранее',
        ]);
    return { chat, base, pairs };
}

let trained = null;
async function model() {
    if (!trained) trained = await trainDeep(syntheticCorpus(), { dim: 16, minCount: 3 });
    return trained;
}

describe('обезличивание корпуса', () => {
    it('вырезает ссылки, @упоминания, почту, телефон и имя после представления', () => {
        const t = scrubText(
            'Добрый день, меня зовут Ариадна. Пишите на test.user@example.org или +7 900 000-00-00, бот @Demo_Bot_01, см. https://example.org/a',
        );
        expect(t).not.toMatch(/Ариадна|example\.org|900|@Demo/);
        expect(t).toContain('{имя}');
    });
    it('отбрасывает слишком короткие сообщения', () => {
        expect(scrubText('ок')).toBe('');
        expect(scrubText('👍👍👍👍👍')).toBe('');
    });
    it('пары «сообщение → ответ» — только между разными участниками, без повторов', () => {
        const chats = [
            {
                messages: [
                    { id: 1, fromId: 'a', text: 'кукумбер истек что делать дальше' },
                    { id: 2, fromId: 'b', replyTo: 1, text: 'продлите сертификат в центре' },
                    { id: 3, fromId: 'a', replyTo: 1, text: 'сам себе отвечаю на вопрос' },
                    { id: 4, fromId: 'b', replyTo: 1, text: 'продлите сертификат в центре' },
                ],
            },
        ];
        const c = corpusFromChats(chats);
        expect(c.pairs).toEqual([
            ['кукумбер истек что делать дальше', 'продлите сертификат в центре'],
        ]);
        expect(c.texts).toHaveLength(3);
        // Корпус хранит только тексты: ни авторов, ни номеров сообщений.
        expect(JSON.stringify(c)).not.toMatch(/fromId|"a"|"b"/);
    });
    it('слияние: новые тексты первыми, повторы убираются, объём ограничен', () => {
        const m = mergeCorpus(
            { texts: ['старый текст', 'общий текст'], pairs: [] },
            {
                texts: ['новый текст', 'общий текст'],
                pairs: [['вопрос один', 'ответ один']],
            },
        );
        expect(m.texts).toEqual(['новый текст', 'общий текст', 'старый текст']);
        expect(m.pairs).toHaveLength(1);
        expect(MAX_CORPUS_TEXTS).toBeGreaterThan(100000);
    });
});

describe('обучение векторов слов (PPMI + SVD)', () => {
    it('сленг оказывается рядом с термином базы, модель сериализуется и восстанавливается', async () => {
        const m = await model();
        expect(m.stats.vocab).toBeGreaterThan(40);
        expect(m.stats.tokens).toBeGreaterThan(10000);
        const d = reviveDeep(JSON.parse(JSON.stringify(m)));
        expect(d).not.toBeNull();
        const near = d.neighbours('кукумбер', 3).map((x) => x.word);
        expect(near).toContain('сертификат');
        expect(d.stemCos('кукумбер', 'сертификат')).toBeGreaterThan(
            d.stemCos('кукумбер', 'принтер'),
        );
        // Тексты сравниваются по смыслу: про сертификат ближе к сертификату, чем к принтеру.
        const q = d.embed('кукумбер протух');
        expect(d.cos(q, d.embed('Продление сертификата'))).toBeGreaterThan(
            d.cos(q, d.embed('Принтер не печатает')),
        );
    });
    it('вес слов запроса: вежливость весит мало, термин — полностью', async () => {
        const d = reviveDeep(await model());
        const base = new Map([
            ['сертификат', 0.5],
            ['принтер', 0.2],
        ]);
        const w = termWeigher(d, (s) => base.get(s) || 0);
        const [polite] = tokens('подскажите').stems;
        expect(w(polite)).toBeLessThan(0.5);
        expect(w('сертификат')).toBe(1);
    });
    it('формы на «ты» → «Вы» выучены из переписок', async () => {
        const m = await model();
        const map = new Map(m.imperatives);
        expect(map.get('почисть')).toBe('почистите');
        expect(map.get('скопируй')).toBe('скопируйте');
    });
    it('неподходящая модель не восстанавливается', () => {
        expect(reviveDeep(null)).toBeNull();
        expect(reviveDeep({ version: -1 })).toBeNull();
    });
});

describe('гибридные подсказки с глубокой моделью', () => {
    const bookmarks = [
        {
            id: 1,
            title: 'Продление сертификата',
            description:
                'Сертификат продлевается в удостоверяющем центре до окончания срока действия.',
        },
        { id: 2, title: 'Принтер не печатает', description: 'Проверьте лоток, бумагу и драйвер.' },
        { id: 3, title: 'Почта не приходит', description: 'Проверьте папку спам и сервер писем.' },
    ];
    const deps = (extra = {}) => ({
        starter: false,
        getAll: async (s) => (s === 'bookmarks' ? bookmarks : []),
        getOne: async () => undefined,
        ...extra,
    });

    it('без глубокой модели слово сленга не находит материал, с ней — находит по смыслу', async () => {
        const plain = await buildKnowledge(deps());
        expect(advise(plain, { notes: 'кукумбер протух' }).materials).toHaveLength(0);
        const k = await buildKnowledge(deps({ deep: reviveDeep(await model()) }));
        expect(k.dense).toBeTruthy();
        const a = advise(k, { notes: 'кукумбер протух' });
        expect(a.materials[0].key).toBe('bm:1');
        expect(a.materials[0].why).toContain('по смыслу');
    });
    it('совпадение по словам по-прежнему работает', async () => {
        const k = await buildKnowledge(deps({ deep: reviveDeep(await model()) }));
        expect(advise(k, { notes: 'принтер не печатает' }).materials[0].key).toBe('bm:2');
    });
    it('из соседних статей первая — та, чьё название целиком об обращении; OLD не мешает', async () => {
        const text = 'Принтер не печатает: проверьте лоток, бумагу и драйвер.';
        const list = [
            { id: 1, title: 'Принтер не печатает чеки кассы склада (2/3)', description: text },
            { id: 2, title: 'OLD Принтер не печатает (1/3)', description: text },
            ...bookmarks.filter((b) => b.id !== 2).map((b) => ({ ...b, id: b.id + 10 })),
        ];
        const k = await buildKnowledge(
            deps({
                deep: reviveDeep(await model()),
                getAll: async (s) => (s === 'bookmarks' ? list : []),
            }),
        );
        const { materials } = advise(k, { notes: 'принтер не печатает' });
        expect(materials[0].key).toBe('bm:2');
        // Метка «Скорее всего, это» бывает только у первой подсказки.
        expect(materials.slice(1).some((m) => m.lead)).toBe(false);
    });
    it('поиск по группам векторов (IVF) на большой базе находит то же по смыслу', async () => {
        // ivfMin: 1 — группы строятся и на трёх материалах (обычно с 20 000).
        const k = await buildKnowledge(deps({ deep: reviveDeep(await model()), ivfMin: 1 }));
        expect(k.dense.ivf?.t?.nl).toBeGreaterThan(0);
        expect(k.dense.ivf.b.ids).toHaveLength(k.dense.keys.length);
        const a = advise(k, { notes: 'кукумбер протух' });
        expect(a.materials[0].key).toBe('bm:1');
        expect(a.materials[0].why).toContain('по смыслу');
        const plain = await buildKnowledge(deps({ deep: reviveDeep(await model()) }));
        expect(plain.dense.ivf).toBeNull();
    });
});

describe('единый фильтр ответов из переписок (и найденных по смыслу)', () => {
    // Ответы наставника: без них ответ из переписки должен ещё пройти проверку полезности.
    const pair = (q, a, extra = {}) => ({ q, a, src: 'mentor', ...extra });
    const dialogs = {
        pairs: [
            pair(
                'кукумбер истек у клиента что делать с продлением',
                'продлите сертификат в удостоверяющем центре заранее',
            ),
            pair(
                'у бухгалтера кукумбер истек как быть с продлением',
                'продлите сертификат в удостоверяющем центре заранее, до окончания срока',
            ),
            pair(
                'кукумбер истек у директора что делать с продлением',
                'переустановите программу целиком',
                { ok: false },
            ),
            // Другие темы: векторы ответов центрируются, без них «похоже всё на всё».
            ...[
                'принтер не печатает бумага застряла в лотке что делать',
                'принтер не печатает картридж закончился как быть',
            ].map((q) => pair(q, 'проверьте лоток бумагу и картридж принтера, замените картридж')),
            ...[
                'почта не приходит письма застряли что делать',
                'почта не приходит письма пропали как быть',
            ].map((q) => pair(q, 'проверьте папку спам и настройки сервера входящих писем')),
        ],
        replies: [],
        tips: [],
    };
    const deps = async () => ({
        starter: false,
        deep: reviveDeep(await model()),
        getAll: async () => [],
        getOne: async (s, key) => (key === 'noviceDialogs' ? dialogs : undefined),
    });
    const NOTES = 'кукумбер истек у клиента что делать с продлением';

    it('«не помогло» не подсказывается, отвергнутое и почти тот же ответ — тоже', async () => {
        const k = await buildKnowledge(await deps());
        expect(k.answers).toBeTruthy();
        const a = advise(k, { notes: NOTES });
        const shown = [...a.colleagues, ...a.replies];
        expect(shown.length).toBeGreaterThan(0);
        expect(shown.map((c) => c.answer).join(' ')).not.toMatch(/переустановите программу/);
        const first = shown[0];
        const b = advise(k, { notes: NOTES, exclude: new Set([`reply|${first.key}`]) });
        const again = [...b.colleagues, ...b.replies].map((c) => c.answer);
        expect(again.some((x) => /продлите сертификат/.test(x))).toBe(false);
    });
});

describe('полезность ответа из переписки', () => {
    const index = {
        df: new Map(
            [
                ['сертификат', 5],
                ['продл', 5],
                ['центр', 5],
                ['удостоверя', 5],
            ].map(([a, b]) => [a, b]),
        ),
    };
    it('болтовня, смех и отметки ошибки — не подсказываются', () => {
        expect(answerQuality('лол, ну бывает', index)).toBe(0);
        expect(answerQuality('Можете не ждать, висит ❌ [ошибка] и всё тут', index)).toBe(0);
        expect(answerQuality('ок', index)).toBe(0);
    });
});

describe('«Обработать»: новые правила', () => {
    it('@упоминание не исправляется', () => {
        const r = rewriteText('Перерывы здесь @Demo_Bot_1CO, вопросы там', {
            tone: 'professional',
        });
        expect(r.text).toContain('@Demo_Bot_1CO');
    });
    it('частицы через дефис и «чтобы» перед глаголом', () => {
        expect(rewriteText('нужно клиенту что то делать?').text).toBe(
            'Нужно клиенту что-то делать?',
        );
        expect(rewriteText('кто то звонил').text).toBe('Кто-то звонил');
        expect(rewriteText('что бы продлить подпись, нужна заявка').text).toMatch(
            /^Чтобы продлить/,
        );
        // «что бы вы сделали» — не союз; «то же самое» и «как то, что» не трогаются.
        expect(rewriteText('что бы вы сделали?').text).toBe('Что бы вы сделали?');
        expect(rewriteText('Это не то, что то же самое').text).toContain('что то же');
        expect(rewriteText('как то, что вы видите').text).toMatch(/^Как то,/);
    });
    it('выученные формы «ты» → «Вы» и сленг (только если словарь считает слово ошибкой)', () => {
        const learned = {
            imperatives: [['почисть', 'почистите']],
            jargon: [['кукумбера', 'сертификата']],
        };
        const speller = { ready: true, check: (w) => ({ ok: w !== 'кукумбера', suggestions: [] }) };
        const r = rewriteText('Почисть кэш и проверь срок кукумбера', {
            tone: 'professional',
            learned,
            speller,
        });
        expect(r.text).toContain('Почистите');
        expect(r.text).toContain('сертификата');
        const friendly = rewriteText('почисть кэш', { tone: 'friendly', learned });
        expect(friendly.text).toMatch(/почисть/i);
        // Без словаря сленг не меняется: нельзя отличить ошибку от редкого слова.
        expect(rewriteText('срок кукумбера', { learned }).text).toContain('кукумбера');
    });
});
