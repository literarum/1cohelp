/**
 * Режим наставника, экраны: тесты, модули, библиотека, ученики.
 * Как и training-view.js: данные на входе, узлы на выходе, действия — в `act`.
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
    num,
    percent,
    row,
    when,
} from '../ui/kit/rows.js';
import { formatBytes } from '../utils/format.js';
import { pluralRu } from '../utils/plural.js';
import { rulesText } from './training-quiz-export.js';
import { answerText } from './training-quiz-core.js';
import { iconButton } from './training-quiz-editor.js';
import { plainQuestion } from './training-quiz-session.js';
import { fileIcon } from './training-library.js';
import { groupStudents, hardQuestions, openGaps, reviewScore } from './training-journal.js';

const count = (n, forms) => `${num(n)} ${pluralRu(n, forms)}`;
const questions = (n) => count(n, ['вопрос', 'вопроса', 'вопросов']);
const works = (n) => count(n, ['работа', 'работы', 'работ']);
const pct = (n) => `${n}\u00a0%`;
const SEARCH_FROM = 8;

const buttons = (...list) => h('div', { class: 'nvl-buttons training-actions' }, list);
const heading = (name, subtitle) =>
    h(
        'div',
        { class: 'training-title' },
        h('h3', null, name),
        subtitle ? h('p', null, subtitle) : null,
    );

/** Поиск прячет неподходящие строки на месте: экран не перерисовывается, курсор не теряется. */
function searchable(placeholder, sections) {
    const field = h('input', {
        type: 'search',
        class: 'tqe-field',
        placeholder,
        'aria-label': placeholder,
    });
    const box = h('div', { class: 'tmv-found' }, sections);
    field.addEventListener('input', () => {
        const q = field.value.trim().toLowerCase();
        for (const s of box.querySelectorAll('.nvl-group')) {
            const rows = [...s.querySelectorAll('.nvl-list > .nvl-row')];
            for (const r of rows) r.hidden = !!q && !r.textContent.toLowerCase().includes(q);
            s.hidden = rows.every((r) => r.hidden);
        }
    });
    return [field, box];
}

const resultsOf = (pack, results) =>
    results.filter((r) => r.packId === pack.id || r.packId === pack.sourceId);
const average = (results) =>
    Math.round(results.reduce((n, r) => n + r.score, 0) / Math.max(1, results.length));

// ─── Тесты ──────────────────────────────────────────────────────────────────
const loadTest = (act, kind) =>
    filePicker({
        id: 'trainingMentorImportFile',
        label: 'Загрузить файл',
        accept: 'application/json,.json,.html,.txt',
        kind,
        onFiles: (list) => act.importFiles(list),
    });

export function tests({ packs, journal }, act) {
    if (!packs.length)
        return [
            emptyState({
                ic: 'fa-clipboard-question',
                title: 'Соберите первый тест',
                text: 'Вопросы можно написать, вставить готовым списком или подобрать из алгоритмов, регламентов и кодов СЭДО. Ученику тест уходит одним файлом.',
                actions: [
                    button('Новый тест', () => act.newPack(), { kind: 'primary' }),
                    loadTest(act),
                ],
            }),
        ];
    const rows = packs.map((p) => {
        const got = resultsOf(p, journal.results);
        const unfinished = p.draft?.length ? p.draft.length - p.questions.length : 0;
        return row({
            ic: 'fa-clipboard-question',
            tone: p.questions.length ? undefined : 'plain',
            title: p.title,
            text: [
                p.subtitle,
                questions(p.questions.length),
                p.rules?.mode === 'exam' ? 'зачёт' : null,
                unfinished > 0 && p.questions.length + unfinished > 1
                    ? `не дописано: ${num(unfinished)}`
                    : null,
                got.length ? `${works(got.length)}` : null,
            ]
                .filter(Boolean)
                .join(' · '),
            value: got.length ? pct(average(got)) : null,
            onOpen: () => act.openPack(p.id),
        });
    });
    const list = group(
        'Тесты',
        rows,
        journal.results.length ? 'Справа — средний результат учеников.' : null,
        h(
            'div',
            { class: 'nvl-buttons training-actions' },
            loadTest(act),
            button('Комплект', () => act.openKit()),
            button('Новый тест', () => act.newPack(), { kind: 'primary' }),
        ),
    );
    asCards(list);
    return packs.length >= SEARCH_FROM ? searchable('Найти тест', [list]) : [list];
}

