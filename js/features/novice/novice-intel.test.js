'use strict';

/**
 * Стратегии интеллекта помощника (все данные — вымышленные):
 *  • морфология (Snowball) в индексах подсказок;
 *  • ассоциации «вопрос → материал» из ссылок наставника и действий специалиста;
 *  • массовые проблемы — всплески похожих обращений.
 */

import { describe, it, expect } from 'vitest';
import { ruStem } from './novice-stem.js';
import {
    assocTerms,
    assocVotes,
    buildAssoc,
    recordAssoc,
    urlKey,
    MAX_LEARNED,
} from './novice-assoc.js';
import { detectBursts, burstsFor } from './novice-trends.js';
import { buildKnowledge, advise } from './novice-knowledge.js';
import { KB_ID } from './novice-kb.js';
import { SemanticIndex } from '../semantic-engine.js';
import { messageRefs, mineStaffChats } from './novice-chat-mining.js';
import { parseTelegramJson } from './novice-dialogs.js';

describe('ruStem — Snowball для русского', () => {
    it('сводит формы одного слова к одной основе', () => {
        expect(ruStem('внешних')).toBe(ruStem('внешней'));
        expect(ruStem('подпись')).toBe(ruStem('подписи'));
        expect(ruStem('сертификата')).toBe(ruStem('сертификаты'));
        expect(ruStem('отчёт')).toBe(ruStem('отчеты'));
        expect(ruStem('налоговой')).toBe(ruStem('налоговая'));
    });
    it('не трогает латиницу, числа и короткие слова', () => {
        expect(ruStem('0x80090010')).toBe('0x80090010');
        expect(ruStem('лк')).toBe('лк');
        expect(ruStem('tokens')).toBe('token');
    });
});

describe('SemanticIndex: другие формы слова (conflate)', () => {
    const docs = [
        { id: 'a', fields: ['Ошибка установки внешней компоненты'] },
        { id: 'b', fields: ['Компоненты отчётности и их назначение'] },
    ];
    it('без морфологии «внешних» не находит «внешней»; с ней — находит', () => {
        const plain = new SemanticIndex(docs, { learn: false });
        const morph = new SemanticIndex(docs, { learn: false, conflate: ruStem });
        expect(plain.search('внешних').hits).toHaveLength(0);
        expect(morph.search('внешних').hits.map((h) => h.id)).toEqual(['a']);
        expect(morph.search('внешних компоненты', { match: 'some' }).hits[0].id).toBe('a');
    });
    it('точная форма весомее другой формы', () => {
        const idx = new SemanticIndex(
            [
                { id: 'exact', fields: ['Внешних носителей нет'] },
                { id: 'form', fields: ['Внешней ссылки нет'] },
            ],
            { learn: false, conflate: ruStem },
        );
        expect(idx.search('внешних').hits[0].id).toBe('exact');
    });
});

describe('ассоциации «вопрос → материал»', () => {
    it('urlKey: страница Confluence по номеру, прочие адреса — без протокола и «/»', () => {
        expect(urlKey('https://wiki.example/spaces/S/pages/12345/Title')).toBe('page:12345');
        expect(urlKey('https://wiki.example/pages/viewpage.action?pageId=777')).toBe('page:777');
        expect(urlKey('https://www.Example.org/path/')).toBe('example.org/path');
        expect(urlKey('не адрес')).toBe('');
    });

    it('похожий вопрос голосует за материал, непохожий — нет', () => {
        const a = buildAssoc([
            { q: 'как перенести подпись на другой компьютер через флешку', item: 'kb:copy:0' },
        ]);
        const near = assocVotes(a, 'клиент хочет перенести подпись на новый компьютер');
        const far = assocVotes(a, 'не уходит декларация по НДС');
        expect(near.get('kb:copy:0')).toBeGreaterThan(0.3);
        expect(far.size).toBe(0);
    });

    it('recordAssoc: повтор усиливает связь, 👎 даёт отрицательный голос, список ограничен', () => {
        const l = {};
        const now = Date.UTC(2026, 0, 10);
        recordAssoc(l, { item: 'bm:1', query: 'перенос подписи флешка', signal: 'open', now });
        recordAssoc(l, { item: 'bm:1', query: 'перенос подписи флешка', signal: 'up', now });
        expect(l.assoc).toHaveLength(1);
        expect(l.assoc[0].w).toBeCloseTo(1.35, 5);
        recordAssoc(l, { item: 'bm:2', query: 'перенос подписи флешка', signal: 'down', now });
        const v = assocVotes(buildAssoc(l.assoc), 'перенос подписи флешка', now);
        expect(v.get('bm:1')).toBeGreaterThan(0);
        expect(v.get('bm:2')).toBeLessThan(0);
        // Одно слово — не описание проблемы.
        recordAssoc(l, { item: 'bm:3', query: 'подпись', signal: 'up', now });
        expect(l.assoc.some((x) => x.item === 'bm:3')).toBe(false);
        for (let i = 0; i < MAX_LEARNED + 20; i++)
            recordAssoc(l, {
                item: `bm:${i}`,
                query: `вопрос номер ${i} про сертификат`,
                signal: 'open',
                now,
            });
        expect(l.assoc.length).toBe(MAX_LEARNED);
    });

    it('assocTerms: служебные слова и числа не учитываются', () => {
        expect(
            [...assocTerms('Подскажите пожалуйста, клиент 1234 не может отправить')].map(
                (x) => x[1],
            ),
        ).toEqual(['может', 'отправить']);
    });
});

