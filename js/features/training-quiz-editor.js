/**
 * Редактор вопросов: один и тот же для шага модуля и для теста наставника.
 * Вопросы свёрнуты в список; раскрытый — поле вопроса, варианты с отметкой верного и пояснение.
 */

import { h, icon } from '../ui/kit/dom.js';
import { button } from '../ui/kit/rows.js';
import { plainQuestion } from './training-quiz-session.js';
import { normalizeQuizItem } from './training-user-curriculum.js';

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 12;
let seq = 0;

function area(value, placeholder, label, maxLength = 2000) {
    const el = h('textarea', {
        class: 'tqe-field',
        rows: '1',
        maxlength: String(maxLength),
        placeholder,
        'aria-label': label,
    });
    el.value = value || '';
    return el;
}

const iconButton = (ic, label, onClick) => {
    const b = h(
        'button',
        { type: 'button', class: 'training-icon', 'aria-label': label, title: label },
        icon(`fas ${ic}`),
    );
    b.addEventListener('click', onClick);
    return b;
};

/**
 * @param {Array<{ question: string, options: string[], correctIndex: number, explanation?: string }>} items
 * @returns {{ el: HTMLElement, read: () => object[], incomplete: () => HTMLElement | null }}
 */
export function createQuizEditor(items = []) {
    const list = h('ol', { class: 'tqe-list' });
    const add = button('Добавить вопрос', () => {
        const q = question({ question: '', options: ['', '', ''], correctIndex: 0 }, true);
        list.append(q);
        renumber();
        q.querySelector('textarea').focus();
    });
    const el = h('div', { class: 'tqe' }, list, add);

    const renumber = () =>
        [...list.children].forEach((li, i) => {
            li.querySelector('.tqe-number').textContent = `${i + 1}.`;
        });

    function question(item, open = false) {
        const name = `tqe-${++seq}`;
        const q = area(item.question, 'Текст вопроса', 'Вопрос');
        const note = area(
            item.explanation,
            'Почему ответ верный — видно сразу после ответа (необязательно)',
            'Пояснение',
        );
        const heading = h('span', { class: 'tqe-title' });
        const options = h('div', { class: 'tqe-options', role: 'radiogroup', 'aria-label': 'Варианты' });
        const syncTitle = () => {
            heading.textContent = plainQuestion(q.value).trim() || 'Новый вопрос';
        };
        q.addEventListener('input', syncTitle);
        syncTitle();

        const option = (value, right) => {
            const radio = h('input', { type: 'radio', name, 'aria-label': 'Верный ответ' });
            radio.checked = right;
            const line = h('div', { class: 'tqe-option' }, radio, area(value, 'Вариант ответа', 'Вариант ответа', 1000));
            line.append(
                iconButton('fa-xmark', 'Убрать вариант', () => {
                    if (options.children.length <= MIN_OPTIONS) return;
                    const was = radio.checked;
                    line.remove();
                    if (was) options.querySelector('input').checked = true;
                    sync();
                }),
            );
            return line;
        };
        const more = button('Ещё вариант', () => {
            const line = option('', false);
            options.append(line);
            sync();
            line.querySelector('textarea').focus();
        });
        const sync = () => {
            more.disabled = options.children.length >= MAX_OPTIONS;
            options.classList.toggle('is-min', options.children.length <= MIN_OPTIONS);
        };
        const values = [...(item.options || [])];
        while (values.length < MIN_OPTIONS) values.push('');
        const right = Math.max(0, Math.min(values.length - 1, item.correctIndex || 0));
        options.append(...values.map((v, i) => option(v, i === right)));
        sync();

        const li = h(
            'li',
            { class: 'tqe-item' },
            h(
                'details',
                open ? { open: true } : null,
                h(
                    'summary',
                    null,
                    h('span', { class: 'tqe-number' }),
                    heading,
                    icon('fas fa-chevron-right nvl-chevron'),
                ),
                h(
                    'div',
                    { class: 'tqe-body' },
                    q,
                    h('p', { class: 'tqe-hint' }, 'Отметьте верный вариант'),
                    options,
                    more,
                    note,
                    button('Удалить вопрос', () => {
                        li.remove();
                        renumber();
                    }, { kind: 'danger' }),
                ),
            ),
        );
        li.readQuestion = () => {
            const lines = [...options.children].map((x) => ({
                text: x.querySelector('textarea').value.replace(/\s+/g, ' ').trim(),
                right: x.querySelector('input').checked,
            }));
            // Пустые варианты отбрасываются: номер верного считается уже без них.
            const filled = lines.filter((x) => x.text);
            const correct = filled.findIndex((x) => x.right);
            return {
                question: q.value.trim(),
                options: filled.map((x) => x.text),
                correctIndex: correct,
                explanation: note.value.trim(),
            };
        };
        return li;
    }

    list.append(...items.map((x) => question(x, !x.question)));
    renumber();

    const blank = (q) => !q.question && !q.options.length && !q.explanation;
    return {
        el,
        /** Готовые вопросы; совсем пустые заготовки пропускаются. */
        read: () =>
            [...list.children]
                .map((li) => li.readQuestion())
                .filter((q) => !blank(q))
                .map(normalizeQuizItem)
                .filter(Boolean),
        /** Первый недописанный вопрос (раскрывается) или null. */
        incomplete: () => {
            const li = [...list.children].find((x) => {
                const q = x.readQuestion();
                return !blank(q) && (!q.question || q.options.length < MIN_OPTIONS || q.correctIndex < 0);
            });
            if (li) li.querySelector('details').open = true;
            return li || null;
        },
    };
}
