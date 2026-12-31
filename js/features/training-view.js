/**
 * Раздел «Обучение»: экраны. Данные на входе, узлы на выходе; действия приходят в `act`.
 * Списки ведут на отдельный экран модуля, шага или теста — на странице всегда что-то одно.
 */

import { h } from '../ui/kit/dom.js';
import {
    asCards,
    backLink,
    bar,
    button,
    emptyState,
    facts,
    filePicker,
    group,
    hero,
    num,
    percent,
    row,
    segmented,
    text,
    when,
} from '../ui/kit/rows.js';
import { pluralRu } from '../utils/plural.js';
import { buildSrsFlipCardSectionHtml } from './training-srs-flip.js';
import { PASS_THRESHOLD, plainQuestion } from './training-quiz-session.js';
import { answerText } from './training-quiz-core.js';
import { iconButton } from './training-quiz-editor.js';
import { rulesText } from './training-quiz-export.js';

export const ROLES = [
    ['student', 'Ученик'],
    ['mentor', 'Наставник'],
];
/** Разделы каждого режима: ученик занимается, наставник готовит и проверяет. */
export const SEGMENTS = {
    student: [
        ['textbook', 'Учебник'],
        ['mentor', 'Тесты'],
        ['srs', 'Карточки'],
        ['stats', 'Прогресс'],
    ],
    mentor: [
        ['tests', 'Тесты'],
        ['modules', 'Модули'],
        ['library', 'Библиотека'],
        ['students', 'Ученики'],
    ],
};

const PASS = Math.round(PASS_THRESHOLD * 100);
const count = (n, forms) => `${num(n)} ${pluralRu(n, forms)}`;
const questions = (n) => count(n, ['вопрос', 'вопроса', 'вопросов']);
const steps = (n) => count(n, ['шаг', 'шага', 'шагов']);
const cards = (n) => count(n, ['карточка', 'карточки', 'карточек']);

export function shell({ role, segment, wide }, body, act) {
    return h(
        'div',
        {
            class: [
                'nvl training-shell bg-gray-100 dark:bg-gray-800 p-content rounded-lg shadow-md',
                wide && 'training-shell--wide',
            ],
        },
        h(
            'header',
            { class: 'training-hero' },
            h('h2', null, 'Обучение'),
            segmented(ROLES, role, act.setRole, 'Режим раздела'),
        ),
        // В конструкторе у экрана своя навигация: лишний ряд кнопок только мешает.
        wide ? null : segmented(SEGMENTS[role], segment, act.openSegment, 'Разделы обучения'),
        h('div', { class: 'nvl-page training-body' }, body),
    );
}

const title = (name, subtitle) =>
    h(
        'div',
        { class: 'training-title' },
        h('h3', null, name),
        subtitle ? h('p', null, subtitle) : null,
    );

const html = (source) => {
    const el = h('div', { class: 'training-step-body bookmark-rich-content' });
    el.innerHTML = source; // очищено при сохранении (sanitizeTrainingBodyHtml)
    return h('div', { class: 'nvl-list training-text' }, el);
};

// ─── Учебник ────────────────────────────────────────────────────────────────

const trackSummary = (t) => {
    const n = t.steps.reduce((s, x) => s + (x.quiz?.length || 0), 0);
    return [t.subtitle, steps(t.steps.length), n ? questions(n) : null].filter(Boolean).join(' · ');
};

/** Что сделать сейчас: следующий шаг, карточки, ошибки. */
function today({ next, due, weak }, act) {
    return asCards(group('Сегодня', [
        next
            ? row({
                  ic: 'fa-play',
                  title: next.started ? 'Продолжить обучение' : 'Начать обучение',
                  text:
                      next.track.steps.length > 1
                          ? `${next.track.title} · ${next.step.title}`
                          : [next.track.title, next.track.subtitle].filter(Boolean).join(' · '),
                  action: button('Открыть', () => act.openStep(next.track.id, next.step.id), {
                      kind: 'primary',
                  }),
              })
            : null,
        due
            ? row({
                  ic: 'fa-layer-group',
                  title: 'Повторить карточки',
                  text: `Сегодня: ${cards(due)}`,
                  action: button('Повторить', () => act.openSegment('srs')),
              })
            : null,
        weak
            ? row({
                  ic: 'fa-bullseye',
                  title: 'Вернуться к ошибкам',
                  text: count(weak, ['тема', 'темы', 'тем']),
                  action: button('Посмотреть', () => act.openSegment('stats')),
              })
            : null,
    ]));
}

