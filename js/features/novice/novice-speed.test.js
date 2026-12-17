'use strict';

/**
 * Скорость без потери точности (данные вымышленные):
 *  • сборка индекса и обучение модели тем по частям дают тот же результат, что и целиком;
 *  • сохранённая между запусками модель тем отвечает так же, как только что обученная;
 *  • сборка знаний берёт модель из хранилища и не обучает её заново;
 *  • фрагмент материала, отвечающий на вопрос (query-biased snippet).
 */

import { describe, it, expect, vi } from 'vitest';
import { SemanticIndex } from '../semantic-engine.js';
import { TopicModel } from './novice-diagnosis.js';
import { bestPassage } from './novice-passage.js';

const DOCS = [
    'Не удалось подписать отчёт: сертификат истёк, нужно продлить подпись',
    'Как продлить лицензию на сервис отчётности и оплатить счёт',
    'Ошибка отправки в налоговую: не найден сертификат в хранилище',
    'Требование из налоговой: как отправить ответ и пояснения',
    'Нет связи с сервером оператора, проверьте прокси и сеть',
    'Заявление на подключение не принято: неверный ИНН организации',
    'Токен не виден компьютеру: переустановите драйвер носителя',
    'Отчёт в фонд не принят, протокол с ошибкой проверки',
].map((text, i) => ({ id: `d${i}`, fields: [{ text, weight: 1 }] }));

const QUERIES = ['сертификат истёк', 'продлить лицензию', 'драйвер токена', 'налоговая требование'];

describe('SemanticIndex.build — по частям', () => {
    it('находит то же, что индекс, собранный целиком', async () => {
        const whole = new SemanticIndex(DOCS);
        let pauses = 0;
        const sliced = await SemanticIndex.build(
            DOCS,
            {},
            async () => {
                pauses++;
            },
            -1, // пауза после каждого документа
        );
        expect(pauses).toBeGreaterThan(0);
        expect(sliced.N).toBe(whole.N);
        expect(sliced.avgLen).toBe(whole.avgLen);
        for (const q of QUERIES) {
            const a = whole.search(q, { match: 'some' }).hits.map((h) => [h.id, h.score]);
            const b = sliced.search(q, { match: 'some' }).hits.map((h) => [h.id, h.score]);
            expect(b).toEqual(a);
        }
    });
});

describe('TopicModel — обучение по частям и сохранение', () => {
    const items = [
        'не уходит отчёт в фнс, ошибка отправки',
        'истек сертификат, нужно перевыпустить подпись',
        'требование из налоговой, как ответить',
        'не приходят ответы из сфр по отчёту',
        'оплата продления, счёт на лицензию',
        'токен не виден, драйвер носителя',
        'клиент спрашивает про цены тарифа',
        'ошибка подписи при отправке в фонд',
    ];

    it('trainAsync даёт ту же модель, что train', async () => {
        const a = new TopicModel().train(items);
        const b = await new TopicModel().trainAsync(items, {}, async () => {}, -1);
        expect(b.serialize()).toEqual(a.serialize());
    });

    it('восстановленная модель отвечает точно так же', () => {
        const model = new TopicModel().train(items);
        const revived = TopicModel.revive(JSON.parse(JSON.stringify(model.serialize())));
        for (const q of ['сертификат истек', 'не ушел отчет в фнс', 'счёт на оплату']) {
            expect(revived.posterior(q)).toEqual(model.posterior(q));
        }
        expect(revived.calibration).toEqual(model.calibration);
        expect(TopicModel.revive({ v: 99 })).toBeNull();
        expect(TopicModel.revive(null)).toBeNull();
    });
});

describe('buildKnowledge — модель тем между запусками', () => {
    it('сохраняет модель и при следующем запуске берёт её из хранилища', async () => {
        {
            const saved = new Map();
            const persist = {
                get: vi.fn(async (name) => saved.get(name) || null),
                set: vi.fn(async (name, key, data) => {
                    saved.set(name, JSON.parse(JSON.stringify({ key, data })));
                }),
            };
            const deps = {
                starter: false,
                persist,
                persistDelayMs: 0,
                getAll: async (s) =>
                    s === 'bookmarks'
                        ? [
                              {
                                  id: 1,
                                  title: 'Продление подписи',
                                  description: 'Сертификат истёк — продлите подпись.',
                              },
                              {
                                  id: 2,
                                  title: 'Драйвер токена',
                                  description: 'Токен не виден — переустановите драйвер.',
                              },
                          ]
                        : [],
                getOne: async () => undefined,
            };
            const first = await import('./novice-knowledge.js?first');
            const k1 = await first.buildKnowledge(deps);
            await new Promise((r) => setTimeout(r, 20));
            expect(persist.set).toHaveBeenCalledWith(
                'topics',
                expect.any(String),
                expect.any(Object),
            );
            // «Новый запуск»: свежий модуль без кэша в памяти.
            const second = await import('./novice-knowledge.js?second');
            const trainSpy = vi.spyOn(TopicModel.prototype, 'trainAsync');
            const k2 = await second.buildKnowledge(deps);
            expect(trainSpy).not.toHaveBeenCalled();
            trainSpy.mockRestore();
            const q = 'сертификат истёк, подпись не работает';
            expect(second.advise(k2, { notes: q }).topics).toEqual(
                first.advise(k1, { notes: q }).topics,
            );
        }
    });
});

describe('bestPassage — место материала с ответом', () => {
    const idf = () => 2;
    const text = [
        'Общие сведения о сервисе и порядке работы с ним для всех пользователей программы.',
        'Раздел содержит описание основных возможностей, настроек и типичных сценариев работы.',
        'Здесь собраны ответы на частые вопросы специалистов первой линии поддержки клиентов.',
        'Если сертификат истёк, отчёт не подписывается: закажите новый сертификат и переподпишите отчёт.',
        'После этого отправьте отчёт повторно.',
        'При ошибке внешней компоненты переустановите её из раздела настроек программы.',
    ].join(' ');

    it('показывает предложение со словами вопроса, а не начало текста', () => {
        const p = bestPassage(text, 'сертификат истёк отчёт', idf);
        expect(p).toMatch(/^…Если сертификат истёк/);
    });

    it('другая форма слова тоже находит место (морфология)', () => {
        const p = bestPassage(text, 'внешних компоненты', idf);
        expect(p).toMatch(/внешней компоненты/);
    });

    it('одно общее слово — не повод показывать середину текста', () => {
        // Запрос из одного слова — достаточно его одного.
        expect(bestPassage(text, 'сертификат', idf)).toMatch(/сертификат/);
        expect(bestPassage(text, 'сертификат пароль', idf)).toBeNull();
    });

    it('если ответ и так в начале или текст короткий — фрагмента нет', () => {
        expect(bestPassage(text, 'общие сведения сервисе', idf)).toBeNull();
        expect(bestPassage('Короткий текст про сертификат.', 'сертификат истёк', idf)).toBeNull();
    });
});
