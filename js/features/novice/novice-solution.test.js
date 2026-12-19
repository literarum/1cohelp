import { describe, expect, it } from 'vitest';
import {
    agencyClash,
    articleSteps,
    docOf,
    docText,
    pickSolution,
    titleMatch,
    titleParts,
} from './novice-solution.js';
import { causeObjectFits, caseChecklist } from './novice-diagnosis.js';
import { readCase } from './novice-case.js';
import { quoteSpecific } from './novice-graph.js';

// Все тексты — вымышленные, по мотивам типовых статей базы знаний.

describe('документ материала', () => {
    it('docOf: фрагменты раздела статьи и части закладки — один документ', () => {
        expect(docOf('kb:12#3:0')).toBe('kb:12#3');
        expect(docOf('kb:12#3:4')).toBe('kb:12#3');
        expect(docOf('bm:7#2')).toBe('bm:7');
        expect(docOf('reg:5')).toBe('reg:5');
    });

    it('docText: все фрагменты по порядку', () => {
        const byKey = new Map([
            ['kb:1#0:1', { text: 'второй' }],
            ['kb:1#0:0', { text: 'первый' }],
            ['kb:2#0:0', { text: 'чужой' }],
        ]);
        expect(docText(byKey, 'kb:1#0:1')).toBe('первый\nвторой');
    });

    it('titleParts: раздел без «OLD» и номера части', () => {
        expect(titleParts('OLD Обмен с фондом — Не приходят запросы (2/3)')).toEqual({
            core: 'Не приходят запросы',
            article: 'Обмен с фондом',
            old: true,
        });
    });
});

describe('совпадение названия', () => {
    it('слова названия в заметках', () => {
        const tm = titleMatch(
            'клиент пишет: не приходят входящие запросы от фонда',
            'Не приходят входящие запросы',
        );
        expect(tm.hits).toBeGreaterThanOrEqual(2);
        expect(tm.cov).toBeGreaterThanOrEqual(0.5);
        expect(tm.specific).toBe(true);
    });

    it('совпали только общие слова — не конкретно', () => {
        const tm = titleMatch('ошибка при отправке отчета', 'Ошибка отправки отчета');
        expect(tm.specific).toBe(false);
    });

    it('ведомства: ФСС против РПН — конфликт, СФР — общее имя', () => {
        expect(agencyClash('Нет соединения с сервером ФСС', 'отчет в РПН не уходит')).toBe(true);
        expect(agencyClash('Нет соединения с сервером ФСС', 'больничный в СФР')).toBe(false);
        expect(agencyClash('Нет соединения с сервером', 'отчет в РПН')).toBe(false);
    });
});

describe('шаги из статьи', () => {
    it('нумерованный список действий, служебное отброшено', () => {
        const text = [
            'Ошибка возникает, когда устарел файл настроек.',
            '1. Запросите регистрационный файл на сайте оператора.',
            '2. Выполните автонастройку в программе.',
            '3. Повторите отправку отчета.',
            'Спасибо коллегам за информацию.',
        ].join('\n');
        const r = articleSteps(text, 'ошибка настроек');
        expect(r.steps).toEqual([
            'Запросите регистрационный файл на сайте оператора.',
            'Выполните автонастройку в программе.',
            'Повторите отправку отчета.',
        ]);
        expect(r.more).toBe(0);
    });

    it('перечень случаев — не шаги', () => {
        const text = [
            'Переотправка нужна только в случаях:',
            '1. Клиенту срочно нужна квитанция.',
            '2. Фонд сам попросил отправить снова.',
            'Проверьте статус документа в журнале.',
        ].join('\n');
        expect(articleSteps(text, 'квитанция').steps).toEqual([
            'Проверьте статус документа в журнале.',
        ]);
    });

    it('пункты через тире в одной строке и вводная перед списком', () => {
        const text =
            'Предварительно проверьте дату на компьютере.\nДействия стандартны: - Очистка кэша программы - Проверка транспортных сообщений - Перезапуск обмена';
        const r = articleSteps(text, 'обмен');
        expect(r.steps[0]).toBe('Предварительно проверьте дату на компьютере.');
        expect(r.steps).toContain('Очистка кэша программы');
        expect(r.steps).toContain('Перезапуск обмена');
    });

    it('ветка статьи, названная в заметках', () => {
        const text = [
            'По письмам:',
            'Откройте письмо и проверьте адресата.',
            'По отчетам:',
            'Откройте отчет и проверьте код получателя.',
        ].join('\n');
        expect(articleSteps(text, 'не уходит отчет').steps).toEqual([
            'Откройте отчет и проверьте код получателя.',
        ]);
    });

    it('вопросы, метки и «Например» — не шаги; «Решение:» снимается', () => {
        const text = [
            'Можно ли отправить повторно?',
            'Решение: необходимо обновить программу до последней версии.',
            'Например, так бывает после переезда.',
        ].join('\n');
        expect(articleSteps(text, 'обновить программу').steps).toEqual([
            'Необходимо обновить программу до последней версии.',
        ]);
    });

    it('max и more', () => {
        const text = [
            '1. Проверьте дату на компьютере.',
            '2. Очистите кэш программы.',
            '3. Обновите конфигурацию.',
            '4. Перезапустите обмен.',
            '5. Запросите регистрационный файл.',
            '6. Повторите отправку.',
        ].join('\n');
        const r = articleSteps(text, 'настройки', { max: 4 });
        expect(r.steps).toHaveLength(4);
        expect(r.more).toBe(2);
    });
});