export function textbook({ tracks, today: todo }, act) {
    if (!tracks.length) {
        return [
            today(todo, act),
            emptyState({
                ic: 'fa-book-open',
                title: 'Здесь будут учебные модули',
                text: 'Модуль — это материал, разбитый на короткие шаги, с проверкой в конце. Загрузите файл, который прислал наставник. Свои модули пишут в режиме наставника.',
                actions: [importPack(act, 'primary')],
            }),
        ];
    }
    const line = ({ track, stats }) =>
        row({
            ic: stats.status === 'done' ? 'fa-check' : 'fa-book-open',
            tone: stats.status === 'done' ? 'done' : undefined,
            title: track.title,
            text: trackSummary(track),
            value:
                stats.status === 'done'
                    ? 'Пройден'
                    : stats.status === 'new'
                      ? 'Не начат'
                      : `${stats.done} из ${stats.total}`,
            onOpen: () => act.openTrack(track.id),
        });
    const open = tracks.filter((t) => t.stats.status !== 'done');
    const done = tracks.filter((t) => t.stats.status === 'done');
    const idle = !todo.next && !todo.due && !todo.weak;
    return [
        idle
            ? hero({ title: 'На сегодня всё', text: 'Модули пройдены, карточек к повторению нет.' })
            : today(todo, act),
        open.length ? asCards(group('Модули', open.map(line))) : null,
        done.length ? asCards(group('Пройдены', done.map(line))) : null,
    ];
}

/** Две колонки на широком экране: главное и то, что рядом (шаги, управление). */
const columns = (main, aside) =>
    h(
        'div',
        { class: 'training-columns' },
        h('div', { class: 'training-main' }, main),
        h('aside', { class: 'training-aside' }, aside),
    );

/** Шаги модуля. current — открытый шаг: список рядом с материалом, без пояснений. */
function stepList({ track, stepStates = [], mentor, current }, act) {
    return group(
        'Шаги',
        track.steps.map((step, i) => {
            const { done, locked } = (!mentor && stepStates[i]) || {};
            const here = current === i;
            const r = row({
                ic: done ? 'fa-check' : locked ? 'fa-lock' : mentor ? 'fa-file-lines' : 'fa-play',
                tone: done ? 'done' : locked ? 'plain' : undefined,
                title: `${i + 1}. ${step.title}`,
                text:
                    current !== undefined
                        ? null
                        : locked
                          ? 'Откроется после предыдущего шага'
                          : step.quiz?.length
                            ? `Материал и проверка: ${questions(step.quiz.length)}`
                            : 'Материал',
                onOpen: () => here || act.openStep(track.id, step.id),
            });
            if (locked) r.querySelector('button').disabled = true;
            if (here) r.setAttribute('aria-current', 'step');
            return r;
        }),
    );
}

/** Экран модуля: шаги по порядку, управление модулем рядом. */
export function trackPage({ track, stats, stepStates, own, role }, act) {
    const mentor = role === 'mentor';
    return [
        backLink(mentor ? 'Модули' : 'Учебник', act.back),
        title(track.title, track.subtitle),
        stats.total && !mentor
            ? h(
                  'div',
                  { class: 'training-progress' },
                  h('span', null, `Пройдено ${stats.done} из ${stats.total}`),
                  bar(stats.done / stats.total, 'Пройдено шагов'),
              )
            : null,
        columns(stepList({ track, stepStates, mentor }, act), manageTrack(track, own, mentor, act)),
    ];
}

const manageTrack = (track, own, mentor, act) =>
    group('Модуль', [
        mentor
            ? row({ ic: 'fa-pen', tone: 'plain', title: 'Изменить', onOpen: () => act.editTrack(track.id) })
            : null,
        mentor && own
            ? row({
                  ic: 'fa-paper-plane',
                  tone: 'plain',
                  title: 'Отправить ученику',
                  text: 'Файлом, можно вместе с тестами и материалами',
                  onOpen: () => act.openKit({ tracks: [track.id] }),
              })
            : null,
        own
            ? row({
                  ic: 'fa-trash-alt',
                  tone: 'danger',
                  title: 'Удалить',
                  onOpen: () => act.deleteTrack(track.id),
              })
            : mentor
              ? null
              : row({
                  ic: 'fa-eye-slash',
                  tone: 'plain',
                  title: 'Убрать из списка',
                  onOpen: () => act.hideTrack(track.id),
              }),
    ]);

