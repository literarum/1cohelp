import { describe, expect, it } from 'vitest';
import { createQuizEditor } from './training-quiz-editor.js';

const Q = [
    { question: 'Цвет неба?', options: ['Синий', 'Красный'], correctIndex: 0, explanation: 'Рассеяние' },
    { question: 'Два плюс два?', options: ['3', '4', '5'], correctIndex: 1 },
];
const click = (root, label) =>
    [...root.querySelectorAll('button')]
        .find((b) => b.textContent === label || b.title === label)
        .click();

// Форма вопроса создаётся при раскрытии карточки.
const open = (root, i = 0) => root.querySelectorAll('.tqe-item summary')[i].click();

describe('редактор вопросов', () => {
    it('без правок возвращает те же вопросы, вместе с пояснениями', () => {
        expect(createQuizEditor(Q).read()).toEqual(Q);
    });

    it('пустой вариант отбрасывается, верный ответ не съезжает', () => {
        const { el, read } = createQuizEditor([Q[1]]);
        open(el);
        el.querySelectorAll('.tqe-option textarea')[0].value = ' ';
        expect(read()[0]).toMatchObject({ options: ['4', '5'], correctIndex: 0 });
    });

    it('удаление верного варианта переносит отметку, меньше двух оставить нельзя', () => {
        const { el, read } = createQuizEditor([Q[0]]);
        open(el);
        click(el, 'Ещё вариант');
        el.querySelectorAll('.tqe-option textarea')[2].value = 'Зелёный';
        click(el, 'Убрать вариант');
        expect(read()[0]).toMatchObject({ options: ['Красный', 'Зелёный'], correctIndex: 0 });
        click(el, 'Убрать вариант');
        expect(el.querySelectorAll('.tqe-option')).toHaveLength(2);
    });

    it('пустая заготовка не мешает, недописанный вопрос находится', () => {
        const e = createQuizEditor(Q);
        click(e.el, 'Добавить вопрос');
        expect(e.incomplete()).toBeNull();
        expect(e.read()).toHaveLength(2);
        e.el.querySelectorAll('.tqe-item')[2].querySelector('textarea').value = 'Только вопрос';
        expect(e.incomplete()).toBe(e.el.querySelectorAll('.tqe-item')[2]);
        open(e.el);
        click(e.el.querySelectorAll('.tqe-item')[0], 'Удалить вопрос');
        expect(e.el.querySelector('.tqe-number').textContent).toBe('1.');
    });

    it('формы строятся только при раскрытии; просмотр не считается правкой', () => {
        const e = createQuizEditor(Q);
        expect(e.el.querySelectorAll('textarea')).toHaveLength(0);
        open(e.el);
        expect(e.el.querySelectorAll('.tqe-option')).toHaveLength(2);
        expect(e.changed()).toBe(false);
        e.el.querySelector('.tqe-option textarea').value = 'Голубой';
        expect(e.changed()).toBe(true);
    });
});
