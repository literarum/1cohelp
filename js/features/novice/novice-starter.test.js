'use strict';

import { describe, it, expect } from 'vitest';
import { sanitizePublic, placeholderCount } from './novice-public.js';
import { TopicModel } from './novice-diagnosis.js';
import { mineStaffChats } from './novice-chat-mining.js';
import { buildKnowledge, advise } from './novice-knowledge.js';
import { NOVICE_STARTER } from '../../data/novice-starter.js';

const empty = { getAll: async () => [], getOne: async () => null };

describe('novice-public: обезличивание встроенных знаний', () => {
    it('убирает реквизиты, организации, ФИО, внутренние ссылки', () => {
        const s = sanitizePublic(
            'Клиент ООО «Ромашка», ИП Петров П. П., ИНН 7701234567, тел. +7 900 123-45-67, ' +
                'почта test@example.org, задача https://tracker.local/task/123, ' +
                'отпечаток 0a1b2c3d4e5f60718293a4b5c6d7e8f901234567, ' +
                'id 3f2504e0-4f89-11d3-9a0c-0305e82c3301. Статья https://its.1c.ru/db/x',
        );
        expect(s).not.toMatch(/Ромашка|Петров|7701234567|123-45-67|example\.org|tracker\.local/);
        expect(s).not.toMatch(/0a1b2c3d|3f2504e0/);
        expect(s).toMatch(/\{организация\}/);
        expect(s).toMatch(/\{ссылка\}/);
        // Публичные справочные ресурсы остаются.
        expect(s).toMatch(/its\.1c\.ru/);
    });

    it('обычные слова не принимаются за фамилии, если они встречаются со строчной буквы', () => {
        const known = new Set(['техническая']);
        expect(sanitizePublic('Техническая поддержка работает', { knownWords: known })).toBe(
            'Техническая поддержка работает',
        );
        expect(placeholderCount('{имя}, {ИНН} и {ссылка}')).toBe(3);
    });
});

describe('TopicModel: снимок и встраивание', () => {
    const items = [];
    for (let i = 0; i < 40; i++) {
        items.push('не подписывается отчет, сертификат не найден на носителе');
        items.push('не пришло требование из налоговой, входящие пустые');
    }

    it('снимок переносит знания в новую модель (без калибровки на своих данных)', () => {
        const m = new TopicModel();
        m.train(items);
        const snap = JSON.parse(JSON.stringify(m.snapshot()));
        expect(Array.isArray(snap.vocab)).toBe(true);
        const fresh = new TopicModel().absorb(snap);
        expect(fresh.absorbed).toBe(m.trainedOn);
        const text = 'сертификат на носителе не найден';
        expect(fresh.posterior(text)[0].id).toBe(m.posterior(text)[0].id);
        // Только частые признаки: пустой список оставляет модель без слов.
        const none = new TopicModel().absorb(m.snapshot(new Set()));
        expect(none.vocab.size).toBe(0);
    });
});

describe('mineStaffChats: только наставник', () => {
    it('onlyMentors берёт ответы и памятки только наставника', () => {
        const at = (s) => new Date(Date.UTC(2026, 0, 1, 10, 0, s)).toISOString();
        const chats = [
            {
                title: 'Рабочий чат',
                messages: [
                    {
                        id: 1,
                        fromId: 'u2',
                        from: 'Вадим',
                        date: at(1),
                        text: 'как перевыпустить сертификат?',
                    },
                    {
                        id: 2,
                        fromId: 'u1',
                        from: 'Наставник',
                        date: at(2),
                        replyTo: 1,
                        text: 'Через заявление на изменение реквизитов в разделе 1С-Отчетности.',
                    },
                    {
                        id: 3,
                        fromId: 'u2',
                        from: 'Вадим',
                        date: at(3),
                        text: 'Ушёл на обед, скоро буду',
                    },
                ],
            },
        ];
        const all = mineStaffChats(chats, { mentorIds: ['u1'] });
        const own = mineStaffChats(chats, { mentorIds: ['u1'], onlyMentors: true });
        expect(own.replies.length).toBeLessThanOrEqual(all.replies.length);
        expect(own.replies.every((r) => !/обед/.test(r))).toBe(true);
    });
});

describe('встроенные знания: работают на новой пустой базе', () => {
    it('стартовый пакет обезличен и согласован', () => {
        const st = NOVICE_STARTER;
        expect(st.topicModel.vocab.length).toBeGreaterThan(500);
        expect(st.phrases.length).toBeGreaterThan(50);
        const text = JSON.stringify([st.phrases, st.advice, st.memos, st.speech]);
        // Ни телефонов, ни почты, ни ИНН, ни внутренних ссылок.
        expect(text).not.toMatch(/\+7[\s(]*9\d\d|@[a-z0-9-]+\.[a-z]{2,}|\b\d{10,12}\b/i);
        expect(text).not.toMatch(
            /https?:\/\/(?!(?:[\w-]+\.)*(?:nalog|gosuslugi|sfr|pfrf|cbr|rosstat|1c|1cfresh|cryptopro|rutoken|consultant|garant|astral|github)\.)/i,
        );
    });

    it('пустая база: помощник сразу узнаёт темы, знает фразы и речевой стандарт', async () => {
        const k = await buildKnowledge(empty);
        expect(k.counts.builtInPhrases).toBe(NOVICE_STARTER.phrases.length);
        expect(k.counts.builtInMemos).toBe(NOVICE_STARTER.memos.length);
        expect(k.topicModel.absorbed).toBeGreaterThan(1000);
        expect(k.topicModel.calibration?.builtIn).toBe(true);
        const a = advise(k, { notes: 'клиент не может подписать отчет, серт истек' });
        expect(a.topicId).toBe('sign');
        expect(k.bank.banned.length).toBeGreaterThan(0);
    });

    it('starter: false — без встроенных знаний (как раньше)', async () => {
        const k = await buildKnowledge({ ...empty, starter: false });
        expect(k.counts.builtInPhrases || 0).toBe(0);
        expect(k.topicModel.absorbed || 0).toBe(0);
    });
});