export function pack({ pack: p, journal, files }, act) {
    const got = resultsOf(p, journal.results);
    const hard = hardQuestions(p, got);
    const weak = hard.filter((x) => x.share < 0.7);
    const n = p.questions.length;
    const known = new Set(files.map((f) => f.id));
    const lost = (p.materials || []).filter((m) => !known.has(m.id));
    const go = (ic, name, text, fn, tone = 'plain') =>
        row({ ic, tone, title: name, text, onOpen: () => fn(p.id) });
    return [
        backLink('Тесты', act.back),
        heading(p.title, p.subtitle),
        h(
            'section',
            { class: 'nvl-list training-quiz' },
            h(
                'div',
                { class: 'nvl-row-text' },
                h('b', null, n ? 'Можно отправлять' : 'Пока нет готовых вопросов'),
                h('span', null, rulesText(p).join(' · ')),
            ),
            buttons(
                button('Изменить', () => act.editPack(p.id)),
                button('Проверить самому', () => act.previewPack(p), { disabled: !n }),
                button('Отправить', () => act.sendPack(p), { kind: 'primary', disabled: !n }),
            ),
        ),
        lost.length
            ? h(
                  'p',
                  { class: 'nvl-note' },
                  `Из библиотеки удалены материалы этого теста: ${lost.map((m) => m.name).join(', ')}.`,
              )
            : null,
        got.length
            ? group('Результаты', [
                  row({
                      title: 'Средний результат',
                      text: `${works(got.length)}, пройдено: ${num(got.filter((r) => r.passed).length)}`,
                      value: pct(average(got)),
                  }),
                  row({
                      title: 'Кто проходил',
                      key: `who-${p.id}`,
                      details: facts(got.map((r) => [`${r.student}, ${when(r.at)}`, pct(r.score)])),
                  }),
              ])
            : group('Результаты', [
                  row({
                      ic: 'fa-inbox',
                      tone: 'plain',
                      title: 'Пока никто не прислал результат',
                      text: 'Ученик в конце теста копирует код. Вставьте его сюда — появится разбор по вопросам.',
                      action: button('Вставить код', () => act.pasteResults()),
                  }),
              ]),
        hard.length
            ? group(
                  'По вопросам',
                  hard.map((x) =>
                      row({
                          title: plainQuestion(x.q.question),
                          text: h(
                              'span',
                              null,
                              x.often
                                  ? `Чаще ошибаются так: ${x.often.text}${x.often.n > 1 ? ` (${num(x.often.n)})` : ''}`
                                  : null,
                              bar(x.share, plainQuestion(x.q.question)),
                          ),
                          value: percent(x.share),
                      }),
                  ),
                  'Сначала самые трудные. Процент — сколько ответов верные.',
                  weak.length
                      ? button('Тест из трудных', () =>
                            act.packFrom(
                                `${p.title}: трудное`,
                                weak.map((x) => x.q),
                            ),
                        )
                      : null,
              )
            : null,
        asCards(
            group('Действия', [
                n
                    ? go(
                          'fa-print',
                          'Распечатать',
                          'Бланк и ответы на отдельной странице',
                          act.printPack,
                      )
                    : null,
                n
                    ? go(
                          'fa-book-open',
                          'Сделать модулем учебника',
                          'Задание и проверка одним шагом',
                          act.publishPack,
                      )
                    : null,
                go('fa-clone', 'Сделать копию', 'Для второго варианта', act.copyPack),
                go('fa-trash-alt', 'Удалить', null, act.deletePack, 'danger'),
            ]),
        ),
    ];
}

// ─── Модули ─────────────────────────────────────────────────────────────────
export function modules({ tracks }, act) {
    const add = (kind) => {
        const b = button('Новый модуль', act.newModule, { kind });
        b.dataset.trainingUserNewModule = '';
        return b;
    };
    if (!tracks.length)
        return [
            emptyState({
                ic: 'fa-book-open',
                title: 'Материал по шагам',
                text: 'Модуль — это текст, разбитый на короткие шаги, с проверкой в конце. Готовый модуль можно отправить ученику файлом.',
                actions: [add('primary')],
            }),
        ];
    return [
        asCards(
            group(
                'Модули',
                tracks.map(({ track }) =>
                    row({
                        ic: 'fa-book-open',
                        title: track.title,
                        text: [track.subtitle, count(track.steps.length, ['шаг', 'шага', 'шагов'])]
                            .filter(Boolean)
                            .join(' · '),
                        onOpen: () => act.openTrack(track.id),
                    }),
                ),
                null,
                add(),
            ),
        ),
    ];
}

