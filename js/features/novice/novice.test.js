'use strict';

import { describe, it, expect } from 'vitest';
import { rewriteText, diffWords, PhraseBank } from './novice-rewrite.js';
import { PhraseModel } from './novice-lm.js';
import {
    parseTelegramJson,
    parseTelegramHtml,
    parsePlainChat,
    parseChatExport,
    guessOperator,
    buildDialogCorpus,
} from './novice-dialogs.js';
import {
    TopicModel,
    QUESTIONS,
    applyAnswers,
    nextQuestion,
    missingFacts,
    confidenceLabel,
} from './novice-diagnosis.js';
import { buildKnowledge, advise } from './novice-knowledge.js';
import { maskPersonal } from './novice-text.js';
import { expandSlang, learnAbbreviations } from './novice-slang.js';
import { appealText, clientContext } from './novice-knowledge.js';

describe('novice-rewrite: «Обработать»', () => {
    it('исправляет разговорную речь, опечатки, обращение на «Вы» и ИНН', () => {
        const r = rewriteText('здраствуйте щас гляну че у вас с прогой, короче скиньте инн');
        // Стиль наставника: «вы» со строчной, запятая перед «что», точка в конце не навязывается.
        expect(r.text).toBe('Здравствуйте! Сейчас проверю, что у вас с программой, отправьте ИНН');
        expect(r.changes.length).toBeGreaterThan(4);
    });

    it('не ломает названия программ, скобки и аббревиатуры', () => {
        const src =
            'нажмите ОК в окне 1С:Предприятие, затем откройте Контур.Экстерн (раздел Отчеты)';
        const r = rewriteText(src);
        expect(r.text).toContain('1С:Предприятие');
        expect(r.text).toContain('Контур.Экстерн');
        expect(r.text).toContain('(раздел Отчеты)');
    });

    it('снимает КАПС и лишние восклицательные знаки', () => {
        const r = rewriteText('ВСЁ НЕ РАБОТАЕТ УЖЕ ТРЕТИЙ ДЕНЬ!!! СДЕЛАЙТЕ ЧТО-НИБУДЬ');
        expect(r.text).toBe('Всё не работает уже третий день! Сделайте что-нибудь');
    });

    it('ставит запятые вокруг «пожалуйста» и исправляет «в течении»', () => {
        expect(rewriteText('подскажите пожалуйста инн организации').text).toBe(
            'Подскажите, пожалуйста, ИНН организации',
        );
        expect(rewriteText('ответ придёт в течении 3 дней').text).toContain('в течение 3 дней');
    });

    it('советует переформулировать «не знаю»', () => {
        const r = rewriteText('я не знаю почему так');
        expect(r.advice.some((a) => a.found.toLowerCase() === 'не знаю')).toBe(true);
    });

    it('кратко: убирает вежливые обороты-паразиты', () => {
        const r = rewriteText('Хочу сообщить, что в настоящее время отчёт отправлен.', {
            tone: 'concise',
        });
        expect(r.text.length).toBeLessThan(
            'Хочу сообщить, что в настоящее время отчёт отправлен.'.length,
        );
    });

    it('пустой текст — без правок', () => {
        expect(rewriteText('   ')).toEqual({
            text: '',
            changes: [],
            advice: [],
            suggestions: [],
            spelling: [],
        });
    });

    it('diffWords отмечает удалённое и добавленное', () => {
        const d = diffWords('щас гляну', 'Сейчас проверю');
        expect(d.filter((p) => p.type === 'del').map((p) => p.text.trim())).toEqual([
            'щас',
            'гляну',
        ]);
        expect(d.filter((p) => p.type === 'add').map((p) => p.text.trim())).toEqual([
            'Сейчас',
            'проверю',
        ]);
        expect(diffWords('a b', 'a b').every((p) => p.type === 'same')).toBe(true);
    });

    it('PhraseBank предлагает привычную формулировку', () => {
        const bank = new PhraseBank([
            {
                text: 'Проверьте, пожалуйста, что носитель с сертификатом подключён к компьютеру.',
                source: 'Ответ',
            },
        ]);
        const s = bank.suggest('проверьте носитель с сертификатом');
        expect(s[0]?.better).toMatch(/носитель с сертификатом подключён/);
    });
});

