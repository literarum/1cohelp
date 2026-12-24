import { describe, it, expect } from 'vitest';
import { createQuizSession, answerQuestion, nextQuestion, isSessionDone, summarizeQuizSession, missedQuestions, shuffledIndices, currentQuestionIndex, saveQuizSession, restoreQuizSession, clearQuizSession, answeredInSaved } from './training-quiz-session.js';
import { normalizeQuizItem } from './training-user-curriculum.js';

const Q = [
    { question: 'A?', options: ['a1', 'a2', 'a3'], correctIndex: 0, explanation: 'потому что' },
    { question: 'B?', options: ['b1', 'b2'], correctIndex: 1 },
    { question: 'C?', options: ['c1', 'c2', 'c3', 'c4'], correctIndex: 2 },
];

/** Ответить на текущий вопрос: верно/неверно с заданной уверенностью. */
function reply(s, correct, conf) {
    const qi = currentQuestionIndex(s);
    const order = s.optionOrder[qi];
    const right = order.indexOf(s.questions[qi].correctIndex);
    const di = correct ? right : (right + 1) % order.length;
    const r = answerQuestion(s, di, conf);
    nextQuestion(s, 1000);
    return r;
}

describe('тренажёр теста', () => {
    it('перемешивание — перестановка без потерь', () => {
        let x = 0.37;
        const rng = () => ((x = (x * 9301 + 49297) % 233280 / 233280));
        const p = shuffledIndices(10, rng);
        expect([...p].sort((a, b) => a - b)).toEqual([...Array(10).keys()]);
    });

    it('всё верно и уверенно — 100%, пройден, повторов нет', () => {
        const s = createQuizSession(Q, { now: 0 });
        while (!isSessionDone(s)) reply(s, true, 'sure');
        const sum = summarizeQuizSession(s);
        expect(sum.score).toBe(1);
        expect(sum.passed).toBe(true);
        expect(s.queue.length).toBe(3);
        expect(sum.sureAccuracy).toBe(1);
    });

    it('ошибка возвращает вопрос в конец; оценка — по первой попытке', () => {
        const s = createQuizSession(Q, { shuffle: false, now: 0 });
        const r = reply(s, false, 'sure');
        expect(r.correct).toBe(false);
        expect(r.requeued).toBe(true);
        reply(s, true, 'sure');
        reply(s, true, 'unsure');
        expect(isSessionDone(s)).toBe(false); // впереди повтор первого вопроса
        reply(s, true, 'sure');
        expect(isSessionDone(s)).toBe(true);
        const sum = summarizeQuizSession(s);
        expect(sum.firstTry).toBe(2);
        expect(sum.confidentWrong).toEqual([0]);
        expect(sum.passed).toBe(false); // 2/3 < 80%
        expect(missedQuestions(s)[0].question).toBe('A?');
    });

    it('угаданный верный ответ не засчитывается как знание и повторяется один раз', () => {
        const s = createQuizSession([Q[1]], { shuffle: false, now: 0 });
        const r = reply(s, true, 'guess');
        expect(r.requeued).toBe(true);
        reply(s, true, 'guess');
        expect(isSessionDone(s)).toBe(true);
        const sum = summarizeQuizSession(s);
        expect(sum.firstTry).toBe(0);
        expect(sum.lucky).toEqual([0]);
    });

    it('вопрос возвращается не больше трёх раз', () => {
        const s = createQuizSession([Q[0]], { shuffle: false, now: 0 });
        let n = 0;
        while (!isSessionDone(s) && n < 10) {
            reply(s, false, 'unsure');
            n++;
        }
        expect(n).toBe(3);
    });

    it('пояснение к ответу сохраняется при нормализации, пустое — отбрасывается', () => {
        expect(normalizeQuizItem({ question: 'x', options: ['1', '2'], correctIndex: 1, explanation: '  так  ' }).explanation).toBe('так');
        expect('explanation' in normalizeQuizItem({ question: 'x', options: ['1', '2'], correctIndex: 1, explanation: '' })).toBe(false);
    });
});

describe('незаконченный тест', () => {
    it('продолжается с того же вопроса; изменённые вопросы и законченный тест — с начала', () => {
        localStorage.clear();
        const s = createQuizSession(Q);
        reply(s, true, 'sure');
        saveQuizSession('t', s);
        expect(answeredInSaved('t', Q)).toBe(1);
        const back = restoreQuizSession('t', Q);
        expect(currentQuestionIndex(back)).toBe(currentQuestionIndex(s));
        expect(back.optionOrder).toEqual(s.optionOrder);
        expect(restoreQuizSession('t', Q.slice(1))).toBeNull();
        clearQuizSession('t');
        expect(answeredInSaved('t', Q)).toBe(0);
    });
});
