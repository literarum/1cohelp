'use strict';

import { describe, it, expect } from 'vitest';
import {
    lineKind,
    isProfane,
    maskNames,
    detectChatKind,
    mineStaffChats,
    mineThreads,
} from './novice-chat-mining.js';
import { parseTelegramJson, buildCorpus } from './novice-dialogs.js';
import { rewriteText, BUILTIN_PHRASES } from './novice-rewrite.js';
import { buildKnowledge, advise } from './novice-knowledge.js';

/** Вымышленный рабочий чат: наставник (u1) и новичок (u2). */
function staffExport() {
    let id = 0;
    const t0 = Date.UTC(2026, 1, 24, 9, 0) / 1000;
    const msg = (from, text, extra = {}) => ({
        id: ++id,
        type: 'message',
        date_unixtime: String(t0 + id * 30),
        from: from === 'u1' ? 'Наставник' : 'Новичок',
        from_id: from,
        text,
        ...extra,
    });
    const messages = [
        msg('u2', 'Привет, созвон в дисе будет?'),
        msg('u1', 'Да, залетай в канал'),
        msg('u1', 'Ожидайте, пожалуйста, проверю заявление на подключение'),
        msg('u1', 'Вижу у вас лишние пробелы в имени, из-за этого заявление не отправляется.'),
        msg('u2', 'бля что выбрать тут'),
        msg('u1', 'Угу ❌   [ошибка]'),
        msg('u1', 'Галочку ❌   [ошибка]'),
        msg('u1', 'Галочку ❌   [ошибка]'),
        msg('u1', 'ДоговОре ❌   [ошибка]'),
        msg('u1', 'Нет фразы "Спасибо за ожидание" ❌   [ошибка]'),
        msg('u1', 'Клиента не перебивать, повторять за клиентом при диктовке не надо'),
        msg('u1', 'Ушёл на обед, тут капец'),
        msg('u2', 'Где посмотреть отправленные заявления в 1СО?'),
        msg('u1', 'Настройки → Список заявлений, там видно статус обработки', {
            reply_to_message_id: 13,
        }),
        msg(
            'u1',
            'Для перевода на вторую линию необходимо: 1) предупредить клиента о переводе, 2) записать номер и ИНН в карту обращения, 3) перевести звонок через Манго и дождаться ответа специалиста второй линии.',
        ),
        msg(
            'u1',
            '#Важное #СФР Данные отправки фонд не принимает, переотправлять их с нашего сервера не нужно, клиенту сообщаем, что ожидаем ответ фонда.',
        ),
        msg('u2', 'ахахах ору'),
        msg('u1', 'Петя, Насть, Сервис 1С-Отчетность, Вадим, здравствуйте, тел 8 912 345 67 89'),
    ];
    return { name: 'Обучение', type: 'personal_chat', id: 1, messages };
}

