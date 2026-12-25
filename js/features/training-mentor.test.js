import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
    buildResult,
    decodeResults,
    encodeResult,
    gradeAnswer,
    normalizeQuestion,
    questionKey,
} from './training-quiz-core.js';
import { parseQuestions } from './training-quiz-parse.js';
import { fromAlgorithm, fromCodes, fromText } from './training-quiz-generate.js';
import {
    answerQuestion,
    createQuizSession,
    currentQuestionIndex,
    nextQuestion,
    openQuizSession,
    summarizeQuizSession,
} from './training-quiz-session.js';
import {
    buildKit,
    buildPrintPage,
    buildStandalonePage,
    parseTrainingFile,
} from './training-quiz-export.js';
import { createQuestionForm, questionProblem } from './training-quiz-editor.js';
import { createStudio } from './training-studio.js';
import {
    groupStudents,
    hardQuestions,
    openGaps,
    questionIndex,
    resultsCsv,
    reviewScore,
} from './training-journal.js';

const single = { question: 'Цвет неба?', options: ['Синий', 'Красный'], correctIndex: 0 };
const multi = {
    type: 'multi',
    question: 'Что тёплое?',
    options: ['Чай', 'Лёд', 'Печь'],
    correct: [0, 2],
};
const words = { type: 'text', question: 'Столица России?', answers: ['Москва'] };
const order = { type: 'order', question: 'По порядку', options: ['Один', 'Два', 'Три'] };
const match = {
    type: 'match',
    question: 'Пары',
    pairs: [
        ['кошка', 'мяу'],
        ['пёс', 'гав'],
    ],
};
const pack = (x = {}) => ({
    id: 'mentor-t1',
    title: 'Проба',
    instructionsHtml: '',
    questions: [single, multi],
    updatedAt: '2026-01-02T00:00:00.000Z',
    ...x,
});

describe('вопросы', () => {
    it('каждый тип проверяется по своим правилам', () => {
        expect(gradeAnswer(single, 0)).toBe(true);
        expect(gradeAnswer(multi, [2, 0])).toBe(true);
        expect(gradeAnswer(multi, [0])).toBe(false);
        expect(gradeAnswer(words, '  москва. ')).toBe(true);
        expect(gradeAnswer(words, 'Тверь')).toBe(false);
        expect(gradeAnswer(order, [0, 1, 2])).toBe(true);
        expect(gradeAnswer(order, [1, 0, 2])).toBe(false);
        expect(gradeAnswer(match, [0, 1])).toBe(true);
        expect(gradeAnswer(match, [1, 0])).toBe(false);
    });

    it('негодный вопрос не проходит, картинка берётся только встроенная', () => {
        expect(normalizeQuestion({ ...multi, correct: [] })).toBeNull();
        expect(normalizeQuestion({ ...single, correctIndex: -1 })).toBeNull();
        expect(
            normalizeQuestion({ ...single, image: 'https://example.org/x.png' }).image,
        ).toBeUndefined();
        expect(
            normalizeQuestion({ ...single, image: 'data:image/png;base64,AAAA' }).image,
        ).toBeTruthy();
    });
});

describe('вставка списком', () => {
    it('звёздочка, плюсы, строка ответа, пояснение', () => {
        const q = parseQuestions(
            '1. Код?\nа) 01 *\nб) 02\nПояснение: так надо\n\n2. Что нужно?\n+ Ключ\n+ Программа\n- Лампа\n\n3) Кто?\nа) Он\nб) Она\nОтвет: б\n\n4. Расшифруйте ЭП\nОтвет: электронная подпись',
        );
        expect(q).toHaveLength(4);
        expect(q[0]).toMatchObject({
            options: ['01', '02'],
            correctIndex: 0,
            explanation: 'так надо',
        });
        expect(q[1]).toMatchObject({ type: 'multi', correct: [0, 1] });
        expect(q[2].correctIndex).toBe(1);
        expect(q[3]).toMatchObject({ type: 'text', answers: ['электронная подпись'] });
    });

    it('без верного ответа вопрос остаётся недописанным, а не угадывается', () => {
        const [q] = parseQuestions('1. Код?\nа) 01\nб) 02');
        expect(questionProblem(q)).toBeTruthy();
    });

    it('таблица из Excel и GIFT', () => {
        expect(parseQuestions('Код?\t01\t02\t03\nИмя?\tАня\tОля')).toHaveLength(2);
        expect(parseQuestions('Код? {=01 ~02 ~03}')[0]).toMatchObject({ correctIndex: 0 });
    });
});