/** Список вопросов с верными ответами — для повторения после первой попытки. */
const answerKey = (list, key, wrong = []) =>
    group(null, [
        row({
            ic: 'fa-list-check',
            tone: 'plain',
            title: 'Вопросы и ответы',
            text: wrong.length ? `С ошибками: ${num(wrong.length)} — они отмечены` : null,
            key,
            details: h(
                'ol',
                { class: 'nvl-bullets nvl-bullets--num training-answers' },
                list.map((q, i) =>
                    h(
                        'li',
                        { class: wrong.includes(i) && 'is-wrong' },
                        plainQuestion(q.question),
                        h('b', { class: 'tmv-lines' }, answerText(q)),
                        q.explanation ? h('span', null, q.explanation) : null,
                    ),
                ),
            ),
        }),
    ]);

/** Кнопки запуска теста: начать, продолжить с того же места или пройти заново. */
function quizActions({ total, answered, tried, exam = false, started = answered > 0, spent = false }, start) {
    const b = [];
    // Начатый зачёт можно только продолжить: иначе ограничения времени и попыток теряют смысл.
    if (total > 15 && !exam) b.push(button('10 случайных', () => start('sample')));
    if (started && !exam && !spent) b.push(button('Заново', () => start('fresh')));
    b.push(
        button(
            started ? 'Продолжить' : tried ? 'Пройти ещё раз' : 'Начать',
            () => start('resume'),
            { kind: 'primary', disabled: spent && !started },
        ),
    );
    return h('div', { class: 'nvl-buttons training-actions' }, b);
}

export function stepPage(m, act) {
    const { track, step, index, done, read, passed, tried, wrong, last, answered, nextId, own, role } = m;
    // Шаги рядом с материалом: видно, где находишься, и можно вернуться к пройденному.
    const nav =
        track.steps.length > 1
            ? stepList(
                  { track, stepStates: m.stepStates, mentor: role === 'mentor', current: index },
                  act,
              )
            : null;
    const page = (main) => (nav ? [columns(main, nav)] : main);
    if (role === 'mentor') {
        const go = (i, label) =>
            track.steps[i] ? button(label, () => act.openStep(track.id, track.steps[i].id)) : null;
        return [
            backLink(track.title, act.back),
            title(step.title, `Шаг ${index + 1} из ${track.steps.length}`),
            ...page([
                html(step.bodyHtml),
                step.quiz?.length ? answerKey(step.quiz, `qa-${track.id}-${step.id}`) : null,
                h(
                    'div',
                    { class: 'nvl-buttons training-actions' },
                    go(index - 1, 'Предыдущий шаг'),
                    go(index + 1, 'Следующий шаг'),
                ),
            ]),
        ];
    }
    const single = track.steps.length === 1;
    const total = step.quiz?.length || 0;
    const next = nextId
        ? button('Следующий шаг', () => act.openStep(track.id, nextId), { kind: 'primary' })
        : null;
    const quiz = total
        ? h(
              'section',
              { class: `nvl-list training-quiz${passed ? ' is-passed' : ''}` },
              h(
                  'div',
                  { class: 'nvl-row-text' },
                  h('b', null, passed ? 'Проверка пройдена' : 'Проверьте себя'),
                  h(
                      'span',
                      null,
                      [
                          `${questions(total)}, нужно ${PASS}\u00a0% верных с первого раза`,
                          answered ? `отвечено ${num(answered)}` : null,
                          last !== undefined ? `прошлый результат ${last}\u00a0%` : null,
                      ]
                          .filter(Boolean)
                          .join(' · '),
                  ),
              ),
              quizActions({ total, answered, tried }, (mode) => act.startStepQuiz(track.id, step.id, mode)),
          )
        : null;
    return [
        backLink(single ? 'Учебник' : track.title, act.back),
        title(
            single ? track.title : step.title,
            single ? track.subtitle : `Шаг ${index + 1} из ${track.steps.length}`,
        ),
        ...page([
            html(step.bodyHtml),
            quiz,
            tried && total ? answerKey(step.quiz, `qa-${track.id}-${step.id}`, wrong) : null,
            h(
                'div',
                { class: 'nvl-buttons training-actions' },
                button('Отметить как сложное', () => act.markWeak(track.id, step.id)),
                !total && !read
                    ? button('Прочитано', () => act.markRead(track.id, step.id), { kind: 'primary' })
                    : null,
                done ? next : null,
            ),
            single ? manageTrack(track, own, false, act) : null,
        ]),
    ];
}