// ─── Библиотека ─────────────────────────────────────────────────────────────
export function library({ files, packs }, act) {
    const upload = (kind) =>
        filePicker({
            id: 'trainingLibraryFile',
            label: 'Добавить файлы',
            accept: '',
            kind,
            onFiles: (list) => act.addFiles(list),
        });
    if (!files.length)
        return [
            emptyState({
                ic: 'fa-folder-open',
                title: 'Библиотека наставника',
                text: 'Памятки, снимки экрана, документы, записи. Перетащите файлы сюда или выберите их. Любой можно приложить к тесту или отправить ученику.',
                actions: [upload('primary')],
            }),
        ];
    const used = new Map();
    for (const p of packs)
        for (const m of p.materials || []) used.set(m.id, [...(used.get(m.id) || []), p.title]);
    const line = (f) =>
        row({
            ic: fileIcon(f),
            tone: 'plain',
            title: f.name,
            text: [
                formatBytes(f.size),
                used.has(f.id) ? `в тестах: ${num(used.get(f.id).length)}` : null,
                f.note,
            ]
                .filter(Boolean)
                .join(' · '),
            onOpen: () => act.openFile(f.id),
            action: h(
                'div',
                { class: 'tmv-tools' },
                iconButton('fa-paper-plane', 'Отправить ученику', () =>
                    act.openKit({ files: [f.id] }),
                ),
                iconButton('fa-pen', 'Название, папка, заметка', () => act.editFile(f)),
                iconButton('fa-download', 'Скачать', () => act.downloadFile(f.id)),
                iconButton('fa-trash-alt', 'Удалить', () =>
                    act.deleteFile(f, used.get(f.id) || []),
                ),
            ),
        });
    const folders = [...new Set(files.map((f) => f.folder || ''))].sort(
        (a, b) => !a - !b || a.localeCompare(b, 'ru'),
    );
    const total = files.reduce((n, f) => n + (f.size || 0), 0);
    const sections = folders.map((name) =>
        asCards(
            group(
                name || (folders.length > 1 ? 'Без папки' : 'Файлы'),
                files.filter((f) => (f.folder || '') === name).map(line),
            ),
        ),
    );
    return [
        h(
            'div',
            { class: 'nvl-h-row' },
            h(
                'p',
                { class: 'nvl-note' },
                `${count(files.length, ['файл', 'файла', 'файлов'])}, ${formatBytes(total)}. Новые можно просто перетащить сюда.`,
            ),
            upload(),
        ),
        ...(files.length >= SEARCH_FROM ? searchable('Найти файл', sections) : sections),
    ];
}

// ─── Ученики ────────────────────────────────────────────────────────────────
const resultsFile = (act, kind) =>
    filePicker({
        id: 'trainingResultFile',
        label: 'Загрузить файлы',
        accept: '.txt,text/plain',
        kind,
        onFiles: (list) => act.importFiles(list),
    });

export function students({ journal }, act) {
    const list = groupStudents(journal);
    if (!list.length)
        return [
            emptyState({
                ic: 'fa-user-graduate',
                title: 'Здесь появятся ученики',
                text: 'Закончив тест, ученик копирует код результата и присылает вам. Вставьте одно сообщение или сразу несколько — журнал разберёт сам.',
                actions: [
                    button('Вставить результаты', () => act.pasteResults(), { kind: 'primary' }),
                    resultsFile(act),
                    button('Оценить разговор', () => act.review()),
                ],
            }),
        ];
    const rows = group(
        'Ученики',
        list.map((s) =>
            row({
                ic: 'fa-user-graduate',
                title: s.name,
                text:
                    [
                        s.results.length ? works(s.results.length) : null,
                        s.reviews.length ? `разговоров: ${num(s.reviews.length)}` : null,
                        s.seen ? when(s.seen) : null,
                    ]
                        .filter(Boolean)
                        .join(' · ') || 'Пока без работ',
                value: s.average === null ? null : pct(s.average),
                onOpen: () => act.openStudent(s.key),
            }),
        ),
        'Справа — средний результат по тестам.',
    );
    asCards(rows);
    return [
        buttons(
            resultsFile(act),
            button('Добавить ученика', () => act.editStudent(null)),
            button('Оценить разговор', () => act.review()),
            button('Вставить результаты', () => act.pasteResults(), { kind: 'primary' }),
        ),
        ...(list.length >= SEARCH_FROM ? searchable('Найти ученика', [rows]) : [rows]),
        journal.results.length
            ? group(null, [
                  row({
                      ic: 'fa-table',
                      tone: 'plain',
                      title: 'Таблица результатов',
                      text: 'Все работы одним файлом для Excel',
                      action: button('Скачать', () => act.exportCsv()),
                  }),
              ])
            : null,
    ];
}

