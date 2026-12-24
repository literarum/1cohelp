/**
 * Раздел «Обучение»: экраны. Данные на входе, узлы на выходе; действия приходят в `act`.
 * Списки ведут на отдельный экран модуля, шага или теста — на странице всегда что-то одно.
 */

import { h, icon } from '../ui/kit/dom.js';
import {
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

export const SEGMENTS = [
    ['textbook', 'Учебник'],
    ['mentor', 'Тесты'],
    ['srs', 'Карточки'],
    ['stats', 'Прогресс'],
];

const PASS = Math.round(PASS_THRESHOLD * 100);
const count = (n, forms) => `${num(n)} ${pluralRu(n, forms)}`;
const questions = (n) => count(n, ['вопрос', 'вопроса', 'вопросов']);
const steps = (n) => count(n, ['шаг', 'шага', 'шагов']);
const cards = (n) => count(n, ['карточка', 'карточки', 'карточек']);

export function shell(segment, body, act) {
    return h(
        'div',
        { class: 'nvl training-shell' },
        h(
            'header',
            { class: 'training-hero' },
            h('h2', null, 'Обучение'),
            segmented(SEGMENTS, segment, act.openSegment, 'Разделы обучения'),
        ),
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
    const el = h('div', { class: 'training-step-body prose-dark' });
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
    return group('Сегодня', [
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
    ]);
}

const newModule = (act, kind) => {
    const b = button('Новый модуль', act.newModule, { kind });
    b.dataset.trainingUserNewModule = '';
    return b;
};

export function textbook({ tracks, today: todo }, act) {
    if (!tracks.length) {
        return [
            today(todo, act),
            emptyState({
                ic: 'fa-book-open',
                title: 'Начните со своего модуля',
                text: 'Модуль — это материал, разбитый на короткие шаги, с проверкой в конце. Его можно написать самому или получить от наставника в разделе «Тесты».',
                actions: [
                    newModule(act, 'primary'),
                    button('Перейти к тестам', () => act.openSegment('mentor')),
                ],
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
        open.length ? group('Модули', open.map(line), null, newModule(act)) : null,
        done.length ? group('Пройдены', done.map(line), null, open.length ? null : newModule(act)) : null,
    ];
}

/** Экран модуля: шаги по порядку, управление модулем внизу. */
export function trackPage({ track, stats, stepStates, own }, act) {
    return [
        backLink('Учебник', act.back),
        title(track.title, track.subtitle),
        stats.total
            ? h(
                  'div',
                  { class: 'training-progress' },
                  h('span', null, `Пройдено ${stats.done} из ${stats.total}`),
                  bar(stats.done / stats.total, 'Пройдено шагов'),
              )
            : null,
        group(
            'Шаги',
            track.steps.map((step, i) => {
                const { done, locked } = stepStates[i];
                const r = row({
                    ic: done ? 'fa-check' : locked ? 'fa-lock' : 'fa-play',
                    tone: done ? 'done' : locked ? 'plain' : undefined,
                    title: `${i + 1}. ${step.title}`,
                    text: locked
                        ? 'Откроется после предыдущего шага'
                        : step.quiz?.length
                          ? `Материал и проверка: ${questions(step.quiz.length)}`
                          : 'Материал',
                    onOpen: () => act.openStep(track.id, step.id),
                });
                if (locked) r.querySelector('button').disabled = true;
                return r;
            }),
        ),
        manageTrack(track, own, act),
    ];
}

const manageTrack = (track, own, act) =>
    group('Модуль', [
        row({ ic: 'fa-pen', tone: 'plain', title: 'Изменить', onOpen: () => act.editTrack(track.id) }),
        own
            ? row({
                  ic: 'fa-trash-alt',
                  tone: 'danger',
                  title: 'Удалить',
                  onOpen: () => act.deleteTrack(track.id),
              })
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
                        h('b', null, q.options[q.correctIndex]),
                        q.explanation ? h('span', null, q.explanation) : null,
                    ),
                ),
            ),
        }),
    ]);

/** Кнопки запуска теста: начать, продолжить с того же места или пройти заново. */
function quizActions({ total, answered, tried }, start) {
    const b = [];
    if (total > 15) b.push(button('10 случайных', () => start('sample')));
    if (answered) b.push(button('Заново', () => start('fresh')));
    b.push(
        button(
            answered ? 'Продолжить' : tried ? 'Пройти ещё раз' : 'Начать',
            () => start('resume'),
            { kind: 'primary' },
        ),
    );
    return h('div', { class: 'nvl-buttons training-actions' }, b);
}

