/**
 * Приёмочные примеры из задания по архитектуре помощника: понимание заметок, отрицания, исходы,
 * сроки, каналы, сохранность смысла при обработке. Все тексты вымышлены. Наборы собираются из
 * частей, поэтому проверяются сотни сочетаний, а не несколько удачных фраз.
 */
import { describe, expect, it } from 'vitest';
import { contextSummary, readContext } from './novice-context.js';
import { caseState } from './novice-temporal.js';
import { readAttempts } from './novice-negation.js';
import { caseFacets, codesOf } from './novice-facets.js';
import { isCorrection, isGuess, messageRole } from './novice-threads.js';
import { outcomeOf } from './novice-outcome.js';
import { segmentRoles } from './novice-chunking.js';
import { checkStatements, findContradictions, StatementIndex } from './novice-claims.js';
import { extractQuantities, sameValue } from './novice-facts.js';
import { applyFailures, buildFailures, failuresFor } from './novice-failures.js';
import { lostInvariants, rewriteText } from './novice-rewrite.js';
import { relationEvidence, termRelations } from './novice-terminology.js';
import { mineStaffChats } from './novice-chat-mining.js';

describe('понимание заметок: смысловые противопоставления', () => {
    it('решённое, частично решённое, плавающее и нерешённое', () => {
        const S = {
            'Вчера не подписывал, сегодня подписывает': 'solved',
            'Не отправлялось, перезапустили, ошибка ушла': 'solved',
            'Вчера не подписывал, сегодня подписывает, но не отправляет': 'partial',
            'Ошибка то появляется, то нет, периодически не отправляет': 'floating',
            'Сертификат заменили, ошибка осталась': 'open',
            'Не подписывает отчёт': 'open',
            'Клиент спрашивает про тариф': null,
        };
        for (const [t, want] of Object.entries(S)) expect([t, caseState(t)]).toEqual([t, want]);
    });

    it('замена и переустановка без результата — выполненные действия, без лишних слов', () => {
        const a = readContext(
            'Клиент не может отправить, сертификат норм, крипту уже переставлял не помогло.',
        );
        expect(a.tried).toHaveLength(1);
        expect(a.tried[0].text).toMatch(/^крипту/);
        expect(a.tried[0].failed).toBe(true);
        expect(a.ok.map((o) => o.text)).toEqual(['сертификат норм']);
        expect(a.query).not.toMatch(/сертификат/);
        expect(readContext('Сертификат заменили, ошибка осталась').tried).toHaveLength(1);
        expect(contextSummary(a).map(([k]) => k)).toEqual(['Уже сделали', 'Исправно']);
    });

    it('«в другой базе всё отправляется» — сравнение, а не проблема', () => {
        const c = readContext('В другой базе всё отправляется, в этой не уходит');
        expect(c.compared).toEqual(['В другой базе всё отправляется']);
        expect(c.query).toBe('в этой не уходит');
    });

    it('отрицания: сочетания объекта, признака и отрицания (более 300)', () => {
        const nouns = [
            'Сертификат',
            'Сертификат клиента',
            'Сертификат руководителя',
            'Лицензия',
            'Доверенность',
            'Электронная подпись',
        ];
        const good = ['в порядке', 'в норме', 'не просрочен', 'не истёк', 'не отозван', 'норм'];
        const bad = [
            'просрочен',
            'истёк',
            'отозван',
            'не в порядке',
            'не действителен',
            'не работает',
        ];
        const tails = [
            '',
            ', отчёт не уходит',
            '. При отправке ошибка',
            ', но клиент не может подписать',
            ' — проверили вчера',
        ];
        let n = 0;
        let right = 0;
        for (const x of nouns)
            for (const t of tails) {
                for (const g of good) {
                    n++;
                    if (readAttempts(`${x} ${g}${t}`).ok.length === 1) right++;
                }
                for (const b of bad) {
                    n++;
                    if (readAttempts(`${x} ${b}${t}`).ok.length === 0) right++;
                }
            }
        expect(n).toBeGreaterThanOrEqual(300);
        expect(right / n).toBeGreaterThanOrEqual(0.95);
    });

    it('технические идентификаторы находятся в любом месте заметок (более 500)', () => {
        const codes = [];
        for (let i = 0; i < 90; i++)
            codes.push(`0x${(0x80090000 + i * 37).toString(16).toUpperCase()}`);
        for (const c of [401, 403, 404, 500, 503]) codes.push(String(c));
        const frames = [
            (c) => `Ошибка ${c} при отправке отчёта`,
            (c) => `При подписании выходит ошибка ${c}, сертификат действующий`,
            (c) => `Клиент звонил вчера. Ошибка ${c}. ${'Долгий рассказ о работе. '.repeat(90)}`,
            (c) => `не уходит ЕФС-1, код ${c}`,
            (c) => `Обновили, не помогло: ошибка ${c}`,
            (c) => `ошибка ${c}`,
        ];
        let n = 0;
        let found = 0;
        for (const c of codes)
            for (const f of frames) {
                n++;
                if ([...codesOf(f(c))].some((x) => x.toLowerCase() === c.toLowerCase())) found++;
            }
        expect(n).toBeGreaterThanOrEqual(500);
        expect(found / n).toBeGreaterThanOrEqual(0.99);
    });

    it('обращение раскладывается на независимые измерения', () => {
        const f = caseFacets('ЕФС-1 подписывается, но при отправке появляется ошибка 401');
        expect([...f.agency]).toEqual(['pfr']);
        expect([...f.doc]).toEqual(['efs1']);
        expect([...f.stage]).toEqual(['send']);
        expect([...f.codes]).toEqual(['401']);
        expect(caseFacets('крипта не видит контейнер').component.has('crypto')).toBe(true);
    });
});

