/**
 * Проверки по аудиту знаний помощника: ничего не теряется (длинные тексты, повторы), ключи
 * устойчивы, отрицания в заметках учитываются, ответы диагностики идут в поиск, фрагмент
 * показывает решение, паспорт полноты. Все данные вымышленные.
 */
import { describe, it, expect } from 'vitest';
import { parseKbText, parseKbJson, articleKey } from './novice-kb.js';
import { buildKnowledge, advise } from './novice-knowledge.js';
import { readAttempts, applyAttempts, focusText } from './novice-negation.js';
import { answerSearchText } from './novice-diagnosis.js';
import { bestPassage } from './novice-passage.js';
import { contentKey, hashText } from './novice-text.js';

const filler = (n, word = 'описание') =>
    Array.from(
        { length: n },
        (_, i) => `Абзац ${i + 1}: общее ${word} раздела для сотрудников.`,
    ).join('\n');

describe('база знаний: без потерь текста и с дедупликацией по всему тексту', () => {
    it('длинный раздел делится на части, хвост не теряется', () => {
        const text = `# Большая инструкция\n${filler(600)}\nВ самом конце: ключевое слово вомбатирование.`;
        const parts = parseKbText(text, 'Тест');
        expect(parts.length).toBeGreaterThan(1);
        expect(parts.every((a) => a.text.length <= 20000)).toBe(true);
        expect(parts.at(-1).text).toMatch(/вомбатирование/);
        expect(parts[0].title).toBe('Большая инструкция (ч. 1)');
    });

    it('статьи с одинаковым началом, но разным продолжением — обе сохраняются', () => {
        const head = `${'Одинаковое вступление о подключении сервиса. '.repeat(8)}`;
        const data = [
            { title: 'Подключение', text: `${head} Вариант для ФНС: отправьте заявление.` },
            { title: 'Подключение', text: `${head} Вариант для СФР: отправьте другое заявление.` },
            { title: 'Подключение', text: `${head} Вариант для ФНС: отправьте заявление.` },
        ];
        const out = parseKbJson(data);
        expect(out).toHaveLength(2);
        expect(articleKey(out[0])).not.toBe(articleKey(out[1]));
    });

    it('хеш содержимого не зависит от пробелов и регистра', () => {
        expect(contentKey('Текст  статьи\nвторая строка')).toBe(
            contentKey('текст статьи вторая строка'),
        );
        expect(hashText('а')).not.toBe(hashText('б'));
    });
});

/** Хранилище для buildKnowledge из вымышленных записей. */
function store({ bookmarks = [], kb = null, dialogs = null } = {}) {
    return {
        starter: false,
        getAll: async (s) => (s === 'bookmarks' ? bookmarks : []),
        getOne: async (s, key) =>
            key === 'noviceKnowledgeBase' ? kb : key === 'noviceDialogs' ? dialogs : null,
    };
}

