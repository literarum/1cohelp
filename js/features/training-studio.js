/**
 * Конструктор теста: слева список вопросов, справа выбранный вопрос. Кнопки «Сохранить» нет —
 * всё записывается само, недописанные вопросы тоже (ученику они не попадают).
 */

import { h, icon } from '../ui/kit/dom.js';
import { backLink, button, group, row, segmented, toggle } from '../ui/kit/rows.js';
import { pluralRu } from '../utils/plural.js';
import {
    normalizeQuestion,
    normalizeRules,
    questionKey,
    QUESTION_TYPES,
    typeOf,
} from './training-quiz-core.js';
import { createQuestionForm, iconButton, questionProblem } from './training-quiz-editor.js';
import { plainQuestion } from './training-quiz-session.js';
import { mountTrainingRichEditor } from './training-rich-editor.js';

const SAVE_MS = 600;
const PAGES = [
    ['questions', 'Вопросы'],
    ['task', 'Задание'],
    ['rules', 'Правила'],
];
const TYPE_ICON = {
    single: 'fa-circle-dot',
    multi: 'fa-square-check',
    text: 'fa-pen',
    order: 'fa-arrow-down-1-9',
    match: 'fa-right-left',
};
const newId = () => `q-${crypto.randomUUID().slice(0, 13)}`;
/** У вопроса из прежнего теста id — отпечаток текста: по нему узнаются уже присланные результаты. */
const oldId = (q) => (q.question && questionKey(q).length >= 4 ? questionKey(q) : newId());
const blank = () => ({ id: newId(), question: '', options: ['', '', ''], correctIndex: -1 });
const isEmpty = (q) =>
    !q.question &&
    !q.image &&
    !(q.options || q.answers || q.pairs || []).some((x) => (Array.isArray(x) ? x[0] : x));

/**
 * @param {object} pack новый ({ id }) или сохранённый тест
 * @param {{
 *   save: (pack: object) => Promise<void>,
 *   back: () => void,
 *   preview: (pack: object) => void,
 *   send: (pack: object) => void,
 *   pasteQuestions: () => Promise<object[] | null>,
 *   pickQuestions: (packId: string) => Promise<object[] | null>,
 *   pickMaterials: (ids: string[]) => Promise<{ id: string, name: string }[] | null>,
 *   notify: (text: string, tone?: string) => void,
 * }} act
 */