describe('переписки: роли, исходы, опыт неудач', () => {
    it('догадка, поправка, успех и неудача различаются', () => {
        expect(messageRole('Возможно, необходимо обновить криптопровайдер')).toBe('guess');
        expect(messageRole('Нет, это не так, здесь нужно переоформить заявление')).toBe('fix');
        expect(messageRole('Проверьте соответствие сертификата организации')).toBe('instruction');
        expect(messageRole('Выполнили, отправка восстановилась')).toBe('confirm');
        expect(outcomeOf('Обновили, ошибка осталась')).toBe(-1);
        expect(isGuess('Может кто встречал такую ошибку')).toBe(false);
        expect(isCorrection('Неверно указан ОКТМО в отчёте')).toBe(false);
        expect(isCorrection('Нет, просто проверь карточку')).toBe(false);
    });

    const at = Date.UTC(2026, 0, 10, 9, 0);
    const msg = (id, fromId, text, min, replyTo = null) => ({
        id,
        from: fromId,
        fromId,
        text,
        date: at + min * 60000,
        replyTo,
    });

    it('догадка помечается, поправленный ответ не подсказывается', () => {
        const r = mineStaffChats([
            {
                name: 'Вымышленный чат',
                messages: [
                    msg(
                        1,
                        'a',
                        'Клиент не может отправить отчёт в налоговую, что делать с сертификатом?',
                        0,
                    ),
                    msg(2, 'b', 'Возможно, необходимо обновить криптопровайдер и сертификат', 1, 1),
                    msg(
                        3,
                        'c',
                        'Это не так, здесь нужно переоформить заявление на сертификат организации',
                        2,
                        2,
                    ),
                ],
            },
        ]);
        const wrong = r.pairs.find((p) => /криптопровайдер/.test(p.a));
        const right = r.pairs.find((p) => /переоформить/.test(p.a));
        expect(wrong).toMatchObject({ ok: false, guess: true });
        expect(right?.q).toBe(wrong.q);
        expect(right?.ok).toBeUndefined();
    });

    it('действие, не помогшее в похожем случае, опускается только для него', () => {
        const fails = buildFailures([
            {
                text: 'Ошибка 0x80090016 при подписании',
                answer: 'Переустановите криптопровайдер на компьютере.',
                ok: false,
            },
            {
                text: 'Ошибка 0x80090016 при отправке',
                answer: 'Переустановите криптопровайдер заново.',
                ok: false,
            },
            { text: 'Не открывается журнал', answer: 'Перезапустите программу.', ok: true },
        ]);
        expect(fails).toHaveLength(2);
        const causes = [
            { actions: ['Переустановите криптопровайдер'], score: 1, why: [] },
            { actions: ['Укажите контейнер заново'], score: 0.8, why: [] },
        ];
        const here = applyFailures(causes, failuresFor(fails, 'клиент: ошибка 0x80090016'));
        expect(here[0].actions[0]).toMatch(/контейнер/);
        expect(here[1].why).toContain('в похожем случае не помогло');
        expect(applyFailures(causes, failuresFor(fails, 'ошибка 0x8009001D при подписании'))).toBe(
            causes,
        );
        const sure = applyFailures(
            [{ ...causes[0], confirmed: true }],
            failuresFor(fails, 'ошибка 0x80090016'),
        );
        expect(sure[0].score).toBe(1);
    });
});

