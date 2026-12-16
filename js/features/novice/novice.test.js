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

describe('novice-rewrite: «Обработать»', () => {
    it('исправляет разговорную речь, опечатки, обращение на «Вы» и ИНН', () => {
        const r = rewriteText('здраствуйте щас гляну че у вас с прогой, короче скиньте инн');
        expect(r.text).toBe('Здравствуйте! Сейчас проверю что у Вас с программой, отправьте ИНН.');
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
        expect(r.text).toBe('Всё не работает уже третий день! Сделайте что-нибудь.');
    });

    it('ставит запятые вокруг «пожалуйста» и исправляет «в течении»', () => {
        expect(rewriteText('подскажите пожалуйста инн организации').text).toBe(
            'Подскажите, пожалуйста, ИНН организации.',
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
        expect(rewriteText('   ')).toEqual({ text: '', changes: [], advice: [], suggestions: [] });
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
        expect(k.counts.appeals).toBe(60);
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
