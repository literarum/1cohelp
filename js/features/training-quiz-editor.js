/**
 * Поля вопроса любого типа и список вопросов для шага модуля.
 * Одна и та же форма стоит в конструкторе тестов (training-studio.js) и в редакторе модуля.
 */

import { h, icon } from '../ui/kit/dom.js';
import { button, filePicker } from '../ui/kit/rows.js';
import { readAsDataUrl } from '../services/files.js';
import { plainQuestion } from './training-quiz-session.js';
import { normalizeQuestion, QUESTION_TYPES, typeOf } from './training-quiz-core.js';

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 12;
const IMAGE_SIDE = 1400;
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

export const iconButton = (ic, label, onClick) => {
    const b = h(
        'button',
        { type: 'button', class: 'training-icon', 'aria-label': label, title: label },
        icon(`fas ${ic}`),
    );
    b.addEventListener('click', onClick);
    return b;
};

const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim();
const filledPairs = (q) => (q.pairs || []).filter(([a, b]) => a && b);

/** Чего не хватает вопросу; null — готов. */
export function questionProblem(q) {
    if (!q?.question) return 'Напишите вопрос';
    const type = typeOf(q);
    const n = (q.options || []).length;
    if (type === 'text') return q.answers?.length ? null : 'Напишите верный ответ';
    if (type === 'match') return filledPairs(q).length >= 2 ? null : 'Нужно хотя бы две пары';
    if (n < MIN_OPTIONS)
        return type === 'order' ? 'Нужно хотя бы два пункта' : 'Нужно хотя бы два варианта';
    if (type === 'multi') return q.correct?.length ? null : 'Отметьте верные варианты';
    if (type === 'single') return q.correctIndex >= 0 ? null : 'Отметьте верный вариант';
    return null;
}