describe('вопросы из базы', () => {
    const half = () => 0.5;
    it('верный ответ всегда взят из источника', () => {
        const steps = ['Открыть отчёт', 'Подписать отчёт', 'Отправить отчёт', 'Дождаться ответа'];
        const qs = fromAlgorithm(
            { title: 'Отправка', steps: steps.map((title) => ({ title })) },
            half,
        );
        expect(qs[0].options).toEqual(steps);
        const after = qs.find((q) => q.question.includes('после шага «Подписать отчёт»'));
        expect(after.options[after.correctIndex]).toBe('Отправить отчёт');
        const codes = fromCodes(
            'Коды',
            [
                ['10', 'Запрос'],
                ['11', 'Ответ'],
                ['12', 'Отказ'],
                ['13', 'Квитанция'],
            ],
            half,
        );
        const q = codes.find((x) => x.question.includes('код 11'));
        expect(q.options[q.correctIndex]).toBe('Ответ');
        expect(codes.every((x) => normalizeQuestion(x))).toBe(true);
        expect(
            fromText('Срок', '<p>Ответ на требование отправляют в течение 5 рабочих дней.</p>')[0]
                .answers[0],
        ).toMatch(/^5/);
    });
});

/** Прохождение: ответы по очереди, один ответ — номер исходного варианта. */
function pass(p, answers) {
    const s = createQuizSession(p.questions, { exam: true });
    while (currentQuestionIndex(s) >= 0) {
        const qi = currentQuestionIndex(s);
        const a = answers[qi];
        answerQuestion(s, typeof a === 'number' ? s.optionOrder[qi].indexOf(a) : a, 'unsure');
        nextQuestion(s, s.startedAt + 60_000);
    }
    return { session: s, sum: summarizeQuizSession(s, 0.8) };
}

describe('код результата', () => {
    const p = pack();
    const run = pass(p, [1, [0, 2]]);
    const result = buildResult({ pack: p, ...run, student: 'Мария Тестовая' });

    it('читается из переписки: лишний текст и переносы строк не мешают', () => {
        const code = encodeResult(result).replace(/(.{40})/g, '$1\n');
        const { results, damaged } = decodeResults(`Мария, [12:30]\n${code}\nспасибо`);
        expect(damaged).toBe(0);
        expect(results).toEqual([result]);
        expect(results[0].score).toBe(50);
    });

    it('обрезанный или исправленный код отклоняется', () => {
        const code = encodeResult(result);
        expect(decodeResults(code.slice(0, -20))).toMatchObject({ results: [], damaged: 1 });
        const i = 30;
        const other = code[i] === 'A' ? 'B' : 'A';
        expect(decodeResults(code.slice(0, i) + other + code.slice(i + 1)).results).toEqual([]);
    });

    it('одна попытка — один номер, сколько раз её ни отправляй', () => {
        expect(buildResult({ pack: p, ...run, student: 'Мария' }).id).toBe(result.id);
    });
});

describe('выводы журнала', () => {
    const p = pack();
    const res = (n, student, ok, given) => ({
        id: `res-${n}`,
        packId: p.id,
        title: p.title,
        student,
        at: `2026-01-0${n}T10:00:00.000Z`,
        ms: 60000,
        score: ok ? 100 : 50,
        passed: ok,
        mode: 'exam',
        answers: [
            { q: questionKey(single), ok, given: given ?? 0 },
            { q: questionKey(multi), ok: true, given: [0, 2] },
        ],
    });
    const list = [
        res(3, 'мария  тестовая', true),
        res(2, 'Пётр', false, 1),
        res(1, 'Мария Тестовая', false, 1),
    ];

    it('трудный вопрос первым, с частой ошибкой; исправленная ошибка уходит', () => {
        const hard = hardQuestions(p, list);
        expect(hard[0]).toMatchObject({ q: single, asked: 3, often: { text: 'Красный', n: 2 } });
        const all = groupStudents({ results: list, reviews: [], students: [] });
        expect(all).toHaveLength(2);
        const index = questionIndex([p]);
        expect(openGaps(all.find((s) => s.results.length === 2).results, index)).toEqual([]);
        expect(openGaps(all.find((s) => s.name === 'Пётр').results, index)[0].said).toBe('Красный');
    });

    it('оценка без «не применимо»; формула из имени в Excel не выполнится', () => {
        expect(reviewScore({ scores: [{ value: 2 }, { value: 1 }, { value: null }] })).toBe(75);
        expect(resultsCsv([{ ...list[1], student: '=1+1' }])).toContain(`"'=1+1"`);
    });
});