describe('чаты: ссылки ответа наставника', () => {
    it('text_link из выгрузки Telegram сохраняется, созвоны отбрасываются', () => {
        const chats = parseTelegramJson({
            name: 'Рабочий чат',
            messages: [
                {
                    type: 'message',
                    id: 1,
                    from: 'А',
                    from_id: 'u1',
                    date_unixtime: '1700000000',
                    text: [
                        'Смотри ',
                        {
                            type: 'text_link',
                            text: 'статью',
                            href: 'https://wiki.example/pages/42/x',
                        },
                    ],
                },
            ],
        });
        expect(chats[0].messages[0].links).toEqual(['https://wiki.example/pages/42/x']);
        expect(
            messageRefs([
                { text: 'созвон https://telemost.example/j/1 и https://wiki.example/pages/7/y.' },
                { text: 'ещё', links: ['https://wiki.example/pages/42/x'] },
            ]),
        ).toEqual(['https://wiki.example/pages/7/y', 'https://wiki.example/pages/42/x']);
    });

    it('пара «вопрос коллеги → ответ наставника» несёт ссылки ответа', () => {
        const t0 = 1700000000000;
        const res = mineStaffChats(
            [
                {
                    name: 'Рабочий чат',
                    messages: [
                        {
                            id: 1,
                            fromId: 'n',
                            from: 'Н',
                            date: t0,
                            text: 'Как перенести подпись клиента на другой компьютер?',
                        },
                        {
                            id: 2,
                            fromId: 'm',
                            from: 'М',
                            date: t0 + 60000,
                            replyTo: 1,
                            text: 'Делается копия контейнера закрытого ключа, инструкция по ссылке',
                            links: ['https://wiki.example/pages/555/copy'],
                        },
                    ],
                },
            ],
            { mentorIds: ['m'], threads: false },
        );
        const pair = res.pairs.find((p) => /перенести подпись/.test(p.q));
        expect(pair?.refs).toEqual(['https://wiki.example/pages/555/copy']);
    });
});

describe('массовые проблемы', () => {
    const DAY = 86400000;
    const now = Date.UTC(2026, 9, 13, 12);
    const iso = (t) => new Date(t).toISOString().slice(0, 10);
    const background = [
        'не уходит декларация по НДС',
        'как добавить нового руководителя в учетную запись',
        'требование из налоговой не пришло в программу',
        'не открывается личный кабинет',
        'вопрос по продлению тарифа',
        'ошибка при проверке сертификата',
    ];
    const records = [];
    for (let d = 3; d < 30; d++)
        background.forEach((text, i) =>
            records.push({ day: iso(now - d * DAY), text, client: `c${d}-${i}` }),
        );
    for (let i = 0; i < 7; i++)
        records.push({
            day: iso(now - (i % 2) * DAY),
            text: `при отправке крит — истек срок лицензии, клиент ${i}`,
            client: `x${i}`,
        });
    // Пакетная выгрузка одного текста — не всплеск.
    for (let i = 0; i < 9; i++)
        records.push({ day: iso(now), text: 'акт сверки по налогам', client: `y${i}` });
    records.push({ day: iso(now), text: 'не уходит декларация по НДС', client: 'z' });

    it('находит всплеск и подписывает его словами обращений', () => {
        const b = detectBursts(records, { now });
        expect(b).toHaveLength(1);
        expect(b[0].label).toMatch(/истек|лицензии/);
        expect(b[0].count).toBe(7);
        expect(b[0].expected).toBeLessThan(1);
    });

    it('обычный фон — без всплесков; заметки о той же проблеме узнаются', () => {
        expect(detectBursts(records, { now: now - 5 * DAY })).toEqual([]);
        const b = detectBursts(records, { now });
        expect(burstsFor(b, 'Клиент: крит, истек срок лицензии')).toHaveLength(1);
        expect(burstsFor(b, 'не открывается кабинет')).toHaveLength(0);
    });

    it('совет в подсказках и список «Сейчас часто обращаются»', async () => {
        const appeals = records.map((r, i) => ({
            id: i + 1,
            question: r.text,
            inn: String(7700000000 + i),
            uploadedAt: `${r.day}T09:00:00`,
        }));
        const k = await buildKnowledge({
            starter: false,
            now,
            getAll: async (s) => (s === 'clientAnalyticsRecords' ? appeals : []),
            getOne: async () => undefined,
        });
        expect(k.bursts.length).toBe(1);
        const a = advise(k, { notes: 'Клиент: при отправке крит — истек срок лицензии' });
        expect(a.trend?.label).toBe(k.bursts[0].label);
        expect(a.tips[0]).toMatch(/массовую проблему/);
        expect(advise(k, { notes: '' }).trends).toHaveLength(1);
    });
});