/** Картинка до разумного размера: снимок экрана не должен весить мегабайты. */
export async function shrinkImage(blob) {
    if (!/^image\/(png|jpe?g|webp|gif)$/.test(blob.type)) throw new Error('Подойдёт PNG, JPEG, WebP или GIF');
    const bitmap = await createImageBitmap(blob);
    const k = Math.min(1, IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
    if (k === 1 && blob.size < 300_000) return readAsDataUrl(blob);
    const canvas = h('canvas');
    canvas.width = Math.round(bitmap.width * k);
    canvas.height = Math.round(bitmap.height * k);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    // Safari не умеет сохранять в WebP и молча отдаёт PNG — тогда берём JPEG.
    const webp = canvas.toDataURL('image/webp', 0.85);
    return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', 0.85);
}

/**
 * @param {object} item вопрос (можно недописанный)
 * @param {{ onChange?: () => void, onError?: (message: string) => void }} [opts]
 * @returns {{ el: HTMLElement, read: () => object, focus: () => void }} read отдаёт вопрос как есть,
 *          даже недописанный: чего не хватает, скажет questionProblem
 */
export function createQuestionForm(item, { onChange = () => {}, onError = () => {} } = {}) {
    const name = `tqe-${++seq}`;
    let type = typeOf(item);
    let image = item.image || '';
    const question = area(item.question, 'Текст вопроса', 'Вопрос');
    const note = area(
        item.explanation,
        'Почему ответ верный — видно сразу после ответа (необязательно)',
        'Пояснение',
    );
    const body = h('div', { class: 'tqe-answers' });
    const picture = h('div', { class: 'tqe-picture' });

    const typeEl = h('select', { class: 'training-select', 'aria-label': 'Тип вопроса' }, [
        ...Object.entries(QUESTION_TYPES).map(([value, label]) => h('option', { value }, label)),
        h('option', { value: 'bool' }, 'Верно или неверно'),
    ]);
    typeEl.value = type;

    /** Строка списка: поле, удаление, Enter — следующая строка, вставка списка — сразу все строки. */
    function lineList({ values, placeholder, label, mark, min, addLabel, removeLabel }) {
        const list = h('div', { class: 'tqe-options', ...(mark ? { role: mark.role, 'aria-label': 'Варианты' } : {}) });
        const more = button(addLabel, () => {
            list.append(make('', false));
            sync();
            list.lastElementChild.querySelector('textarea').focus();
            onChange();
        });
        const sync = () => {
            more.disabled = list.children.length >= MAX_OPTIONS;
            list.classList.toggle('is-min', list.children.length <= min);
        };
        function make(value, right) {
            const field = area(value, placeholder, label, 1000);
            const box = mark ? h('input', { type: mark.type, name, 'aria-label': mark.label }) : null;
            if (box) box.checked = right;
            const row = h('div', { class: 'tqe-option' }, box, field);
            field.addEventListener('keydown', (e) => {
                if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey || e.isComposing) return;
                e.preventDefault();
                const next = row.nextElementSibling;
                if (next) next.querySelector('textarea').focus();
                else if (!more.disabled && field.value.trim()) more.click();
            });
            field.addEventListener('paste', (e) => {
                const parts = (e.clipboardData?.getData('text') || '').split(/\r?\n/).map(oneLine).filter(Boolean);
                if (parts.length < 2 || field.value.trim()) return;
                e.preventDefault();
                field.value = parts.shift();
                let at = row;
                for (const p of parts) {
                    const free = at.nextElementSibling;
                    if (free && !free.querySelector('textarea').value.trim()) {
                        free.querySelector('textarea').value = p;
                        at = free;
                    } else if (list.children.length < MAX_OPTIONS) {
                        const fresh = make(p, false);
                        at.after(fresh);
                        at = fresh;
                    }
                }
                sync();
                onChange();
            });
            row.append(
                iconButton('fa-xmark', removeLabel, () => {
                    if (list.children.length <= min) return;
                    const was = mark?.type === 'radio' && box.checked;
                    row.remove();
                    if (was) list.querySelector('input').checked = true;
                    sync();
                    onChange();
                }),
            );
            return row;
        }
        list.append(...values.map(([v, right]) => make(v, right)));
        sync();
        return {
            nodes: [list, more],
            read: () =>
                [...list.children]
                    .map((r) => ({
                        text: oneLine(r.querySelector('textarea').value),
                        right: !!r.querySelector('input')?.checked,
                    }))
                    .filter((x) => x.text),
        };
    }

    const pad = (list, n) => [...list, ...Array(Math.max(0, n - list.length)).fill('')];
    let answers = null;

    function drawAnswers(q) {
        const hint = (t) => h('p', { class: 'tqe-hint' }, t);
        const filled = (q.options || []).filter(Boolean);
        const options = filled.length ? pad(q.options, MIN_OPTIONS) : ['', '', ''];
        if (type === 'single' || type === 'multi') {
            const right = new Set(type === 'multi' ? q.correct || [] : [q.correctIndex]);
            const lines = lineList({
                values: options.map((v, i) => [v, right.has(i)]),
                placeholder: 'Вариант ответа',
                label: 'Вариант ответа',
                mark:
                    type === 'single'
                        ? { type: 'radio', role: 'radiogroup', label: 'Верный ответ' }
                        : { type: 'checkbox', role: 'group', label: 'Верный ответ' },
                min: MIN_OPTIONS,
                addLabel: 'Ещё вариант',
                removeLabel: 'Убрать вариант',
            });
            body.replaceChildren(
                hint(type === 'single' ? 'Отметьте верный вариант' : 'Отметьте все верные варианты'),
                ...lines.nodes,
            );
            answers = () => {
                // Пустые варианты отбрасываются: номер верного считается уже без них.
                const x = lines.read();
                const marked = x.map((o, i) => (o.right ? i : -1)).filter((i) => i >= 0);
                return {
                    options: x.map((o) => o.text),
                    ...(type === 'single' ? { correctIndex: marked[0] ?? -1 } : { correct: marked }),
                };
            };
        } else if (type === 'text' || type === 'order') {
            const order = type === 'order';
            const lines = lineList({
                values: (order ? options : pad(q.answers || [], 1)).map((v) => [v, false]),
                placeholder: order ? 'Пункт' : 'Верный ответ',
                label: order ? 'Пункт' : 'Верный ответ',
                min: order ? MIN_OPTIONS : 1,
                addLabel: order ? 'Ещё пункт' : 'Ещё одна верная запись',
                removeLabel: order ? 'Убрать пункт' : 'Убрать ответ',
            });
            body.replaceChildren(
                hint(
                    order
                        ? 'Запишите пункты в верном порядке — ученик увидит их вперемешку'
                        : 'Ученик пишет ответ сам. Добавьте все записи, которые считаются верными: «ЭЦП», «ЭП»',
                ),
                ...lines.nodes,
            );
            answers = () => ({ [order ? 'options' : 'answers']: lines.read().map((x) => x.text) });
        } else {
            const list = h('div', { class: 'tqe-options' });
            const more = button('Ещё пара', () => {
                list.append(pair(['', '']));
                list.lastElementChild.querySelector('textarea').focus();
                more.disabled = list.children.length >= MAX_OPTIONS;
                onChange();
            });
            const pair = ([a, b]) => {
                const row = h(
                    'div',
                    { class: 'tqe-option tqe-pair' },
                    area(a, 'Что', 'Левая часть пары', 1000),
                    area(b, 'Чему соответствует', 'Правая часть пары', 1000),
                );
                row.append(
                    iconButton('fa-xmark', 'Убрать пару', () => {
                        if (list.children.length <= MIN_OPTIONS) return;
                        row.remove();
                        more.disabled = false;
                        onChange();
                    }),
                );
                return row;
            };
            const pairs = [...(q.pairs || [])];
            while (pairs.length < 3) pairs.push(['', '']);
            list.append(...pairs.map(pair));
            body.replaceChildren(hint('Правые части ученик увидит вперемешку'), list, more);
            answers = () => ({
                pairs: [...list.children]
                    .map((r) => [...r.querySelectorAll('textarea')].map((t) => oneLine(t.value)))
                    .filter(([a, b]) => a || b),
            });
        }
    }

    typeEl.addEventListener('change', () => {
        const before = answers();
        // Варианты, пункты и ответы переходят в новый тип: набранное не пропадает.
        const words = before.options || before.answers || (before.pairs || []).map((p) => p[0]);
        const right = before.correct || (before.correctIndex >= 0 ? [before.correctIndex] : []);
        if (typeEl.value === 'bool') {
            type = 'single';
            typeEl.value = 'single';
            drawAnswers({ options: ['Верно', 'Неверно'], correctIndex: -1 });
        } else {
            type = typeEl.value;
            drawAnswers({
                options: words,
                correctIndex: right[0] ?? -1,
                correct: right,
                answers: right.length ? right.map((i) => words[i]) : words.slice(0, 1),
                pairs: words.map((w) => [w, '']),
            });
        }
        onChange();
    });

    async function setImage(blob) {
        try {
            image = await shrinkImage(blob);
            drawPicture();
            onChange();
        } catch (e) {
            onError(e?.message || 'Не удалось добавить картинку');
        }
    }
    function drawPicture() {
        picture.replaceChildren(
            ...(image
                ? [
                      h('img', { src: image, alt: 'Картинка к вопросу' }),
                      iconButton('fa-xmark', 'Убрать картинку', () => {
                          image = '';
                          drawPicture();
                          onChange();
                      }),
                  ]
                : []),
        );
        picture.hidden = !image;
    }
    question.addEventListener('paste', (e) => {
        const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
        if (!file) return;
        e.preventDefault();
        void setImage(file);
    });

    drawAnswers(item);
    drawPicture();
    const el = h(
        'div',
        { class: 'tqe-form' },
        h(
            'div',
            { class: 'tqe-top' },
            typeEl,
            filePicker({
                id: `${name}-image`,
                label: 'Картинка',
                accept: 'image/png,image/jpeg,image/webp,image/gif',
                multiple: false,
                onFiles: ([f]) => void setImage(f),
            }),
        ),
        question,
        picture,
        body,
        note,
    );
    el.addEventListener('input', () => onChange());
    el.addEventListener('drop', (e) => {
        const file = [...(e.dataTransfer?.files || [])].find((f) => f.type.startsWith('image/'));
        if (!file) return;
        e.preventDefault();
        void setImage(file);
    });

    return {
        el,
        question,
        focus: () => question.focus(),
        read: () => ({
            ...(item.id ? { id: item.id } : {}),
            question: question.value.trim(),
            ...(type === 'single' ? {} : { type }),
            ...answers(),
            ...(note.value.trim() ? { explanation: note.value.trim() } : {}),
            ...(image ? { image } : {}),
        }),
    };
}