describe('выдача', () => {
    const read = async (path) => readFileSync(path, 'utf8');
    const file = {
        id: 'file-abcd',
        name: 'Памятка.txt',
        type: 'text/plain',
        size: 1,
        base64: 'QQ==',
    };

    it('комплект: тесты, сообщение и файлы; черновик и пометки наставника не уходят', () => {
        const kit = buildKit({
            title: 'Неделя',
            message: 'К пятнице',
            packs: [pack({ draft: [single, { question: 'Секрет' }], received: true })],
            files: [file],
        });
        expect(kit).not.toContain('Секрет');
        const back = parseTrainingFile(kit);
        expect(back).toMatchObject({ ok: true, title: 'Неделя', message: 'К пятнице' });
        expect(back.packs[0].questions).toHaveLength(2);
        expect(back.files).toHaveLength(1);
        expect(parseTrainingFile('{"a":1}').ok).toBe(false);
    });

    it('страница: внешних адресов нет, текст не ломает разметку, приложение её тоже читает', async () => {
        const page = await buildStandalonePage(
            pack({ title: 'Про </script><img src=x>' }),
            [file],
            read,
        );
        expect(page).not.toMatch(/<script[^>]+src=|<link|^import |^export /m);
        expect(page.match(/<\/script>/g)).toHaveLength(3);
        expect(page).not.toContain('<img src=x>');
        expect(page).not.toContain('Синий');
        expect(parseTrainingFile(page).packs[0].questions).toHaveLength(2);
    });

    it('печать: ключ только на отдельной странице', () => {
        const [sheet, key] = buildPrintPage(pack({ questions: [words, order] })).split(
            'class="key"',
        );
        expect(sheet).not.toContain('Москва');
        expect(sheet.indexOf('Два')).toBeLessThan(sheet.indexOf('Один'));
        expect(key).toContain('Москва');
    });
});

describe('форма вопроса и конструктор', () => {
    const type = (el, value) => {
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
    };

    it('форма отдаёт вопрос любого типа без потерь', () => {
        for (const q of [single, multi, words, order, match])
            expect(normalizeQuestion(createQuestionForm(q).read())).toEqual(normalizeQuestion(q));
    });

    it('при смене типа варианты остаются', () => {
        const form = createQuestionForm(single);
        const select = form.el.querySelector('select');
        select.value = 'multi';
        select.dispatchEvent(new Event('change'));
        expect(form.read()).toMatchObject({ type: 'multi', options: single.options, correct: [0] });
    });

    it('недописанное сохраняется черновиком и ученику не попадает', async () => {
        const save = vi.fn(async () => {});
        const studio = createStudio(
            { id: 'mentor-s1', title: 'Проба', questions: [single], updatedAt: 'x' },
            { save, notify: vi.fn() },
        );
        document.body.append(studio.el);
        [...studio.el.querySelectorAll('button')]
            .find((b) => b.textContent === 'Новый вопрос')
            .click();
        type(studio.el.querySelector('.tst-editor textarea'), 'Без вариантов');
        await studio.flush();
        const saved = save.mock.calls.at(-1)[0];
        expect(saved.questions).toHaveLength(1);
        expect(saved.draft.map((q) => q.question)).toEqual(['Цвет неба?', 'Без вариантов']);
        // порядок: Alt+↑ поднимает вопрос
        studio.el
            .querySelectorAll('.tst-pick')[1]
            .dispatchEvent(
                new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }),
            );
        await studio.flush();
        expect(save.mock.calls.at(-1)[0].draft[0].question).toBe('Без вариантов');
        studio.el.remove();
    });
});

describe('зачёт', () => {
    beforeAll(() => {
        window.matchMedia ||= () => ({
            matches: false,
            addEventListener() {},
            removeEventListener() {},
        });
    });
    it('ответ не раскрывается, последняя попытка не даёт пройти заново', () => {
        let used = 0;
        const q = openQuizSession({
            title: 'Зачёт',
            questions: [single],
            rules: {
                mode: 'exam',
                threshold: 80,
                minutes: 0,
                take: 0,
                shuffle: false,
                attempts: 1,
                showAnswers: false,
            },
            noRestart: () => used >= 1,
            onFinish: () => {
                used += 1;
            },
        });
        const box = document.querySelector('.tq-modal');
        box.querySelectorAll('.tq-opt')[1].click();
        box.querySelector('.tq-btn--primary')?.click();
        expect(box.querySelector('.tq-summary')).toBeTruthy();
        expect(box.textContent).not.toContain('Синий');
        expect(box.querySelector('[data-tq="restart"]')).toBeNull();
        q.close();
    });
});
