import { describe, expect, it } from 'vitest';
import { affinity, belongsTo, messageRole } from './novice-threads.js';
import { mineStaffChats } from './novice-chat-mining.js';

describe('роли сообщений рабочего чата', () => {
    it('различает вопрос, уточнение, инструкцию, исход, объявление и болтовню', () => {
        expect(messageRole('Клиент не может отправить отчёт в ФНС, что делать?')).toBe('question');
        expect(messageRole('Ты про заявление?')).toBe('clarify');
        expect(messageRole('Переустановите криптопровайдер и перезагрузите компьютер')).toBe(
            'instruction',
        );
        expect(messageRole('Помогло, спасибо')).toBe('confirm');
        expect(messageRole('Не помогло, та же ошибка')).toBe('refute');
        expect(messageRole('#Важное с понедельника выдуманный сервис недоступен')).toBe(
            'announcement',
        );
        expect(messageRole('ага')).toBe('chatter');
        expect(messageRole('Это из-за устаревшего модуля проверки подписи')).toBe('answer');
    });
});

describe('переплетённые разговоры', () => {
    it('общий код ошибки сильнее общих слов', () => {
        const q = 'ошибка 0x80090016 при подписании, что делать?';
        expect(affinity('при 0x80090016 укажите контейнер заново', q)).toBeGreaterThan(
            affinity('при подписании перезагрузите', 'при подписании отчёта всё зависает?'),
        );
    });

    it('ответ ближе к чужому вопросу — не наш', () => {
        const ours = 'токен не определяется в системе, что делать?';
        const theirs = 'декларация НДС не уходит в налоговую, что делать?';
        expect(belongsTo('Декларацию НДС переотправь после обновления', ours, [theirs])).toBe(
            false,
        );
        expect(belongsTo('Токен переподключи в другой порт', ours, [theirs])).toBe(true);
        // Без чужих вопросов — как раньше.
        expect(belongsTo('что угодно', ours, [])).toBe(true);
        // Не похож ни на один — непонятно, чей: пары нет.
        expect(belongsTo('сейчас гляну', ours, [theirs])).toBe(false);
    });

    it('при разборе чата ответ на чужой вопрос не приписывается нашему', () => {
        const t0 = Date.UTC(2026, 0, 10, 9, 0);
        const msg = (id, fromId, text, min) => ({
            id,
            from: fromId,
            fromId,
            text,
            date: t0 + min * 60000,
        });
        const chats = [
            {
                name: 'Вымышленный рабочий чат',
                messages: [
                    msg(1, 'a', 'Коллеги, токен клиента не определяется в системе, что делать?', 0),
                    msg(2, 'b', 'Декларация НДС не уходит в налоговую, что делать?', 1),
                    msg(3, 'c', 'Декларацию НДС переотправьте после обновления конфигурации', 2),
                ],
            },
        ];
        const r = mineStaffChats(chats);
        const tokenPair = r.pairs.find((p) => /токен/.test(p.q));
        expect(tokenPair).toBeUndefined();
        const ndsPair = r.pairs.find((p) => /НДС не уходит/.test(p.q));
        expect(ndsPair?.a).toMatch(/переотправьте/);
    });
});

describe('многомерное качество ответа', async () => {
    const { answerProfile } = await import('./novice-knowledge.js');
    // Вымышленный индекс: «рабочие» слова встречаются в материалах базы.
    const work = ['сертификат', 'контейнер', 'криптопровайдер', 'переустанов', 'отчёт', 'подпис'];
    const index = {
        df: {
            get: (st) => (work.some((w) => st.startsWith(w.slice(0, 6))) ? 10 : 0),
        },
    };
    const text = 'Переустановите криптопровайдер, затем укажите контейнер сертификата заново';

    it('авторитет наставника не делает любой ответ лучшим', () => {
        const mentorVague = answerProfile(
            { answer: 'ну посмотри там, может что-то', mentor: true },
            index,
        );
        const confirmed = answerProfile({ answer: text, ok: true }, index);
        expect(confirmed.quality).toBeGreaterThan(mentorVague.quality);
        expect(mentorVague.quality).toBeLessThan(1);
    });

    it('редкий подтверждённый ответ ценнее шаблонного', () => {
        const rare = answerProfile({ answer: text, ok: true }, index, 1);
        const generic = answerProfile({ answer: text, ok: true }, index, 12);
        expect(rare.quality).toBeGreaterThan(generic.quality);
        expect(generic.dims.generic).toBe(true);
    });

    it('конкретное действие поднимает оценку', () => {
        const act = answerProfile({ answer: text }, index);
        expect(act.dims.actionable).toBe(true);
    });
});