describe('статьи, сроки и каналы', () => {
    it('«при отправке появляется сообщение» — описание проблемы, а не условие', () => {
        const [a, b] = segmentRoles(
            'При отправке появляется сообщение об отказе.\nЕсли организация обособленная, укажите её КПП.',
        );
        expect(a.role).toBe('problem');
        expect(b.role).toBe('conditions');
    });

    it('сроки сравниваются точно: «5 дней» и «6 дней» — разные', () => {
        const eq = (x, y) => sameValue(extractQuantities(x)[0], extractQuantities(y)[0]);
        expect(eq('5 дней', '6 дней')).toBe(false);
        expect(eq('9 рабочих дней', '10 рабочих дней')).toBe(false);
        expect(eq('24 часа', '1 день')).toBe(true);
        expect(eq('30 дней', '1 месяц')).toBe(true);
        expect(eq('31 день', '1 месяц')).toBe(true);
        expect(eq('25 дней', '1 месяц')).toBe(false);
    });

    it('канал документа сверяется с базой', () => {
        const kb = (key, text) => ({ key, kind: 'kb', title: key, text });
        const ix = new StatementIndex([
            kb('Больничные', 'Больничный лист отправляется через СЭДО после подписания.'),
            kb('Тариф', 'Заявление на смену тарифа подаётся только через личный кабинет.'),
        ]);
        const st = (t) => checkStatements(t, ix)[0]?.state;
        expect(st('Больничный лист отправляется через СЭДО.')).toBe('confirmed');
        expect(st('Больничный лист отправляется через ЕПГУ.')).toBe('otherChannel');
        expect(st('Больничный лист не отправляется через СЭДО.')).toBe('refuted');
        expect(st('Больничный лист не отправляется через почту.')).toBeUndefined();
        expect(st('Заявление на смену тарифа подаётся через 1С-Отчётность.')).toBe('refuted');
        // Разные каналы без «только» — не противоречие базы.
        expect(
            findContradictions(
                [{ title: 'Новая', text: 'Больничный лист отправляется через ЕПГУ.' }],
                ix,
            ),
        ).toEqual([]);
    });
});