describe('novice-lm: автодополнение', () => {
    it('дописывает слово и фразу по выученным ответам', () => {
        const lm = new PhraseModel();
        for (let i = 0; i < 3; i++) {
            lm.learn('Подскажите, пожалуйста, ИНН организации.');
            lm.learn('Если останутся вопросы, обращайтесь — будем рады помочь.');
        }
        expect(lm.suggest('Подскажите, пож')?.completion).toMatch(/^алуйста/);
        expect(lm.suggest('Если останутся')?.completion).toMatch(/^ вопросы/);
        expect(lm.suggest('Совершенно незнакомое начало')).toBeNull();
    });
});

describe('novice-dialogs: импорт переписок', () => {
    const tg = {
        name: 'Клиент',
        type: 'personal_chat',
        id: 7,
        messages: [
            {
                id: 1,
                type: 'message',
                date: '2026-11-01T10:00:00',
                from: 'Иван',
                from_id: 'user1',
                text: 'Не уходит отчёт, мой телефон +7 912 345-67-89',
            },
            {
                id: 2,
                type: 'message',
                date: '2026-11-01T10:01:00',
                from: 'Анна',
                from_id: 'user9',
                text: [{ type: 'bold', text: 'Здравствуйте!' }, ' Подскажите ИНН 7707083893.'],
            },
            { id: 3, type: 'service', date: '2026-11-01T10:02:00', action: 'pin_message' },
        ],
    };

    it('читает JSON Telegram (один чат и полный экспорт)', () => {
        const one = parseTelegramJson(tg);
        expect(one).toHaveLength(1);
        expect(one[0].messages).toHaveLength(2);
        expect(one[0].messages[1].text).toBe('Здравствуйте! Подскажите ИНН 7707083893.');
        const all = parseTelegramJson({ chats: { list: [tg, { ...tg, id: 8 }] } });
        expect(all).toHaveLength(2);
    });

    it('читает HTML-экспорт Telegram, включая продолжение сообщений', () => {
        const html = `<div class="message default clearfix" id="message1"><div class="body"><div class="pull_right date details" title="01.11.2026 10:00:00">10:00</div><div class="from_name">Иван</div><div class="text">Не работает подпись</div></div></div>
<div class="message default clearfix joined" id="message2"><div class="body"><div class="pull_right date details" title="01.11.2026 10:00:30">10:00</div><div class="text">совсем</div></div></div>
<div class="message default clearfix" id="message3"><div class="body"><div class="pull_right date details" title="01.11.2026 10:01:00">10:01</div><div class="from_name">Анна</div><div class="text">Проверьте токен</div></div></div>`;
        const chats = parseTelegramHtml(html);
        expect(chats[0].messages.map((m) => m.from)).toEqual(['Иван', 'Иван', 'Анна']);
    });

    it('читает обычный текст переписки и выбирает парсер по расширению', () => {
        const txt =
            '[01.11.2026 10:00] Иван: не уходит отчёт\n[01.11.2026 10:01] Анна: Уточните, пожалуйста, текст ошибки.';
        expect(parsePlainChat(txt)[0].messages).toHaveLength(2);
        expect(parseChatExport('chat.txt', txt)[0].messages).toHaveLength(2);
        expect(parseChatExport('result.json', JSON.stringify(tg))[0].messages).toHaveLength(2);
    });

    it('строит пары «вопрос → ответ» и скрывает личные данные', () => {
        const chats = parseTelegramJson({
            chats: {
                list: [
                    tg,
                    {
                        ...tg,
                        id: 8,
                        messages: tg.messages.map((m) =>
                            m.from_id === 'user1' ? { ...m, from_id: 'user2' } : m,
                        ),
                    },
                ],
            },
        });
        const op = guessOperator(chats);
        expect(op).toBe('user9');
        const corpus = buildDialogCorpus(chats, [op]);
        expect(corpus.pairs.length).toBeGreaterThan(0);
        const all = JSON.stringify(corpus);
        expect(all).not.toContain('912 345');
        expect(all).not.toContain('7707083893');
    });

    it('maskPersonal скрывает почту, телефон и (по запросу) ИНН', () => {
        const s = maskPersonal('mail: a.b@c.ru, тел 8 (912) 345-67-89, ИНН 7707083893', {
            inn: true,
        });
        expect(s).not.toMatch(/a\.b@c\.ru|345-67-89|7707083893/);
    });
});