describe('знания помощника: длинные материалы и устойчивые ключи', () => {
    it('слово из конца длинной закладки находится, показывается одна лучшая часть', async () => {
        const description = `${filler(300, 'текст')}\nВ конце: ошибка «Пингвин не найден» лечится переустановкой модуля пингвина.`;
        const k = await buildKnowledge(
            store({
                bookmarks: [
                    { id: 1, title: 'Огромная памятка', description },
                    { id: 2, title: 'Другая памятка', description: 'Короткий текст о печати.' },
                ],
            }),
        );
        expect(k.counts.splitMaterials).toBe(1);
        expect(k.counts.splitParts).toBeGreaterThan(1);
        const a = advise(k, { notes: 'пингвин не найден, что делать' });
        expect(a.materials[0].key).toMatch(/^bm:1#\d+$/);
        expect(a.materials.filter((m) => m.key.startsWith('bm:1'))).toHaveLength(1);
    });

    it('ключ статьи без id не зависит от её места в базе', async () => {
        const A = {
            title: 'Ошибка печати',
            text: 'Принтер не печатает: проверьте драйвер.',
            src: 'f',
        };
        const B = {
            title: 'Ошибка входа',
            text: 'Не входит в кабинет: сбросьте пароль.',
            src: 'f',
        };
        const keyOf = async (articles) => {
            const k = await buildKnowledge(store({ kb: { articles, sources: [] } }));
            return [...k.byKey.values()].find((m) => m.kind === 'kb' && m.title === B.title)?.key;
        };
        const before = await keyOf([A, B]);
        expect(before).toBeTruthy();
        expect(await keyOf([B])).toBe(before);
    });

    it('ключ ответа из переписки не сдвигается, когда новая переписка добавлена в начало', async () => {
        const p1 = {
            q: 'не уходит отчёт в налоговую',
            a: 'проверьте сертификат и отправьте снова',
            src: 'staff',
        };
        const p0 = { q: 'не печатается квитанция', a: 'обновите драйвер принтера', src: 'staff' };
        const keyOf = async (pairs) => {
            const k = await buildKnowledge(store({ dialogs: { pairs, replies: [], tips: [] } }));
            return [...k.byKey.values()].find((c) => c.text === p1.q)?.key;
        };
        const before = await keyOf([p1]);
        expect(before).toMatch(/^dlg:/);
        expect(await keyOf([p0, p1])).toBe(before);
    });

    it('паспорт полноты: повторы статей и то, что не поместилось', async () => {
        const k = await buildKnowledge(
            store({
                kb: {
                    articles: [
                        { title: 'Статья', text: 'Текст статьи про отправку отчёта.', src: 'f' },
                    ],
                    sources: [{ name: 'f', articles: 1, duplicates: 3, dropped: 0 }],
                },
                dialogs: { pairs: [], replies: [], tips: [], dropped: { pairs: 5, tips: 0 } },
            }),
        );
        expect(k.counts.kbDuplicates).toBe(3);
        expect(k.counts.lostPairs).toBe(5);
        expect(k.counts.lostTips).toBeUndefined();
    });
});

describe('отрицания и «уже пробовали» в заметках', () => {
    it('попытки, исход «не помогло» и исправные компоненты', () => {
        const r = readAttempts(
            'Клиент не может подписать отчёт. Переустановили КриптоПро — не помогло. Сертификат действующий, носитель видит. Перезагрузку компьютера уже делали.',
        );
        expect(r.tried.map((t) => t.failed)).toEqual([true, false]);
        expect(r.ok.map((o) => o.text)).toContain('Сертификат действующий');
        // План и условие — не попытка.
        expect(readAttempts('Если не поможет, попробуйте переустановить КриптоПро.').tried).toEqual(
            [],
        );
        expect(readAttempts('Сертификат не действующий.').ok).toEqual([]);
        // Признак без названия относится к компоненту из той же фразы.
        expect(readAttempts('Проверили сертификат, срок не истёк').ok).toHaveLength(1);
    });

    it('испробованное уходит в «Уже пробовали», причина против исправного — ниже', () => {
        const att = readAttempts('Переустановили КриптоПро — не помогло. Сертификат действующий.');
        const out = applyAttempts(
            [
                {
                    cause: 'Сертификат истёк',
                    actions: ['Перевыпустите сертификат'],
                    score: 1,
                    why: [],
                },
                {
                    cause: 'Сбой КриптоПро',
                    actions: ['Переустановите КриптоПро CSP', 'Очистите кэш браузера'],
                    score: 0.9,
                    why: [],
                },
            ],
            att,
        );
        expect(out[0].cause).toBe('Сбой КриптоПро');
        expect(out[0].actions).toEqual(['Очистите кэш браузера']);
        expect(out[0].tried).toEqual(['Переустановите КриптоПро CSP']);
        expect(out[1].why).toContain('противоречит заметкам');
        expect(out[1].score).toBeLessThan(0.5);
    });

    it('коды и тексты ошибок из начала длинных заметок не теряются при обрезке', () => {
        const notes = `Ошибка 0x80090016 «Ключ не существует в указанном состоянии». ${'разговор '.repeat(400)}конец`;
        const t = focusText(notes, 300);
        expect(t.length).toBeLessThanOrEqual(300);
        expect(t).toMatch(/0x80090016/);
        expect(t).toMatch(/Ключ не существует/);
        expect(t).toMatch(/конец$/);
        expect(focusText('короткие заметки', 300)).toBe('короткие заметки');
    });
});

describe('ответы диагностики и фрагмент с решением', () => {
    it('ответы специалиста превращаются в слова поиска, пустые ответы — нет', () => {
        expect(answerSearchText({ cert: 'no', agency: 'fss' })).toMatch(/сертификат истёк.*СЭДО/);
        expect(answerSearchText({ cert: 'yes', changed: 'nothing', goal: '_ask' })).toBe('');
    });

    it('ответ на вопрос диагностики находит материал без слов в заметках', async () => {
        const k = await buildKnowledge(
            store({
                bookmarks: [
                    {
                        id: 1,
                        title: 'Доверенность МЧД для представителя',
                        description: 'Как оформить МЧД представителю.',
                    },
                    {
                        id: 2,
                        title: 'Печать квитанции',
                        description: 'Квитанция печатается из журнала.',
                    },
                ],
            }),
        );
        const plain = advise(k, { notes: 'не получается подписать отчёт' });
        expect(plain.materials.some((m) => m.key === 'bm:1')).toBe(false);
        const told = advise(k, {
            notes: 'не получается подписать отчёт',
            answers: { signer: 'proxy' },
        });
        expect(told.materials[0]?.key).toBe('bm:1');
    });

    it('найдено описание проблемы — фрагмент дотягивается до решения', () => {
        const text = `${'Вступление о сервисе и его разделах для новых пользователей. '.repeat(4)}При отправке появляется ошибка «Сертификат ключа подписи не найден в хранилище». Это бывает после переустановки системы. Ещё бывает при смене пользователя. Иногда после обновления браузера. Решение: установите сертификат из контейнера через КриптоПро CSP.`;
        const p = bestPassage(text, 'сертификат хранилище найден', () => 1);
        expect(p).toMatch(/не найден в хранилище/);
        expect(p).toMatch(/Решение: установите сертификат/);
    });
});