describe('novice-chat-mining: рабочие чаты сотрудников', () => {
    it('ругательства распознаются, обычные слова с похожими буквами — нет', () => {
        expect(isProfane('бля что выбрать')).toBe(true);
        expect(isProfane('их там дохуя')).toBe(true);
        expect(isProfane('застрахуйте сотрудника')).toBe(false);
        expect(isProfane('в налоговых органах')).toBe(false);
        expect(isProfane('употребление, колебания')).toBe(false);
    });

    it('вид сообщения: фраза для клиента, рабочее, правило, шум', () => {
        expect(lineKind('Ожидайте, пожалуйста, проверю заявление')).toBe('client');
        expect(lineKind('Угу ❌ [ошибка]')).toBe('rule');
        expect(lineKind('где смотреть статус заявления в карте организации?')).toBe('work');
        expect(lineKind('ахахах ору')).toBe('noise');
        expect(lineKind('Ушёл на обед, тут капец')).toBe('noise');
        expect(lineKind('бля что выбрать в настройках')).toBe('noise');
        expect(lineKind('https://telemost.example/j/123')).toBe('noise');
    });

    it('имена коллег и сотрудника в приветствии скрываются, обычные слова — нет', () => {
        expect(maskNames('Петя, а Костя где? Спроси у Лены')).toBe(
            '{имя}, а {имя} где? Спроси у {имя}',
        );
        expect(maskNames('Сервис 1С-Отчетность, Вадим, здравствуйте')).toBe(
            'Сервис 1С-Отчетность, {имя}, здравствуйте',
        );
        expect(maskNames('дан ответ, данные, настрой, свет, сон')).toBe(
            'дан ответ, данные, настрой, свет, сон',
        );
    });

    it('рабочий чат отличается от переписки с клиентом', () => {
        const staff = parseTelegramJson(staffExport());
        expect(detectChatKind(staff)).toBe('staff');
        const clients = parseTelegramJson({
            name: 'Клиент',
            messages: Array.from({ length: 12 }, (_, i) => ({
                id: i + 1,
                type: 'message',
                date_unixtime: String(1700000000 + i * 60),
                from: i % 2 ? 'Оператор' : 'Клиент',
                from_id: i % 2 ? 'op' : 'cl',
                text:
                    i % 2
                        ? 'Уточните, пожалуйста, ИНН организации.'
                        : 'Здравствуйте, не уходит отчет в ФНС.',
            })),
        });
        expect(detectChatKind(clients)).toBe('clients');
    });

    it('из рабочего чата берутся фразы, советы, памятки и отметки наставника — без шума и личных данных', () => {
        const chats = parseTelegramJson(staffExport());
        const c = mineStaffChats(chats, { mentorIds: ['u1'] });
        // Фразы для клиента.
        expect(c.replies.some((r) => r.startsWith('Ожидайте, пожалуйста'))).toBe(true);
        // Отметки наставника складываются, ударение помечено.
        const galochku = c.banned.find((b) => b.phrase === 'Галочку');
        expect(galochku.count).toBe(2);
        expect(c.banned.find((b) => b.phrase === 'ДоговОре').stress).toBe(true);
        // «Нет фразы …» — правило, а не запрещённое слово.
        expect(c.banned.some((b) => /нет фразы/i.test(b.phrase))).toBe(false);
        expect(c.rules.some((r) => /Спасибо за ожидание/.test(r))).toBe(true);
        expect(c.rules.some((r) => /не перебивать/i.test(r))).toBe(true);
        // Совет: вопрос новичка → ответ наставника через «Ответить».
        expect(c.pairs).toHaveLength(1);
        expect(c.pairs[0].a).toContain('Список заявлений');
        expect(c.pairs[0].src).toBe('mentor');
        // Памятка и объявление.
        expect(c.tips.some((t) => /вторую линию/.test(t.text))).toBe(true);
        expect(c.tips.some((t) => t.notice)).toBe(true);
        // Ничего личного и грубого.
        const all = JSON.stringify(c);
        expect(all).not.toMatch(/обед|бля|ахах|дисе|Петя|Насть|Вадим/);
        expect(all).not.toMatch(/912/);
    });

    it('buildCorpus выбирает разбор по виду переписки', () => {
        const chats = parseTelegramJson(staffExport());
        expect(buildCorpus(chats, { kind: 'staff', operatorIds: ['u1'] }).stats.kind).toBe('staff');
        expect(buildCorpus(chats, { kind: 'clients', operatorIds: ['u1'] }).stats.kind).toBe(
            'clients',
        );
    });
});

describe('«Обработать»: речевой стандарт и отметки наставника', () => {
    it('заменяет отмеченные наставниками слова', () => {
        const r = rewriteText('Угу, галочку поставили? Нету плашки. Один момент, проверю.');
        expect(r.text).toBe(
            'Да, флажок поставили? Нет уведомления. Ожидайте, пожалуйста, проверю.',
        );
        expect(r.changes.some((c) => c.reason === 'речевой стандарт')).toBe(true);
    });

    it('советует вместо «давайте», выученные отметки — без выдуманной замены', () => {
        const r = rewriteText('Давайте проверим, мониторить будем', {
            banned: [
                { phrase: 'Мониторить', count: 2 },
                { phrase: 'ДоговОре', count: 1, stress: true },
            ],
        });
        expect(r.advice.some((a) => /давайте/i.test(a.found) && a.better)).toBe(true);
        // «мониторить» заменено правилом, отдельный совет не нужен.
        expect(r.text).toContain('отслеживать');
        const r2 = rewriteText('в договоре указано', {
            banned: [{ phrase: 'ДоговОре', count: 1, stress: true }],
        });
        expect(r2.advice[0].tip).toMatch(/ударение/);
        expect(r2.advice[0].better).toBe('');
    });

    it('встроенные типовые фразы не нарушают речевой стандарт', () => {
        for (const p of BUILTIN_PHRASES) expect(p).not.toMatch(/(?:^|\s)давайте/i);
    });
});