const MARKS = { 2: 'да', 1: 'частично', 0: 'нет' };

export function student({ key, journal, index }, act) {
    const s = groupStudents(journal).find((x) => x.key === key);
    if (!s) return null;
    const gaps = openGaps(s.results, index);
    // Было → стало: сравниваем первую и последнюю работу по одному и тому же тесту.
    const growth = [];
    for (const id of new Set(s.results.map((r) => r.packId))) {
        const same = s.results.filter((r) => r.packId === id);
        if (same.length > 1)
            growth.push([same[0].title, `${pct(same.at(-1).score)} → ${pct(same[0].score)}`]);
    }
    return [
        backLink('Ученики', act.back),
        heading(s.name, s.average === null ? null : `Средний результат ${pct(s.average)}`),
        buttons(
            button('Имя и заметка', () => act.editStudent(s)),
            button('Оценить разговор', () => act.review({ student: s.name })),
            gaps.length
                ? button(
                      'Тест по этим ошибкам',
                      () =>
                          act.packFrom(
                              `Работа над ошибками: ${s.name}`,
                              gaps.map((g) => g.q),
                          ),
                      { kind: 'primary' },
                  )
                : null,
        ),
        s.note ? h('p', { class: 'nvl-list tmv-note' }, s.note) : null,
        group(
            'Что пока не знает',
            gaps.map((g) =>
                row({
                    title: plainQuestion(g.q.question),
                    text: g.said ? `Ответ: ${g.said}` : 'Без ответа',
                    key: `gap-${key}-${g.q.id || g.q.question}`,
                    details: h('p', { class: 'nvl-text tmv-lines' }, `Верно: ${answerText(g.q)}`),
                }),
            ),
            gaps.length
                ? 'По последнему ответу на каждый вопрос: исправленное отсюда уходит.'
                : null,
        ),
        growth.length
            ? group(
                  'Первая и последняя попытка',
                  growth.map(([t, d]) => row({ title: t, value: d })),
              )
            : null,
        group(
            'Работы',
            s.results.map((r) =>
                row({
                    ic: r.passed ? 'fa-check' : 'fa-xmark',
                    tone: r.passed ? 'done' : 'danger',
                    title: r.title,
                    text: [
                        when(r.at),
                        r.mode === 'exam' ? 'зачёт' : 'тренировка',
                        `${num(Math.max(1, Math.round(r.ms / 60000)))}\u00a0мин`,
                    ].join(' · '),
                    value: pct(r.score),
                    action: iconButton('fa-trash-alt', 'Удалить работу', () =>
                        act.deleteEntry(r.id, 'работу'),
                    ),
                }),
            ),
        ),
        group(
            'Разговоры',
            s.reviews.map((r) => {
                const score = reviewScore(r);
                return row({
                    ic: 'fa-headset',
                    tone: 'plain',
                    title: r.topic || 'Разговор',
                    text: when(r.at),
                    value: score === null ? '—' : pct(score),
                    key: `review-${r.id}`,
                    details: [
                        facts(
                            r.scores
                                .filter((x) => x.value !== null)
                                .map((x) => [x.name, MARKS[x.value]]),
                        ),
                        r.comment ? h('p', { class: 'nvl-text tmv-lines' }, r.comment) : null,
                        h(
                            'div',
                            { class: 'nvl-buttons' },
                            button('Удалить', () => act.deleteEntry(r.id, 'оценку'), {
                                kind: 'danger',
                            }),
                            button('Изменить', () => act.review(r)),
                            button('Скопировать для ученика', () => act.copyReview(r)),
                        ),
                    ],
                });
            }),
        ),
        group(null, [
            row({
                ic: 'fa-trash-alt',
                tone: 'danger',
                title: 'Удалить ученика',
                text: 'Вместе с работами и оценками',
                onOpen: () => act.deleteStudent(s.name),
            }),
        ]),
    ];
}
