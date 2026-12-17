import { describe, it, expect } from 'vitest';
import { sanitizeDialogs, sanitizeKb, reprocessLearned } from './novice-reprocess.js';
import { parseChatFiles, learnChats } from './novice-chat-import.js';
import {
    inferAnswers,
    mergeAnswers,
    ASK,
    nextQuestion,
    articleQuestions,
} from './novice-diagnosis.js';

describe('переработка загруженного', () => {
    it('переписки: скрывает личные данные, убирает мусор, повторы, даты и имена источников', () => {
        const r = sanitizeDialogs({
            pairs: [
                {
                    q: 'Не уходит отчёт, мой телефон 8 912 345 67 89',
                    a: 'Проверьте сертификат, пожалуйста.',
                    date: '2026-01-01',
                    mentor: true,
                },
                {
                    q: 'Не уходит отчёт, мой телефон 8 912 345 67 89',
                    a: 'Проверьте сертификат, пожалуйста.',
                },
                { q: 'ок', a: 'ага' },
            ],
            replies: ['Спасибо за ожидание.', 'Спасибо за ожидание.'],
            tips: [{ text: 'Сначала проверьте срок действия сертификата.', date: 'x' }],
            sources: [{ name: 'Чат с Иваном', kind: 'staff' }],
        });
        expect(r.dialogs.pairs).toHaveLength(1);
        expect(r.dialogs.pairs[0].q).toContain('{телефон}');
        expect(r.dialogs.pairs[0].date).toBeUndefined();
        expect(r.dialogs.pairs[0].mentor).toBeUndefined();
        expect(r.dialogs.replies).toHaveLength(1);
        expect(r.dialogs.tips[0].date).toBeUndefined();
        expect(r.dialogs.sources[0].name).toBe('Рабочие чаты');
        expect(r.removed).toBe(3);
        expect(r.masked).toBeGreaterThan(0);
    });

    it('база знаний: убирает пустые статьи и повторы', () => {
        const text = 'Как продлить сертификат: откройте личный кабинет и оформите заявку.';
        const r = sanitizeKb({
            articles: [
                { title: 'Продление', text },
                { title: 'Продление', text },
                { title: 'Пусто', text: 'мало' },
            ],
        });
        expect(r.kb.articles).toHaveLength(1);
        expect(r.removed).toBe(2);
    });

    it('PDF с ошибкой чтения забываются, чтобы прочитаться заново', async () => {
        const db = new Map([
            [
                'novicePdfText',
                {
                    id: 'novicePdfText',
                    items: { a: { pages: ['текст'] }, b: { pages: [], error: 'x' } },
                },
            ],
        ]);
        const io = {
            getOne: async (_s, k) => db.get(k),
            save: async (_s, row) => db.set(row.id, row),
        };
        const r = await reprocessLearned(io);
        expect(r.pdfRetry).toBe(1);
        expect(Object.keys(db.get('novicePdfText').items)).toEqual(['a']);
    });
});

describe('разбор переписок (общий код потока и запасного пути)', () => {
    it('разбирает выгрузку и учится без имён и дат', async () => {
        const messages = [];
        for (let i = 0; i < 40; i++) {
            const op = i % 2 === 1;
            messages.push({
                id: i,
                type: 'message',
                date: '2026-01-01T10:00:00',
                from: op ? 'Оператор Тест' : 'Клиент Тест',
                from_id: op ? 'user1' : 'user2',
                text: op
                    ? 'Проверьте, пожалуйста, срок действия сертификата в программе.'
                    : `Не уходит отчёт в налоговую, что делать? ${i}`,
            });
        }
        const file = {
            name: 'result.json',
            size: 1000,
            text: async () => JSON.stringify({ name: 'Чат', type: 'private_group', messages }),
        };
        const steps = [];
        const r = await parseChatFiles([file], (p) => steps.push(p.step));
        expect(r.messages).toBe(40);
        expect(steps).toContain('read');
        const corpus = learnChats(r.chats, 'clients');
        const json = JSON.stringify(corpus);
        expect(json).not.toContain('Оператор Тест');
        expect(json).not.toContain('2026-01-01');
        expect(corpus.replies.length + corpus.pairs.length).toBeGreaterThan(0);
    });
});

describe('диагностика: выводы из заметок', () => {
    it('понимает ведомство, ошибку и цель из заметок', () => {
        expect(inferAnswers('Клиент: не уходит отчёт в ФНС, ошибка при отправке')).toMatchObject({
            agency: 'fns',
            error: 'yes',
            goal: 'send',
        });
        expect(inferAnswers('ошибок нет, хочет продлить тариф')).toMatchObject({
            error: 'no',
            goal: 'pay',
        });
        // Два ведомства — неоднозначно, спросим.
        expect(inferAnswers('отчёт в ФНС и в СФР').agency).toBeUndefined();
    });

    it('известное не спрашивается; «спросить всё равно» отменяет вывод', () => {
        const known = inferAnswers('не уходит отчёт в ФНС, ошибка при отправке');
        const prior = [
            { id: 'fns', label: 'ФНС', p: 0.5 },
            { id: 'errors', label: 'Ошибки', p: 0.3 },
            { id: 'sign', label: 'Подпись', p: 0.2 },
        ];
        const q = nextQuestion(prior, mergeAnswers(known, {}));
        expect(['agency', 'error', 'goal']).not.toContain(q?.question.id);
        expect(mergeAnswers(known, { agency: ASK }).agency).toBeUndefined();
    });

    it('вопросы из статьи: указания «уточните» и вопросы клиенту, без скриншотов', () => {
        const qs = articleQuestions(
            'Уточните у клиента, какой криптопровайдер установлен. Попросите прислать скриншот ошибки. Установлен ли у вас КриптоПро? Нажмите «Отправить».',
        );
        expect(qs).toEqual([
            'Уточните у клиента, какой криптопровайдер установлен.',
            'Установлен ли у вас КриптоПро?',
        ]);
    });
});