const isBlank = (q) =>
    !q.question &&
    !q.explanation &&
    !q.image &&
    !(q.options || q.answers || q.pairs || []).length;

/**
 * Список вопросов шага модуля.
 * @param {object[]} items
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
        const heading = h('span', { class: 'tqe-title' });
        const form = createQuestionForm(item, { onChange: () => syncTitle() });
        const syncTitle = () => {
            heading.textContent = plainQuestion(form.question.value).trim() || 'Новый вопрос';
        };
        syncTitle();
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
                    form.el,
                    button(
                        'Удалить вопрос',
                        () => {
                            li.remove();
                            renumber();
                        },
                        { kind: 'danger' },
                    ),
                ),
            ),
        );
        li.readQuestion = form.read;
        return li;
    }

    list.append(...items.map((x) => question(x, !x.question)));
    renumber();

    return {
        el,
        /** Готовые вопросы; совсем пустые заготовки пропускаются. */
        read: () =>
            [...list.children]
                .map((li) => li.readQuestion())
                .filter((q) => !isBlank(q))
                .map(normalizeQuestion)
                .filter(Boolean),
        /** Первый недописанный вопрос (раскрывается) или null. */
        incomplete: () => {
            const li = [...list.children].find((x) => {
                const q = x.readQuestion();
                return !isBlank(q) && questionProblem(q);
            });
            if (li) li.querySelector('details').open = true;
            return li || null;
        },
    };
}