export function createStudio(pack, act) {
    const source = pack.draft?.length
        ? pack.draft
        : pack.questions?.length
          ? pack.questions
          : [blank()];
    const questions = source.map((q) => ({ ...q, id: q.id || oldId(q) }));
    let rules = normalizeRules(pack.rules);
    let materials = [...(pack.materials || [])];
    let page = 'questions';
    let at = 0;
    let form = null;
    let removed = null;
    let timer = 0;
    let dirty = false;
    let saving = Promise.resolve();

    const title = h('input', {
        type: 'text',
        class: 'tst-title',
        maxlength: '500',
        placeholder: 'Название теста',
        'aria-label': 'Название теста',
        value: pack.title || '',
    });
    const subtitle = h('input', {
        type: 'text',
        class: 'tqe-field',
        maxlength: '500',
        placeholder: 'Например: неделя 1, для новичков',
        'aria-label': 'Пояснение к названию',
        value: pack.subtitle || '',
    });
    const status = h('p', { class: 'tst-status', role: 'status' });
    const list = h('ol', { class: 'tst-list', 'aria-label': 'Вопросы теста' });
    const editor = h('section', { class: 'tst-editor' });
    const listNote = h('div', { class: 'tst-undo', hidden: true });
    const body = h('div', { class: 'tst-body' });

    let rich = null;
    let richHost = null;
    const taskHtml = () => (rich ? rich.getHtml() : pack.instructionsHtml || '');

    const ready = () => questions.filter((q) => !questionProblem(q));
    function read() {
        if (form && questions[at]) questions[at] = form.read();
        const good = ready().map(normalizeQuestion).filter(Boolean);
        const unfinished = good.length !== questions.length;
        return {
            ...pack,
            title: title.value.trim() || 'Новый тест',
            subtitle: subtitle.value.trim() || undefined,
            instructionsHtml: taskHtml(),
            questions: good,
            rules,
            materials,
            draft: unfinished ? (questions.length ? questions : [{ question: '' }]) : undefined,
        };
    }

    const worthSaving = (p) =>
        !!pack.updatedAt ||
        !!title.value.trim() ||
        p.questions.length > 0 ||
        questions.some((q) => !isEmpty(q));

    function showStatus(text = '') {
        const n = ready().length;
        const left = questions.filter((q) => questionProblem(q) && !isEmpty(q)).length;
        status.textContent = [
            `Готово: ${n} ${pluralRu(n, ['вопрос', 'вопроса', 'вопросов'])}`,
            left ? `не дописано: ${left}` : '',
            text,
        ]
            .filter(Boolean)
            .join(' · ');
        for (const b of [previewButton, sendButton]) b.disabled = !n;
    }

    function changed() {
        dirty = true;
        read();
        refreshItem(at);
        showStatus('сохраняю…');
        clearTimeout(timer);
        timer = setTimeout(() => void flush(), SAVE_MS);
    }

    /** Записать всё набранное сейчас же: уход со страницы, проверка, отправка. */
    async function flush() {
        clearTimeout(timer);
        const p = read();
        if (!dirty || !worthSaving(p)) return p;
        dirty = false;
        saving = saving.then(() => act.save(p));
        try {
            await saving;
            pack.updatedAt ||= new Date().toISOString();
            if (!dirty) showStatus('сохранено');
        } catch {
            saving = Promise.resolve();
            dirty = true;
            showStatus('не сохранено — проверьте место на диске');
        }
        return p;
    }

    // ─── Список вопросов ────────────────────────────────────────────────────
    function item(q, i) {
        const problem = questionProblem(q);
        const li = h(
            'li',
            { class: ['tst-item', i === at && 'is-active'], draggable: 'true' },
            h(
                'button',
                {
                    type: 'button',
                    class: 'tst-pick',
                    'aria-current': i === at ? 'true' : null,
                    title: `${QUESTION_TYPES[typeOf(q)]}. Alt и стрелки — переставить`,
                },
                h('span', { class: 'tst-n' }, String(i + 1)),
                h(
                    'span',
                    { class: 'tst-text' },
                    plainQuestion(q.question) || 'Новый вопрос',
                    problem && !isEmpty(q) ? h('small', null, problem) : null,
                ),
                icon(`fas ${TYPE_ICON[typeOf(q)]} tst-type`),
            ),
        );
        li.dataset.i = String(i);
        return li;
    }
    const refreshItem = (i) => questions[i] && list.children[i]?.replaceWith(item(questions[i], i));
    const drawList = () => list.replaceChildren(...questions.map(item));

    function open(i, focus = true) {
        read();
        at = Math.max(0, Math.min(questions.length - 1, i));
        drawList();
        drawEditor();
        showStatus();
        list.children[at]?.scrollIntoView({ block: 'nearest' });
        if (focus) form?.focus();
    }

    function insert(items, where = questions.length) {
        read();
        form = null;
        // Нетронутая заготовка нового теста уступает место добавленным вопросам.
        if (questions.length === 1 && isEmpty(questions[0])) {
            questions.length = 0;
            where = 0;
        }
        // Свой id вопроса сохраняется: результаты разных тестов по нему складываются.
        const taken = new Set(questions.map((q) => q.id));
        for (const q of items) {
            const id = q.id && !taken.has(q.id) ? q.id : newId();
            taken.add(id);
            questions.splice(where + items.indexOf(q), 0, { ...q, id });
        }
        at = where;
        drawList();
        drawEditor();
        changed();
    }

    function move(from, to) {
        if (to < 0 || to >= questions.length || from === to) return;
        read();
        form = null;
        questions.splice(to, 0, ...questions.splice(from, 1));
        at = to;
        drawList();
        drawEditor();
        changed();
    }

    function remove(i) {
        read();
        form = null;
        removed = { q: questions[i], i };
        questions.splice(i, 1);
        if (!questions.length) questions.push(blank());
        at = Math.min(i, questions.length - 1);
        drawList();
        drawEditor();
        changed();
        listNote.hidden = isEmpty(removed.q);
        listNote.replaceChildren(
            'Вопрос удалён',
            button('Вернуть', () => {
                listNote.hidden = true;
                insert([removed.q], removed.i);
            }),
        );
    }

    list.addEventListener('click', (e) => {
        const li = e.target.closest('[data-i]');
        if (li) open(Number(li.dataset.i));
    });
    list.addEventListener('keydown', (e) => {
        const li = e.target.closest('[data-i]');
        const by = { ArrowUp: -1, ArrowDown: 1 }[e.key];
        if (!li || !by) return;
        e.preventDefault();
        const i = Number(li.dataset.i);
        if (e.altKey) move(i, i + by);
        else open(i + by, false);
        list.children[at]?.querySelector('button').focus();
    });
    let dragged = -1;
    const mark = (li) => {
        for (const x of list.children) x.classList.toggle('is-over', x === li);
    };
    list.addEventListener('dragstart', (e) => {
        dragged = Number(e.target.closest('[data-i]')?.dataset.i ?? -1);
        e.dataTransfer?.setData('text/plain', String(dragged));
    });
    list.addEventListener('dragover', (e) => {
        if (dragged < 0) return;
        e.preventDefault();
        mark(e.target.closest('[data-i]'));
    });
    list.addEventListener('drop', (e) => {
        e.preventDefault();
        const li = e.target.closest('[data-i]');
        if (dragged >= 0 && li) move(dragged, Number(li.dataset.i));
        dragged = -1;
    });
    list.addEventListener('dragend', () => {
        dragged = -1;
        mark(null);
    });

    function drawEditor() {
        form = createQuestionForm(questions[at], {
            onChange: changed,
            onError: (m) => act.notify(m, 'error'),
        });
        editor.replaceChildren(
            h(
                'div',
                { class: 'tst-editor-head' },
                h('h4', null, `Вопрос ${at + 1} из ${questions.length}`),
                iconButton('fa-arrow-up', 'Выше', () => move(at, at - 1)),
                iconButton('fa-arrow-down', 'Ниже', () => move(at, at + 1)),
                iconButton('fa-clone', 'Копия вопроса', () => {
                    read();
                    insert([structuredClone(questions[at])], at + 1);
                }),
                iconButton('fa-trash-alt', 'Удалить вопрос', () => remove(at)),
            ),
            form.el,
        );
    }

    // ─── Страницы ───────────────────────────────────────────────────────────
    const addFrom = (get) => async () => {
        const items = await get();
        if (!items?.length) return;
        insert(items);
        act.notify(`Добавлено вопросов: ${items.length}`, 'success');
    };
    const questionsPage = h(
        'div',
        { class: 'tst-grid' },
        h(
            'aside',
            { class: 'tst-side' },
            list,
            listNote,
            h(
                'div',
                { class: 'tst-add' },
                button('Новый вопрос', () => insert([blank()]), { kind: 'primary' }),
                button('Вставить списком', addFrom(act.pasteQuestions)),
                button(
                    'Подобрать готовые',
                    addFrom(() => act.pickQuestions(pack.id)),
                ),
            ),
            h(
                'p',
                { class: 'nvl-note' },
                'Ctrl+Enter — новый вопрос. Порядок меняется перетаскиванием.',
            ),
        ),
        editor,
    );

    const number = (key, label, min, max) => {
        const el = h('input', {
            type: 'number',
            class: 'training-number',
            min: String(min),
            max: String(max),
            value: String(rules[key]),
            'aria-label': label,
        });
        el.addEventListener('change', () => {
            rules = normalizeRules({ ...rules, [key]: el.value === '' ? undefined : el.value });
            el.value = String(rules[key]);
            changed();
        });
        return el;
    };
    const setRule = (key, value) => {
        rules = normalizeRules({ ...rules, [key]: value });
        changed();
        show('rules');
    };
    function rulesPage() {
        const exam = rules.mode === 'exam';
        return [
            segmented(
                [
                    ['practice', 'Тренировка'],
                    ['exam', 'Зачёт'],
                ],
                rules.mode,
                (v) => setRule('mode', v),
                'Как проходит тест',
            ),
            h(
                'p',
                { class: 'nvl-note' },
                exam
                    ? 'Подсказок по ходу нет, вопрос можно отложить, результат — в конце.'
                    : 'После каждого ответа видно, что верно и почему. Ошибки повторяются в конце.',
            ),
            group('Правила', [
                row({
                    title: 'Сколько верных нужно, %',
                    action: number('threshold', 'Сколько верных нужно, %', 10, 100),
                }),
                row({
                    title: 'Сколько вопросов задать',
                    text: '0 — все. Иначе каждому ученику достанутся свои, случайные.',
                    action: number('take', 'Сколько вопросов задать', 0, 500),
                }),
                exam
                    ? row({
                          title: 'Минут на весь тест',
                          text: '0 — без ограничения. Время идёт, даже если закрыть тест.',
                          action: number('minutes', 'Минут на весь тест', 0, 600),
                      })
                    : null,
                row({
                    title: 'Сколько раз можно пройти',
                    text: '0 — сколько угодно',
                    action: number('attempts', 'Сколько раз можно пройти', 0, 50),
                }),
                row({
                    title: 'Перемешивать вопросы и варианты',
                    action: toggle('Перемешивать вопросы и варианты', rules.shuffle, (v) =>
                        setRule('shuffle', v),
                    ),
                }),
                exam
                    ? row({
                          title: 'Показать верные ответы в конце',
                          action: toggle('Показать верные ответы в конце', rules.showAnswers, (v) =>
                              setRule('showAnswers', v),
                          ),
                      })
                    : null,
            ]),
        ];
    }

    function taskPage() {
        if (!rich) {
            richHost = h('div', { class: 'training-rich-editor-host' });
            rich = mountTrainingRichEditor(richHost, {
                ariaLabel: 'Задание для ученика',
                placeholder: 'Что прочитать и на что обратить внимание…',
            });
            rich.setHtml(pack.instructionsHtml || '');
            richHost.addEventListener('input', changed);
            richHost.addEventListener('focusout', () => {
                // Кнопки форматирования меняют текст без события input.
                if (rich.getHtml() !== (pack.instructionsHtml || '')) changed();
            });
        }
        return [
            h(
                'div',
                null,
                h('span', { class: 'training-label' }, 'Пояснение к названию'),
                subtitle,
            ),
            h('div', null, h('span', { class: 'training-label' }, 'Задание для ученика'), richHost),
            group('Материалы', [
                ...materials.map((m) =>
                    row({
                        ic: 'fa-paperclip',
                        tone: 'plain',
                        title: m.name,
                        action: iconButton('fa-xmark', 'Убрать из теста', () => {
                            materials = materials.filter((x) => x !== m);
                            changed();
                            show('task');
                        }),
                    }),
                ),
                row({
                    title: materials.length ? 'Добавить ещё' : 'Файлы из библиотеки',
                    text: 'Памятки, снимки экрана, документы. Ученик получит их вместе с тестом.',
                    action: button('Выбрать', async () => {
                        const picked = await act.pickMaterials(materials.map((m) => m.id));
                        if (!picked) return;
                        materials = picked;
                        changed();
                        show('task');
                    }),
                }),
            ]),
        ];
    }

    const tabs = h('div', { class: 'tst-tabs' });
    function show(next) {
        page = next;
        tabs.replaceChildren(segmented(PAGES, page, show, 'Части теста'));
        body.classList.toggle('is-narrow', page !== 'questions');
        body.replaceChildren(
            ...(page === 'questions'
                ? [questionsPage]
                : page === 'task'
                  ? taskPage()
                  : rulesPage()
            ).filter(Boolean),
        );
    }

    const previewButton = button('Проверить самому', async () => act.preview(await flush()));
    const sendButton = button('Отправить', async () => act.send(await flush()), {
        kind: 'primary',
    });
    title.addEventListener('input', changed);
    subtitle.addEventListener('input', changed);

    const el = h(
        'div',
        { class: 'tst' },
        h(
            'header',
            { class: 'tst-head' },
            backLink('Готово', async () => {
                await flush();
                act.back();
            }),
            h('div', { class: 'nvl-buttons' }, previewButton, sendButton),
        ),
        title,
        status,
        tabs,
        body,
    );
    el.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || page !== 'questions') return;
        e.preventDefault();
        insert([blank()], at + 1);
        form.focus();
    });

    drawList();
    drawEditor();
    show('questions');
    showStatus();
    return { id: pack.id, el, flush, focus: () => (title.value ? form.focus() : title.focus()) };
}