describe('помощник с рабочим чатом в базе', () => {
    it('памятки — отдельным списком, ругательства не попадают в автодополнение', async () => {
        const chats = parseTelegramJson(staffExport());
        const corpus = mineStaffChats(chats, { mentorIds: ['u1'] });
        const dialogs = {
            id: 'noviceDialogs',
            pairs: corpus.pairs,
            // Ранее загруженный ответ с ругательством не должен стать подсказкой.
            replies: [...corpus.replies, 'Сейчас бля проверю заявление'],
            tips: corpus.tips,
            rules: corpus.rules,
            banned: corpus.banned,
        };
        const k = await buildKnowledge({
            starter: false,
            getAll: async () => [],
            getOne: async (store, key) => (key === 'noviceDialogs' ? dialogs : null),
        });
        expect(k.counts.tips).toBe(corpus.tips.length);
        expect(k.counts.bannedWords).toBe(corpus.banned.length);
        expect(k.bank.banned.length).toBe(corpus.banned.length);
        for (const m of k.lm.next.values()) for (const w of m.keys()) expect(w).not.toBe('бля');
        const a = advise(k, {
            notes: 'перевод клиента на вторую линию, что записать в карту обращения',
        });
        expect(a.memos.some((m) => /вторую линию/.test(m.text))).toBe(true);
        expect(a.materials.some((m) => m.kind === 'tip')).toBe(false);
        const b = advise(k, { notes: 'где посмотреть отправленные заявления в 1СО' });
        expect(b.colleagues.length).toBe(1);
    });
});

describe('разборы наставника в рабочем чате', () => {
    /** Вымышленный разбор: коллега (u2) спрашивает, наставник (u1) уточняет и объясняет. */
    function threadExport(extra = []) {
        let id = 0;
        const t0 = Date.UTC(2026, 2, 3, 10, 0) / 1000;
        const msg = (from, text, dt = 40) => ({
            id: ++id,
            type: 'message',
            date_unixtime: String(t0 + id * dt),
            from: from,
            from_id: from,
            text,
        });
        return {
            name: 'Разборы',
            type: 'personal_chat',
            id: 2,
            messages: [
                msg('u2', 'Клиент пишет, что заявление на подключение к 1С-Отчетности отклонено'),
                msg('u2', 'Что ему сказать, куда смотреть в программе?'),
                msg(
                    'u1',
                    'Открой список заявлений и посмотри причину отклонения в самом заявлении.',
                ),
                msg(
                    'u2',
                    'Там написано, что не совпадает СНИЛС руководителя, это клиенту исправлять?',
                ),
                msg(
                    'u1',
                    'Да, необходимо исправить СНИЛС в карточке организации и отправить заявление повторно.',
                ),
                msg(
                    'u1',
                    'Клиенту объясняешь, что данные проверяются в ФНС, поэтому сведения должны совпадать.',
                ),
                ...extra.map(([from, text]) => msg(from, text)),
            ],
        };
    }

    it('диалог «коллега ↔ наставник» собирается целиком, вместе с началом вопроса', () => {
        const chats = parseTelegramJson(threadExport());
        const c = mineStaffChats(chats, { mentorIds: ['u1'] });
        const thread = c.pairs.find((p) => p.src === 'thread');
        expect(thread).toBeTruthy();
        expect(thread.q).toContain('отклонено');
        expect(thread.q).toContain('СНИЛС');
        expect(thread.a).toContain('список заявлений');
        expect(thread.a).toContain('повторно');
        expect(thread.turns).toBeGreaterThanOrEqual(5);
        expect(c.stats.threads).toBe(1);
        // Пара с тем же первым ответом заменена разбором — без дубля.
        expect(c.pairs.filter((p) => p.a.includes('список заявлений'))).toHaveLength(1);
    });

    it('без ответа наставника и вне рабочих тем разбор не создаётся', () => {
        const quiet = parseTelegramJson({
            name: 'x',
            type: 'personal_chat',
            id: 3,
            messages: [
                {
                    id: 1,
                    type: 'message',
                    date_unixtime: '1772532000',
                    from_id: 'u2',
                    from: 'u2',
                    text: 'Кто-нибудь знает, когда будет собрание отдела сегодня?',
                },
                {
                    id: 2,
                    type: 'message',
                    date_unixtime: '1772532060',
                    from_id: 'u3',
                    from: 'u3',
                    text: 'Вроде в три часа, но точно не уверен пока что',
                },
            ],
        });
        expect(mineThreads(quiet, new Set(['u1']))).toHaveLength(0);
    });

    it('вступает третий участник — разбор обрывается на нём', () => {
        const chats = parseTelegramJson(
            threadExport([['u3', 'А у меня клиент спрашивает про отчёт в СФР, что ответить?']]),
        );
        const t = mineThreads(chats, new Set(['u1']));
        expect(t).toHaveLength(1);
        expect(t[0].q).not.toContain('СФР');
    });
});