describe('«Обработать»: смысл сохраняется', () => {
    it('коды, числа, сроки и отрицания в сотнях сочетаний (более 500)', () => {
        const heads = [
            'клиент не может отправить отчет',
            'не нужно переустанавливать программу',
            'ошибка не устранена',
            'документ не принят',
            'нельзя удалять контейнер',
            'серт норм, крипту переставлял не помогло',
        ];
        const codes = [
            '0x80090016',
            'ошибка 401',
            'версия 8.3.24.1548',
            'релиз 3.0.147.25',
            'КПП 770101001',
            '112-233-445 95',
        ];
        const terms = [
            'до 5 рабочих дней',
            'в течение 24 часов',
            'за 3 дня до 25.01.2026',
            'не позднее 15 числа',
        ];
        const tails = [
            '',
            'но в другой базе все ок',
            'если не поможет позвоните нам',
            'щас проверю и отпишусь',
        ];
        let n = 0;
        const lost = [];
        for (const h of heads)
            for (const c of codes)
                for (const t of terms)
                    for (const x of tails) {
                        const src = `${h}, ${c}, ${t} ${x}`.trim();
                        const { text } = rewriteText(src);
                        n++;
                        if (
                            lostInvariants(src, text).length ||
                            !text.includes(c.replace(/^\D+ /, ''))
                        )
                            lost.push([src, text]);
                    }
        expect(n).toBeGreaterThanOrEqual(500);
        expect(lost).toEqual([]);
    });

    it('действие и исход разделяются запятой', () => {
        expect(rewriteText('Крипту уже переставлял не помогло.').text).toMatch(
            /переставлял, не помогло/,
        );
        expect(rewriteText('Нам это не помогло.').text).toMatch(/это не помогло/);
    });
});

describe('словарь базы', () => {
    it('связи типизированы, с весом и подтверждением', () => {
        const materials = [
            {
                title: 'Ключи',
                text: 'Проверьте контейнер закрытого ключа на носителе. Отчёт в ПФР.',
                kind: 'kb',
            },
        ];
        const steps = ['Заполните отчёт', 'Подпишите отчёт', 'Отправьте отчёт'];
        const rel = termRelations({
            abbreviations: new Map([
                ['эп', 'электронная подпись'],
                ['эцп', 'электронная подпись'],
                ['ко', 'контролирующий орган'],
            ]),
            senses: new Map([
                [
                    'ко',
                    [
                        {
                            expansion: 'контрольный орган',
                            contextTerms: ['отчёт', 'отказ'],
                            evidenceCount: 7,
                        },
                    ],
                ],
            ]),
            terms: new Map([
                ['контейнер закрыт ключ', { surface: 'контейнер закрытого ключа', count: 5 }],
            ]),
            materials,
            procedures: [steps, steps, steps],
            graph: {
                nodes: [
                    {
                        symptom: 'Отчёт не уходит',
                        cause: 'Истёк сертификат',
                        src: { title: 'Статья' },
                    },
                ],
            },
        });
        const of = (t) => rel.filter((r) => r.type === t);
        expect(of('synonym')[0]).toMatchObject({ a: 'эп, эцп', b: 'электронная подпись' });
        expect(of('abbr').find((r) => r.a === 'ко')).toMatchObject({
            weight: 7,
            when: 'отчёт, отказ',
        });
        expect(of('part')[0]).toMatchObject({ a: 'контейнер', b: 'закрытого ключа', weight: 5 });
        expect(relationEvidence(of('part')[0], materials)).toMatch(/^Проверьте контейнер/);
        expect(of('sequence').map((r) => `${r.a}→${r.b}`)).toEqual([
            'заполнение→подписание',
            'подписание→отправка',
        ]);
        expect(of('history')[0].a).toBe('ПФР');
        expect(of('cause')[0].evidence).toBe('Статья');
    });
});

describe('отклонённая подсказка не возвращается', () => {
    it('даже если в заметках одно значимое слово', async () => {
        const { buildKnowledge, advise } = await import('./novice-knowledge.js');
        const { benchDeps } = await import('./novice-bench.js');
        const { recordFeedback } = await import('./novice-feedback.js');
        const k = await buildKnowledge(benchDeps());
        for (const notes of ['токен', 'токен не определяется', 'сертификат просрочен']) {
            const a = advise(k, { notes });
            const key = a.materials[0]?.key;
            expect([notes, typeof key]).toEqual([notes, 'string']);
            const learning = { topics: {}, helpful: {} };
            recordFeedback(learning, {
                kind: 'material',
                item: key,
                signal: 'down',
                query: a.query,
                sig: a.caseSig,
            });
            const keys = advise(k, { notes, learning }).materials.flatMap((m) => [
                m.key,
                ...(m.related || []).map((r) => r.key),
            ]);
            expect([notes, keys.includes(key)]).toEqual([notes, false]);
        }
    });
});