describe('novice-diagnosis: темы и вопросы', () => {
    it('ответы клиента сдвигают вероятности по Байесу', () => {
        const prior = new TopicModel().posterior('не могу подписать отчёт');
        const post = applyAnswers(prior, { goal: 'sign' });
        expect(post[0].id).toBe('sign');
        expect(post[0].p).toBeGreaterThan(prior.find((t) => t.id === 'sign').p);
    });

    it('следующий вопрос — самый информативный и не повторяется', () => {
        const prior = new TopicModel().posterior('');
        const first = nextQuestion(prior, {});
        expect(first).not.toBeNull();
        expect(QUESTIONS.some((q) => q.id === first.question.id)).toBe(true);
        const second = nextQuestion(
            applyAnswers(prior, { [first.question.id]: first.question.options[0].id }),
            {
                [first.question.id]: first.question.options[0].id,
            },
        );
        expect(second?.question.id).not.toBe(first.question.id);
    });

    it('missingFacts просит ИНН, текст ошибки и период', () => {
        const ids = missingFacts('клиент не может отправить отчёт, ошибка', 'send').map(
            (f) => f.id,
        );
        expect(ids).toEqual(expect.arrayContaining(['inn', 'errtext', 'period']));
        expect(missingFacts('ИНН 7707083893, отчёт за 3 кв 2026', 'send').map((f) => f.id)).toEqual(
            [],
        );
    });

    it('confidenceLabel', () => {
        expect(confidenceLabel(0.8)).toBe('скорее всего');
        expect(confidenceLabel(0.5)).toBe('возможно');
        expect(confidenceLabel(0.1)).toBe('пока не ясно');
    });
});