describe('ассоциации в подсказках', () => {
    const kb = {
        id: KB_ID,
        articles: [
            {
                id: '555#0',
                title: 'Создание копии контейнера закрытого ключа',
                text: 'Откройте КриптоПро CSP, вкладка «Сервис», «Скопировать». Выберите контейнер и носитель.',
                url: 'https://wiki.example/spaces/S/pages/555/copy',
            },
            {
                id: '556#0',
                title: 'Установка драйвера носителя',
                text: 'Скачайте драйвер носителя с сайта производителя и установите его на компьютер.',
                url: 'https://wiki.example/spaces/S/pages/556/driver',
            },
        ],
    };
    const dialogs = {
        id: 'noviceDialogs',
        pairs: [
            {
                q: 'Как перенести подпись клиента на другой компьютер через флешку?',
                a: 'Делается копия контейнера, инструкция по ссылке',
                src: 'mentor',
                refs: ['https://wiki.example/spaces/S/pages/555/copy?focus=1'],
            },
        ],
    };
    const deps = (extra = {}) => ({
        starter: false,
        getAll: async () => [],
        getOne: async (s, key) =>
            s === 'preferences' ? { [KB_ID]: kb, noviceDialogs: dialogs }[key] : undefined,
        ...extra,
    });

    it('вопрос коллеги со ссылкой наставника поднимает статью для похожего вопроса', async () => {
        const k = await buildKnowledge(deps());
        expect(k.counts.assoc).toBe(1);
        const a = advise(k, { notes: 'Хотят перенести подпись на новый компьютер, флешка есть' });
        expect(a.materials[0].key).toBe('kb:555#0:0');
        expect(a.materials[0].why).toContain('помогало в похожих вопросах');
        expect(a.query).toBeTruthy();
    });

    it('открытие материала специалистом запоминается для похожих обращений', async () => {
        const k = await buildKnowledge(deps());
        const notes = 'компьютер не видит токен, просит драйвер';
        const learning = { topics: {}, helpful: {}, feedback: {}, assoc: [] };
        const q = advise(k, { notes }).query;
        recordAssoc(learning, { item: 'kb:556#0:0', query: q, signal: 'up' });
        const a = advise(k, { notes: 'токен не видит компьютер, драйвер нужен', learning });
        expect(a.materials[0].key).toBe('kb:556#0:0');
    });
});

describe('кэш этапов сборки', () => {
    const store = (data) => ({
        starter: false,
        getAll: async (s) => data[s] || [],
        getOne: async () => undefined,
    });
    const bookmarks = [
        { id: 1, title: 'Продление лицензии', description: 'Продлите лицензию в личном кабинете.' },
    ];

    it('правка ссылок не переобучает модель тем, новая закладка — переобучает', async () => {
        const a = await buildKnowledge(store({ bookmarks }));
        const b = await buildKnowledge(
            store({ bookmarks, links: [{ id: 7, title: 'Отчёт', link: 'e1cib/list/x' }] }),
        );
        expect(b.topicModel).toBe(a.topicModel);
        const c = await buildKnowledge(
            store({
                bookmarks: [
                    ...bookmarks,
                    {
                        id: 2,
                        title: 'Сброс пароля',
                        description: 'Пароль сбрасывается в настройках.',
                    },
                ],
            }),
        );
        expect(c.topicModel).not.toBe(a.topicModel);
    });
});