// ─── Тесты от наставника ────────────────────────────────────────────────────

const passMark = (pack) => pack.rules?.threshold ?? PASS;
const resultText = (r, pack) =>
    !r ? 'Не начат' : r.best >= passMark(pack) ? 'Пройден' : `${r.best}\u00a0% из ${passMark(pack)}`;

const importPack = (act, kind) =>
    filePicker({
        id: 'trainingMentorImportFile',
        label: 'Загрузить файл',
        accept: 'application/json,.json,.html',
        kind,
        onFiles: (list) => act.importFiles(list),
    });

export function mentor({ packs, files = [] }, act) {
    const loose = asCards(group('Файлы от наставника', files.map(act.fileRow)));
    if (!packs.length) {
        return [
            emptyState({
                ic: 'fa-clipboard-question',
                title: 'Здесь будут тесты',
                text: 'Загрузите файл, который прислал наставник, или перетащите его сюда.',
                actions: [importPack(act, 'primary')],
            }),
            loose,
        ];
    }
    return [
        asCards(group(
            'Тесты',
            packs.map(({ pack, result, answered, started }) => {
                const n = pack.questions.length;
                const passed = result?.best >= passMark(pack);
                return row({
                    ic: passed ? 'fa-check' : 'fa-clipboard-question',
                    tone: passed ? 'done' : undefined,
                    title: pack.title,
                    text: [
                        pack.subtitle,
                        started ? `отвечено ${num(answered)}` : questions(pack.rules?.take || n),
                        pack.rules?.mode === 'exam' ? 'зачёт' : null,
                    ]
                        .filter(Boolean)
                        .join(' · '),
                    value: started ? 'Не закончен' : resultText(result, pack),
                    onOpen: () => act.openPack(pack.id),
                });
            }),
            null,
            importPack(act),
        )),
        loose,
    ];
}

export function packPage({ pack, result, answered, started, materials = [], name = '' }, act) {
    const n = pack.questions.length;
    const rules = pack.rules || {};
    const exam = rules.mode === 'exam';
    const left = rules.attempts ? Math.max(0, rules.attempts - (result?.attempts || 0)) : null;
    const spent = left === 0;
    const student = h('input', {
        type: 'text',
        class: 'tqe-field',
        maxlength: '80',
        placeholder: 'Ваше имя',
        'aria-label': 'Ваше имя',
        value: name,
    });
    return [
        backLink('Тесты', act.back),
        title(pack.title, pack.subtitle),
        h(
            'section',
            { class: `nvl-list training-quiz${result?.best >= passMark(pack) ? ' is-passed' : ''}` },
            h(
                'div',
                { class: 'nvl-row-text' },
                h('b', null, spent && !started ? 'Попытки закончились' : exam ? 'Зачёт' : 'Тренировка'),
                h(
                    'span',
                    null,
                    [
                        ...rulesText(pack).filter((x) => x !== 'зачёт, ответы сразу не показываются'),
                        started ? `отвечено ${num(answered)}` : null,
                        left ? `осталось попыток: ${left}` : null,
                    ]
                        .filter(Boolean)
                        .join(' · '),
                ),
            ),
            quizActions(
                { total: rules.take || n, answered, tried: !!result, exam, started, spent },
                (mode) => act.startPack(pack.id, mode),
            ),
        ),
        pack.instructionsHtml ? html(pack.instructionsHtml) : null,
        group('Материалы', materials.map(act.fileRow)),
        result
            ? group('Результаты', [
                  row({ title: 'Лучший', value: `${result.best}\u00a0%` }),
                  row({ title: 'Последний', text: when(result.lastAt), value: `${result.last}\u00a0%` }),
                  row({ title: 'Попыток', value: num(result.attempts) }),
              ])
            : null,
        result?.work
            ? h(
                  'section',
                  { class: 'nvl-list training-quiz' },
                  h(
                      'div',
                      { class: 'nvl-row-text' },
                      h('b', null, 'Результат для наставника'),
                      h('span', null, 'Скопируйте код последней попытки и вставьте его в сообщение.'),
                  ),
                  h(
                      'div',
                      { class: 'training-share' },
                      student,
                      button('Скопировать код', () => {
                          if (student.value.trim()) act.copyWork(result.work, student.value.trim());
                          else student.focus();
                      }),
                  ),
              )
            : null,
        // В зачёте ключ виден, только если его разрешил наставник.
        result && (!exam || rules.showAnswers) ? answerKey(pack.questions, `qa-${pack.id}`) : null,
        group(null, [
            row({
                ic: 'fa-trash-alt',
                tone: 'danger',
                title: 'Удалить тест',
                onOpen: () => act.deletePack(pack.id),
            }),
        ]),
    ];
}

