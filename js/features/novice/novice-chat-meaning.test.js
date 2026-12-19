import { describe, it, expect } from 'vitest';
import { chatFacts, messageFacts, outcomeAfter, outcomeOf, recurringProblems } from './novice-chat-meaning.js';
import { mineStaffChats, maskNames } from './novice-chat-mining.js';
import { buildDialogCorpus } from './novice-dialogs.js';

// Все переписки вымышлены.

const T0 = Date.UTC(2026, 0, 10, 9, 0, 0);
const min = (n) => T0 + n * 60 * 1000;

describe('исход совета', () => {
    it('«помогло», «ушло», «заработало» — 1; «не помогло», «всё равно» — −1; вопрос — 0', () => {
        expect(outcomeOf('Помогло, спасибо!')).toBe(1);
        expect(outcomeOf('ушло, спасибо')).toBe(1);
        expect(outcomeOf('всё заработало')).toBe(1);
        expect(outcomeOf('не помогло')).toBe(-1);
        expect(outcomeOf('почистили, всё равно та же ошибка')).toBe(-1);
        expect(outcomeOf('помогло?')).toBe(0);
        expect(outcomeOf('а если не поможет, то что')).toBe(0);
        expect(outcomeOf('клиент перезвонит завтра')).toBe(0);
    });

    it('исход берётся из реплики спросившего после ответа, не чужой', () => {
        const msgs = [
            { id: 1, fromId: 'a', date: min(0), text: 'Не уходит отчёт, ошибка шифрования, что делать?' },
            { id: 2, fromId: 'm', date: min(2), text: 'Сделай автонастройку и переотправь' },
            { id: 3, fromId: 'x', date: min(5), text: 'у меня тоже не помогло' },
            { id: 4, fromId: 'a', date: min(20), text: 'помогло, ушёл' },
        ];
        expect(outcomeAfter(msgs, 'a', 1, new Set(['2']))).toBe(1);
        // Слишком поздно — не исход.
        const late = msgs.map((m) => (m.id === 4 ? { ...m, date: min(60 * 5) } : m));
        expect(outcomeAfter(late, 'a', 1, new Set(['2']))).toBe(0);
    });

    it('пары рабочего чата помечаются ok: true / false', () => {
        const chat = {
            messages: [
                { id: 1, fromId: 'a', date: min(0), text: 'Клиент не может отправить отчёт в фонд, ошибка подписи, что проверить?' },
                { id: 2, fromId: 'm', date: min(1), text: 'Проверь сертификат в настройках учётной записи и сделай автонастройку' },
                { id: 3, fromId: 'a', date: min(15), text: 'Помогло, отчёт ушёл' },
                { id: 4, fromId: 'b', date: min(30), text: 'У клиента не открывается входящее требование в программе, что делать?' },
                { id: 5, fromId: 'm', date: min(31), text: 'Почисти кэш учётной записи и перезапусти программу' },
                { id: 6, fromId: 'b', date: min(40), text: 'не помогло, всё так же' },
            ],
        };
        const c = mineStaffChats([chat], { mentorIds: ['m'] });
        const byQ = (re) => c.pairs.find((p) => re.test(p.q));
        expect(byQ(/ошибка подписи/)?.ok).toBe(true);
        expect(byQ(/входящее требование/)?.ok).toBe(false);
    });

    it('переписка с клиентом: «заработало» после ответа оператора', () => {
        const c = buildDialogCorpus(
            [
                {
                    messages: [
                        { fromId: 'c', date: min(0), text: 'Не отправляется отчёт, пишет ошибка' },
                        { fromId: 'op', date: min(2), text: 'Перезапустите программу и повторите отправку' },
                        { fromId: 'c', date: min(10), text: 'Заработало, спасибо' },
                    ],
                },
            ],
            ['op'],
        );
        expect(c.pairs[0].ok).toBe(true);
    });
});

describe('знания из одиночных сообщений', () => {
    it('«а если …, то …» внутри сообщения и «клиенту помогло …»', () => {
        const a = messageFacts(
            'Коллеги, по фонду. А если отчёт не уходит с ошибкой шифрования пакета, то сделайте запрос файла настроек и автонастройку.',
        );
        expect(a).toHaveLength(1);
        expect(a[0].symptom).toMatch(/ошибкой шифрования/);
        expect(a[0].actions[0]).toMatch(/автонастройку/);
        const b = messageFacts(
            'У клиента не открывался архив входящего пакета программы. Клиенту помогло заново скачать пакет из личного кабинета.',
        );
        expect(b.some((f) => /заново скачать пакет/.test(f.actions[0]))).toBe(true);
    });

    it('расплывчатое «снова будет отказ — уточнять» не становится знанием', () => {
        expect(messageFacts('Если снова будет такой же отказ, то уточнять в налоговой, тут мы бессильны.')).toEqual([]);
    });

    it('повторы складываются, имена скрыты', () => {
        const text =
            'Если при отправке в фонд выходит ошибка доступа к серверу обмена, то проверьте порты и отключите прокси, так советовала Даша Петрова.';
        const facts = chatFacts([
            { messages: [{ text }, { text }, { text: 'привет, как дела' }] },
        ]);
        expect(facts).toHaveLength(1);
        expect(facts[0].n).toBe(2);
        expect(JSON.stringify(facts)).not.toMatch(/Даша|Петров/);
    });

    it('фамилия рядом с именем скрывается', () => {
        expect(maskNames('передайте Юле Кроуфорд')).toBe('передайте {имя}');
        expect(maskNames('спросите у Петровой Даши')).toBe('спросите у {имя}');
    });
});

describe('частые проблемы', () => {
    const q = (i, text, answer, extra = {}) => ({ key: `dlg:${i}`, kind: 'colleague', text, answer, ...extra });
    const cases = [
        q(1, 'Клиент не может отправить отчёт в фонд, ошибка шифрования пакета', 'Сделай запрос файла настроек и автонастройку', { ok: true }),
        q(2, 'Отчёт в фонд не отправляется, ошибка шифрования пакета, что делать?', 'Переустанови программу', { ok: false }),
        q(3, 'Ошибка шифрования пакета при отправке отчёта в фонд', 'Запроси файл настроек и сделай автонастройку'),
        q(4, 'А какая именно ошибка?', 'Скрин пришли'),
        q(5, 'Не открывается входящее требование налоговой в программе', 'Почисти кэш'),
    ];
    it('похожие вопросы — одна тема; лучший ответ — подтверждённый; расплывчатое — не тема', () => {
        const res = recurringProblems(cases, { min: 2 });
        expect(res).toHaveLength(1);
        expect(res[0].count).toBe(3);
        expect(res[0].confirmed).toBe(1);
        expect(res[0].failed).toBe(1);
        expect(res[0].answer).toMatch(/автонастройку/);
        expect(res[0].label).toMatch(/шифрования/);
    });
});