describe('novice-knowledge: подсказки по всей базе', () => {
    const stores = {
        reglaments: [
            {
                id: 1,
                title: 'Продление сертификата',
                content:
                    'Если срок действия сертификата истёк, клиенту нужно оформить заявку на продление. Проверьте токен.',
            },
            {
                id: 2,
                title: 'Отказ ФНС по декларации НДС',
                content: 'Откройте протокол, найдите код ошибки, проверьте КПП.',
            },
        ],
        bookmarks: [
            {
                id: 5,
                title: 'Инструкция по МЧД',
                description: 'Как зарегистрировать доверенность в реестре ФНС',
            },
        ],
        appealArchive: [
            {
                id: 1,
                notes: 'не может подписать отчет, рутокен не определяется',
                archivedAt: '2026-11-01',
            },
        ],
        clientAnalyticsRecords: Array.from({ length: 60 }, (_, i) => ({
            id: i,
            question: [
                'не могу подписать отчет сертификат истек',
                'отказ в приеме декларации ндс',
                'рутокен не виден в системе',
            ][i % 3],
            appealDate: '2026-10-01',
        })),
    };
    const one = {
        'algorithms:all': {
            data: {
                main: {
                    title: 'Главный алгоритм',
                    steps: [{ title: 'Уточнить ИНН', description: 'Попросите ИНН организации' }],
                },
                program: [
                    {
                        id: 'p1',
                        title: 'Сертификат не виден',
                        steps: [
                            {
                                title: 'Проверить токен',
                                description: 'Проверьте, что рутокен подключен',
                            },
                        ],
                    },
                ],
            },
        },
        'preferences:noviceDialogs': {
            pairs: [
                {
                    q: 'не подписывается отчет, сертификат не найден',
                    a: 'Проверьте, пожалуйста, что носитель с сертификатом подключён к компьютеру.',
                },
            ],
            replies: ['Проверьте, пожалуйста, что носитель с сертификатом подключён к компьютеру.'],
        },
    };
    const deps = { getAll: async (s) => stores[s] || [], getOne: async (s, k) => one[`${s}:${k}`] };

    it('узнаёт тему, находит материалы, прошлые ответы и вопрос клиенту', async () => {
        const k = await buildKnowledge(deps);
        expect(k.counts.reglaments).toBe(2);
        // 60 записей — три разных вопроса: одинаковые сливаются в один случай с частотой.
        expect(k.counts.appeals).toBe(3);
        expect([...k.byKey.values()].find((c) => c.kind === 'appeal')?.count).toBe(20);
        const a = advise(k, { notes: 'Клиент не может подписать отчёт, рутокен не видится' });
        expect(a.topicId).toBe('sign');
        expect(a.materials.length).toBeGreaterThan(0);
        expect(a.materials.some((m) => /сертификат|токен/i.test(m.title))).toBe(true);
        expect(a.materials.every((m) => !m.href || m.href.startsWith('#app/'))).toBe(true);
        expect(a.replies[0]?.answer).toMatch(/носитель/);
        expect(a.facts.some((f) => f.id === 'inn')).toBe(true);
        // Вопрос задаётся, пока тема не ясна; при уверенном выводе спрашивать нечего.
        expect(a.question !== null || a.topics[0].p > 0.7).toBe(true);
        const unsure = advise(k, { notes: 'клиент звонит, у него проблема' });
        expect(unsure.question).not.toBeNull();
    });

    it('пустые заметки — подсказка начать записывать', async () => {
        const k = await buildKnowledge(deps);
        const a = advise(k, { notes: '' });
        expect(a.empty).toBe(true);
        expect(a.materials).toEqual([]);
    });
});

describe('novice-slang: сленг операторов', () => {
    it('дописывает полные формы, не трогая исходный текст', () => {
        const s = expandSlang('крит - серт истек, вх запрос не пришел');
        expect(s.startsWith('крит - серт истек, вх запрос не пришел')).toBe(true);
        expect(s).toMatch(/сертификат/);
        expect(s).toMatch(/входящие/);
        expect(s).toMatch(/критическая ошибка/);
        expect(expandSlang('обычный текст без сокращений')).toBe('обычный текст без сокращений');
    });

    it('сленг распознаётся темой: «серт» — подпись, «вх запрос» — СФР', () => {
        const tm = new TopicModel({ expand: (t) => expandSlang(t) });
        expect(tm.topicsOf('серт истек')).toContain('sign');
        expect(tm.topicsOf('не пришел вх запрос')).toContain('sfr');
    });

    it('«СУЦ» — заявление на смену сертификата (реквизиты, подпись), «МПР» — многопользовательский режим 1С', () => {
        const tm = new TopicModel({ expand: (t) => expandSlang(t) });
        const suc = tm.topicsOf('нужно отправить суц');
        expect(suc).toContain('requisites');
        expect(suc).toContain('sign');
        expect(suc).not.toContain('billing');
        expect(tm.topicsOf('добавили пользователя в мпр')).toContain('1c');
        expect(expandSlang('сформировали заяву')).toContain('заявление');
    });

    it('находит сокращения в текстах базы и не путает их с обычными словами', () => {
        const texts = [];
        for (let i = 0; i < 6; i++) {
            texts.push('клиент прошел реорг организации, нужно перерегистрировать учетку');
            texts.push('после реорганизации организации нужно перерегистрировать учетку');
            texts.push('при отправке отчета ошибка, отчетность не уходит');
        }
        const m = learnAbbreviations(texts);
        expect(m.get('реорг')).toBe('реорганизации');
        expect(m.has('при')).toBe(false);
        expect(m.has('отчет')).toBe(false);
    });
});