// ─── Карточки ───────────────────────────────────────────────────────────────

const GRADES = [
    ['again', 'Не помню'],
    ['hard', 'С трудом'],
    ['good', 'Помню'],
    ['easy', 'Легко'],
];

/** Карточка: сначала «Показать ответ», оценки — только после ответа. */
function reviewCard({ card, left, previews }, act) {
    const flip = h('div');
    flip.innerHTML = buildSrsFlipCardSectionHtml({
        front: card.front,
        back: card.back,
        cardId: card.id,
    });
    const reveal = button('Показать ответ', act.flip, { kind: 'primary' });
    reveal.classList.add('training-reveal');
    return h(
        'section',
        { class: 'training-review' },
        h('p', { class: 'nvl-note' }, left > 1 ? `Осталось: ${cards(left)}` : 'Последняя карточка'),
        flip.firstElementChild,
        reveal,
        h(
            'div',
            { class: 'training-grades' },
            GRADES.map(([g, label], i) => {
                const b = h(
                    'button',
                    { type: 'button', class: `training-grade training-grade--${g}` },
                    h('b', null, label),
                    h('span', null, previews?.[g] || ''),
                );
                b.dataset.srsGrade = g;
                b.title = `Клавиша ${i + 1}`;
                b.addEventListener('click', () => act.grade(card.id, g));
                return b;
            }),
        ),
    );
}

const addCard = (act) => [
    row({ ic: 'fa-pen', title: 'Своя карточка', onOpen: () => act.addCard() }),
    row({ ic: 'fa-clipboard-list', title: 'Из регламента', onOpen: () => act.cardFromReglament() }),
    row({ ic: 'fa-bookmark', title: 'Из закладки', onOpen: () => act.cardFromBookmark() }),
];

const DAY_NAMES = ['сегодня', 'завтра'];
const LIST_LIMIT = 100;

export function srs(view, act) {
    if (!view)
        return [
            hero({ tone: 'warn', title: 'Не удалось прочитать карточки', text: 'Обновите страницу.' }),
        ];
    const { queue, deck, all, forecast, previews, retention, newPerDay, preset } = view;
    if (!deck.total) {
        return [
            emptyState({
                ic: 'fa-layer-group',
                title: 'Карточки помогают не забывать',
                text: 'На одной стороне вопрос, на другой ответ. Приложение само показывает карточку незадолго до того, как она забудется. Ошибки из тестов тоже можно превратить в карточки.',
            }),
            asCards(group('Добавить карточку', addCard(act))),
        ];
    }
    const later = [
        queue.laterToday ? `ещё ${cards(queue.laterToday)} вернётся сегодня` : '',
        queue.blockedNew ? `новых ждёт завтра: ${num(queue.blockedNew)}` : '',
    ].filter(Boolean);
    const upcoming = forecast
        .map((n, i) => [DAY_NAMES[i] || `через ${count(i, ['день', 'дня', 'дней'])}`, n])
        .filter(([, n]) => n);
    const presetEl = h(
        'select',
        { id: 'trainingSrsPreset', class: 'training-select', 'aria-label': 'Как часто повторять' },
        [
            ['gentle', 'Реже'],
            ['balanced', 'Обычно'],
            ['intensive', 'Чаще'],
        ].map(([v, t]) => h('option', { value: v }, t)),
    );
    presetEl.value = preset;
    presetEl.addEventListener('change', () => act.setPreset(presetEl.value));
    const limitEl = h('input', {
        id: 'trainingSrsNewPerDay',
        class: 'training-number',
        type: 'number',
        min: '0',
        max: '200',
        value: String(newPerDay),
        'aria-label': 'Новых карточек в день',
    });
    limitEl.addEventListener('change', () => act.setNewPerDay(limitEl.value));
    const shown = all.slice(0, LIST_LIMIT);
    return [
        queue.queue[0]
            ? reviewCard({ card: queue.queue[0], left: queue.queue.length, previews }, act)
            : hero({
                  title: 'На сейчас всё повторено',
                  text: later.length ? `${later.join(', ')}.`.replace(/^./, (c) => c.toUpperCase()) : null,
              }),
        group('Карточки', [
            row({
                ic: 'fa-layer-group',
                title: 'Все карточки',
                text: [
                    deck.new ? `новых ${num(deck.new)}` : '',
                    deck.learning + deck.young ? `учатся ${num(deck.learning + deck.young)}` : '',
                    deck.mature ? `выучено ${num(deck.mature)}` : '',
                ]
                    .filter(Boolean)
                    .join(' · '),
                value: num(deck.total),
                key: 'srs-all',
                details: [
                    h(
                        'ul',
                        { class: 'training-cards' },
                        shown.map((c) =>
                            h(
                                'li',
                                null,
                                h(
                                    'div',
                                    { class: 'nvl-row-text' },
                                    h('b', null, c.front),
                                    h('span', { class: 'training-clamp' }, c.back),
                                ),
                                iconButton('fa-pen', 'Изменить карточку', () => act.editCard(c)),
                                iconButton('fa-trash-alt', 'Удалить карточку', () => act.deleteCard(c)),
                            ),
                        ),
                    ),
                    all.length > LIST_LIMIT
                        ? text(`Показаны ${LIST_LIMIT} из ${num(all.length)}.`)
                        : null,
                ],
            }),
            upcoming.length
                ? row({
                      ic: 'fa-calendar-day',
                      title: 'Когда повторять',
                      text: 'На неделю вперёд',
                      key: 'srs-plan',
                      details: facts(upcoming),
                  })
                : null,
            retention?.retention !== null && retention?.retention !== undefined
                ? row({
                      ic: 'fa-brain',
                      title: 'Сколько помните сейчас',
                      text: 'Оценка по вашим ответам',
                      value: percent(retention.retention),
                  })
                : null,
        ]),
        asCards(group('Добавить карточку', addCard(act))),
        group('Настройки', [
            row({
                title: 'Как часто повторять',
                text: 'Чаще — запоминается надёжнее, но карточек в день больше.',
                action: presetEl,
            }),
            row({ title: 'Новых карточек в день', action: limitEl }),
        ]),
    ];
}