export function stepPage(m, act) {
    const { track, step, index, done, read, passed, tried, wrong, last, answered, nextId, own } = m;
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
        single ? manageTrack(track, own, act) : null,
    ];
}

// ─── Тесты наставника ───────────────────────────────────────────────────────

const resultText = (r) => (r ? (r.best >= PASS ? 'Пройден' : `${r.best}\u00a0% из ${PASS}`) : 'Не начат');

const importPack = (act, kind) =>
    filePicker({
        id: 'trainingMentorImportFile',
        label: 'Загрузить файл',
        accept: 'application/json,.json',
        multiple: false,
        kind,
        onFiles: ([f]) => act.importPack(f),
    });

export function mentor({ packs }, act) {
    if (!packs.length) {
        return [
            emptyState({
                ic: 'fa-clipboard-question',
                title: 'Здесь будут тесты',
                text: 'Загрузите файл, который прислал наставник, или составьте тест сами. После каждого ответа сразу видно, что верно и почему.',
                actions: [importPack(act, 'primary'), button('Новый тест', () => act.editPack(null))],
            }),
        ];
    }
    return [
        group(
            'Тесты',
            packs.map(({ pack, result, answered }) => {
                const n = pack.questions.length;
                const passed = result?.best >= PASS;
                return row({
                    ic: passed ? 'fa-check' : 'fa-clipboard-question',
                    tone: passed ? 'done' : undefined,
                    title: pack.title,
                    text: [
                        pack.subtitle,
                        answered ? `отвечено ${num(answered)} из ${num(n)}` : questions(n),
                    ]
                        .filter(Boolean)
                        .join(' · '),
                    value: answered ? null : resultText(result),
                    onOpen: () => act.openPack(pack.id),
                });
            }),
            null,
            h(
                'div',
                { class: 'nvl-buttons' },
                importPack(act),
                button('Новый тест', () => act.editPack(null)),
            ),
        ),
    ];
}

export function packPage({ pack, result, answered }, act) {
    const n = pack.questions.length;
    const nav = (ic, name, hint, fn, tone = 'plain') =>
        row({ ic, tone, title: name, text: hint, onOpen: () => fn(pack.id) });
    return [
        backLink('Тесты', act.back),
        title(pack.title, pack.subtitle),
        h(
            'section',
            { class: `nvl-list training-quiz${result?.best >= PASS ? ' is-passed' : ''}` },
            h(
                'div',
                { class: 'nvl-row-text' },
                h('b', null, questions(n)),
                h(
                    'span',
                    null,
                    answered
                        ? `Отвечено ${num(answered)} — продолжите с того же места.`
                        : `Нужно ${PASS}\u00a0% верных с первого раза.`,
                ),
            ),
            quizActions({ total: n, answered, tried: !!result }, (mode) => act.startPack(pack.id, mode)),
        ),
        pack.instructionsHtml ? html(pack.instructionsHtml) : null,
        result
            ? group('Результаты', [
                  row({ title: 'Лучший', value: `${result.best}\u00a0%` }),
                  row({ title: 'Последний', text: when(result.lastAt), value: `${result.last}\u00a0%` }),
                  row({ title: 'Попыток', value: num(result.attempts) }),
              ])
            : null,
        result ? answerKey(pack.questions, `qa-${pack.id}`) : null,
        group('Действия', [
            nav('fa-file-export', 'Файл для ученика', 'Ученик загрузит его в этом же разделе.', act.exportPack),
            nav('fa-book-open', 'Добавить в учебник', 'Появится модуль с заданием и проверкой.', act.publishPack),
            nav('fa-pen', 'Изменить', null, act.editPack),
            nav('fa-clone', 'Сделать копию', null, act.copyPack),
            nav('fa-trash-alt', 'Удалить', null, act.deletePack, 'danger'),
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
            group('Добавить карточку', addCard(act)),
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
        group('Добавить карточку', addCard(act)),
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

function iconButton(ic, label, onClick) {
    const b = h(
        'button',
        { type: 'button', class: 'training-icon', 'aria-label': label, title: label },
        icon(`fas ${ic}`),
    );
    b.addEventListener('click', onClick);
    return b;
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