describe('novice-knowledge: чистка обращений, история клиента, тесты', () => {
    it('appealText убирает реквизиты и отбрасывает записи без вопроса', () => {
        expect(appealText({ question: '', contextSnippet: '7707083893' })).toBe('');
        expect(appealText({ question: 'не уходит отчет 7707083893' })).toBe('не уходит отчет');
        expect(
            appealText({
                question: '12. Как запросить акт сверки? ИНН: 7707083893 13. Нет квитанции',
            }),
        ).toBe('');
        expect(appealText({ question: 'пишет mail@test.ru, ошибка обмена' })).not.toMatch(/mail@/);
    });

    it('история клиента по ИНН и отметка «Чёрного списка»', async () => {
        const stores = {
            clientAnalyticsRecords: [
                {
                    id: 1,
                    inn: '7707083893',
                    inns: ['7707083893'],
                    question: 'не уходит отчет в сфр',
                    appealDate: '2026-10-02',
                },
                {
                    id: 2,
                    inn: '7707083893',
                    inns: ['7707083893'],
                    question: 'вх запрос не пришел',
                    appealDate: '2026-10-05',
                },
                {
                    id: 3,
                    inn: '7707083893',
                    inns: ['7707083893'],
                    question: '',
                    contextSnippet: '7707083893',
                    appealDate: '2026-10-07',
                },
            ],
            blacklistedClients: [
                { id: 9, inn: '7707083893', organizationName: 'ООО Тест', notes: 'грубит' },
            ],
        };
        const k = await buildKnowledge({
            getAll: async (s) => stores[s] || [],
            getOne: async () => undefined,
        });
        const c = clientContext(k, 'звонит ИНН 7707083893, опять не уходит');
        expect(c.count).toBe(3);
        expect(c.items.map((x) => x.text)).toEqual([
            'вх запрос не пришел',
            'не уходит отчет в сфр',
        ]);
        expect(c.blacklisted.href).toMatch(/^#app\/blacklistedClient\//);
        const a = advise(k, { notes: 'ИНН 7707083893' });
        expect(a.tips.join(' ')).toMatch(/Чёрном списке/);
        expect(a.tips.join(' ')).not.toMatch(/грубит/);
        expect(clientContext(k, 'ИНН 5000000000')).toBeNull();
    });

    it('кейсы из тестов — отдельный блок, только при сильном совпадении', async () => {
        const stores = {
            bookmarks: [
                {
                    id: 1,
                    title: 'Требование ФНС и квитанция',
                    description: 'Как ответить на требование ФНС и где квитанция',
                },
            ],
            mentorQuizPackages: [
                {
                    id: 'p',
                    title: 'Тест по регламентам',
                    questions: [
                        {
                            question:
                                '3. Клиент получил требование ФНС о представлении документов, но квитанцию о приеме не отправил. Что делать?',
                            options: [
                                'Ничего',
                                'Отправить квитанцию о приеме требования, затем ответ',
                            ],
                            correctIndex: 1,
                        },
                    ],
                },
            ],
        };
        const k = await buildKnowledge({
            getAll: async (s) => stores[s] || [],
            getOne: async () => undefined,
        });
        expect(k.counts.quiz).toBe(1);
        const a = advise(k, {
            notes: 'клиент получил требование фнс о представлении документов, квитанцию о приеме не отправил',
        });
        expect(a.materials.every((m) => m.kind !== 'quiz')).toBe(true);
        expect(a.quiz[0]?.text).toMatch(/Отправить квитанцию/);
        expect(advise(k, { notes: 'рутокен не виден' }).quiz).toEqual([]);
    });

    it('модель тем калибруется на отложенной части', () => {
        const texts = [];
        for (let i = 0; i < 60; i++) {
            texts.push(`не могу подписать сертификат истек вариант ${i}`);
            texts.push(`отказ в приеме декларации ндс фнс вариант ${i}`);
            texts.push(`вх запрос из сфр не пришел вариант ${i}`);
        }
        const tm = new TopicModel({ expand: (t) => expandSlang(t) }).train(texts);
        expect(tm.calibration).not.toBeNull();
        expect(tm.calibration.accuracy).toBeGreaterThan(0.8);
        expect(tm.tau).toBeGreaterThan(0);
    });
});

describe('novice-rewrite: речевой стандарт — разговорное и сленг', () => {
    const pro = (t) => rewriteText(t, { tone: 'professional' }).text;
    it('замены без смены рода и падежа', () => {
        expect(pro('шобы отправить отчет')).toBe('Чтобы отправить отчет');
        expect(pro('Ничо не пришло')).toBe('Ничего не пришло');
        expect(pro('Заместо этого откройте настройки')).toBe('Вместо этого откройте настройки');
        expect(pro('Программа ругается на сертификат')).toBe(
            'Программа выдает ошибку на сертификат',
        );
        expect(pro('Антивирусник блокирует подключение')).toBe('Антивирус блокирует подключение');
        expect(pro('Одинэска не открывается')).toBe('Программа 1С не открывается');
        expect(pro('Повисите на линии, пожалуйста')).toBe('Оставайтесь на линии, пожалуйста');
    });
    it('«не надо» — «не нужно», а не «не необходимо»', () => {
        expect(pro('Не надо ничего нажимать')).toBe('Не нужно ничего нажимать');
        expect(pro('Надо переотправить отчет')).toBe('Необходимо переотправить отчет');
    });
    it('прямой смысл не трогается', () => {
        expect(pro('Клиент ругается')).toBe('Клиент ругается');
        expect(pro('Ток в розетке есть')).toBe('Ток в розетке есть');
        expect(pro('Вот как бы вы поступили?')).toBe('Вот как бы вы поступили?');
    });
    it('несколько паразитов подряд убираются вместе', () => {
        expect(pro('Ну вот как бы типа ошибка при отправке')).toBe('Ошибка при отправке');
        expect(pro('Короче, значит, отчет ушел')).toBe('Отчет ушел');
    });
    it('смена рода — совет, а не правка', () => {
        const r = rewriteText('Флешка не видится', { tone: 'professional' });
        expect(r.text).toBe('Флешка не видится');
        expect(r.advice.some((a) => /USB-накопитель|носитель/.test(a.tip))).toBe(true);
    });
});

describe('novice-rewrite: формулировки и структура наставника', () => {
    const pro = (t) => rewriteText(t, { tone: 'professional' }).text;
    it('замены по частотам наставника', () => {
        expect(pro('подождите, пожалуйста, на линии')).toMatch(/^Ожидайте, пожалуйста/);
        expect(pro('скажите, пожалуйста, ИНН')).toMatch(/^Уточните, пожалуйста, ИНН/);
        expect(pro('в этом случае отчет уйдет')).toMatch(/^В данном случае/);
        expect(pro('я посмотрел настройки, все правильно')).toBe(
            'Я проверил настройки, все корректно',
        );
        expect(pro('позвоните в ФНС')).toBe('Обратитесь в ФНС');
    });
    it('смысловые слова не трогает', () => {
        expect(pro('правильно ли указан КПП?')).toMatch(/правильно ли/i);
        expect(pro('посмотрите в разделе Отчеты')).toMatch(/посмотрите/i);
    });
    it('развёрнутый ответ без причины и следующего шага — советы по структуре', () => {
        const r = rewriteText(
            'Необходимо отправить заявление на изменение реквизитов. Затем выполните автонастройку. После этого отправьте отчет заново.',
            { tone: 'professional' },
        );
        const tips = r.advice.filter((a) => a.kind === 'structure').map((a) => a.tip);
        expect(tips.some((t) => /причину/.test(t))).toBe(true);
        expect(tips.some((t) => /не поможет/.test(t))).toBe(true);
    });
    it('объяснение в стиле наставника — без советов по структуре', () => {
        const r = rewriteText(
            'Вижу, у вас не заполнен регистрационный номер СФР. Его необходимо указать в карте организации, так как по нему сейчас происходит обмен. Если ошибка сохранится, рекомендую обратиться к нам на линию.',
            { tone: 'professional' },
        );
        expect(r.advice.filter((a) => a.kind === 'structure')).toEqual([]);
    });
});