// ─── Прогресс ───────────────────────────────────────────────────────────────

/** Старые записи хранят слово «Квиз»; на экране оно не нужно. */
const noteText = (s) => String(s || '').replace(/^Квиз: ошибки/, 'Ошибки').replace(/\.$/, '');

export function progress({ quiz, tracks, weak }, act) {
    if (!quiz.answered && !tracks.length && !weak.length) {
        return [
            emptyState({
                ic: 'fa-chart-simple',
                title: 'Прогресс появится после первых занятий',
                text: 'Здесь будет видно, что пройдено, сколько ответов верных и к чему стоит вернуться.',
                actions: [button('Открыть учебник', () => act.openSegment('textbook'), { kind: 'primary' })],
            }),
        ];
    }
    return [
        group(
            'К чему вернуться',
            weak.map((w) =>
                row({
                    ic: 'fa-bullseye',
                    tone: w.track ? undefined : 'plain',
                    title: w.track
                        ? w.track.steps.length > 1
                            ? `${w.track.title} · ${w.step.title}`
                            : w.track.title
                        : 'Модуль удалён',
                    text: [noteText(w.note), when(w.updatedAt || w.createdAt)].filter(Boolean).join(' · '),
                    action: h(
                        'div',
                        { class: 'nvl-buttons' },
                        w.track ? button('Открыть', () => act.openStep(w.track.id, w.step.id)) : null,
                        iconButton('fa-xmark', 'Убрать из списка', () => act.deleteWeak(w.id)),
                    ),
                }),
            ),
            'Темы попадают сюда после ошибок в проверке или по кнопке «Отметить как сложное».',
        ),
        quiz.answered
            ? group('Ответы на вопросы', [
                  row({
                      title: 'Верных',
                      text: `${num(quiz.correct)} из ${num(quiz.answered)}`,
                      value: percent(quiz.correct / quiz.answered),
                  }),
                  row({ title: 'Всего проверок', value: num(quiz.sessions) }),
              ])
            : null,
        group(
            'Модули',
            tracks.map(({ track, stats }) =>
                row({
                    ic: stats.status === 'done' ? 'fa-check' : 'fa-book-open',
                    tone: stats.status === 'done' ? 'done' : undefined,
                    title: track.title,
                    text: bar(stats.total ? stats.done / stats.total : 0, track.title),
                    value: `${stats.done} из ${stats.total}`,
                    onOpen: () => act.openTrack(track.id),
                }),
            ),
        ),
    ];
}