describe('выбор решения', () => {
    const text = new Map([
        [
            'kb:1#0:0',
            '1. Проверьте регистрационный номер страхователя.\n2. Запросите обновление настроек обмена.',
        ],
        ['kb:2#0:0', '1. Откройте раздел заявлений.\n2. Заполните форму и подпишите её.'],
        ['kb:3#0:0', '1. Проверьте подключение к серверу фонда.\n2. Повторите обмен.'],
    ]);
    const fullText = (m) => text.get(m.key) || '';
    const materials = [
        { key: 'kb:1#0:0', kind: 'kb', title: 'Обмен с фондом — Не приходят входящие запросы' },
        { key: 'kb:2#0:0', kind: 'kb', title: 'Заявления — Заявление на подключение направления' },
        { key: 'kb:3#0:0', kind: 'kb', title: 'Нет соединения с сервером ФСС' },
    ];

    it('статья об ошибке из заметок — её шаги', () => {
        const s = pickSolution({
            notes: 'не приходят входящие запросы от фонда уже неделю',
            materials,
            fullText,
            problem: true,
        });
        expect(s?.key).toBe('kb:1#0:0');
        expect(s.title).toBe('Не приходят входящие запросы');
        expect(s.why).toBe('название');
        expect(s.steps[0]).toMatch(/регистрационный номер/);
    });

    it('статья об ошибке не подходит к просьбе без сбоя', () => {
        expect(
            pickSolution({
                notes: 'не приходят входящие запросы от фонда уже неделю',
                materials,
                fullText,
                problem: false,
            }),
        ).toBeNull();
    });

    it('инструкция — к просьбе «как сделать», но не после «уже отправили»', () => {
        const ask = pickSolution({
            notes: 'хотят подать заявление на подключение направления',
            materials,
            fullText,
        });
        expect(ask?.key).toBe('kb:2#0:0');
        expect(
            pickSolution({
                notes: 'отправили заявление на подключение направления, нужно проверить',
                materials,
                fullText,
            }),
        ).toBeNull();
    });

    it('статья о другом ведомстве не берётся', () => {
        expect(
            pickSolution({
                notes: 'нет соединения с сервером РПН при отправке',
                materials,
                fullText,
                problem: true,
            }),
        ).toBeNull();
    });

    it('симптом названия не повторён в заметках — только при близости по смыслу', () => {
        const base = {
            notes: 'перестали поступать входящие запросы от фонда',
            materials,
            fullText,
            problem: true,
        };
        expect(pickSolution(base)).toBeNull();
        const s = pickSolution({
            notes: 'перестали поступать входящие запросы от фонда',
            materials,
            fullText,
            problem: true,
            similar: (m) => (m.key === 'kb:1#0:0' ? 0.9 : 0.2),
            simCut: 0.8,
        });
        expect(s?.key).toBe('kb:1#0:0');
    });
});

describe('план: решение из статьи и причины из графа', () => {
    const kase = (text) => readCase(text);

    it('шаги статьи — в плане с источником и ключом', () => {
        const solution = {
            key: 'kb:1#0:0',
            title: 'Не приходят входящие запросы',
            steps: ['Проверьте номер.', 'Запросите обновление.'],
            more: 3,
            old: true,
        };
        const list = caseChecklist(null, kase('не приходят запросы'), { solution });
        expect(list.map((x) => x.kind)).toEqual(['article', 'article']);
        expect(list[0].src).toMatch(/из статьи «Не приходят входящие запросы» \(статья помечена/);
        expect(list[1].more).toBe(3);
        expect(list[0].key).toBe('kb:1#0:0');
    });

    it('причина из той же статьи не повторяется', () => {
        const solution = { key: 'kb:1#0:0', title: 'X', steps: ['Проверьте номер.'], more: 0 };
        const causes = [
            {
                symptom: 'не приходят входящие запросы',
                actions: ['Перезапустите обмен с фондом.'],
                score: 1,
                why: ['слова симптома'],
                sources: [{ kind: 'kb', key: 'kb:1#0:3' }],
            },
        ];
        const list = caseChecklist(null, kase('не приходят входящие запросы'), {
            causes,
            solution,
        });
        expect(list.some((x) => x.kind === 'cause')).toBe(false);
    });

    it('объект симптома должен быть в заметках', () => {
        expect(
            causeObjectFits(
                'организацию клиента определить не удалось',
                'не удалось определить сертификат получателя',
            ),
        ).toBe(false);
        expect(
            causeObjectFits(
                'не удалось определить сертификат получателя',
                'ошибка: не удалось определить цифровой сертификат получателя',
            ),
        ).toBe(true);
        const causes = [
            {
                symptom: 'организацию клиента определить не удалось',
                actions: ['Привяжите обращение к карточке в учётной системе.'],
                score: 0.8,
                why: ['слова симптома'],
                sources: [{ kind: 'kb', key: 'kb:9#0:0' }],
            },
        ];
        const list = caseChecklist(null, kase('не удалось определить сертификат получателя'), {
            causes,
        });
        expect(list).toEqual([]);
    });

    it('связь только из переписок — при почти полном совпадении', () => {
        const cause = (score) => ({
            symptom: 'не уходит отчет в фонд',
            actions: ['Обновите статус в журнале обмена.'],
            score,
            why: ['слова симптома'],
            sources: [{ kind: 'chat', key: 'chat:1' }],
        });
        const notes = kase('не уходит отчет в фонд');
        expect(caseChecklist(null, notes, { causes: [cause(0.8)] })).toEqual([]);
        expect(caseChecklist(null, notes, { causes: [cause(0.95)] })).toHaveLength(1);
    });

    it('цитата-статус — не «текст ошибки»', () => {
        expect(quoteSpecific('отправлено в СФР')).toBe(false);
        expect(quoteSpecific('принят оператором')).toBe(false);
        expect(quoteSpecific('Страхователь с таким номером не найден')).toBe(true);
        expect(quoteSpecific('короткая')).toBe(false);
    });
});
