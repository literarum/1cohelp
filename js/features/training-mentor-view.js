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
    segmented,
    when,
} from '../ui/kit/rows.js';
import { formatBytes } from '../utils/format.js';
import { pluralRu } from '../utils/plural.js';
import { rulesText } from './training-quiz-export.js';
import { answerText } from './training-quiz-core.js';
import { iconButton } from './training-quiz-editor.js';
import { archiveButton, deleteButton, resetGroup, title } from './training-view.js';
import { plainQuestion } from './training-quiz-session.js';
import { fileIcon } from './training-library.js';
import { groupStudents, hardQuestions, openGaps, reviewScore } from './training-journal.js';

const count = (n, forms) => `${num(n)} ${pluralRu(n, forms)}`;
const questions = (n) => count(n, ['вопрос', 'вопроса', 'вопросов']);
const works = (n) => count(n, ['работа', 'работы', 'работ']);
const pct = (n) => `${n}\u00a0%`;
const SEARCH_FROM = 8;

const buttons = (...list) => h('div', { class: 'nvl-buttons training-actions' }, list);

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

export function tests({ packs, journal, archived = 0 }, act) {
    if (!packs.length)
        return [
            emptyState({
                ic: 'fa-clipboard-question',
                title: 'Соберите первый тест',
                text: 'Вопросы можно написать, вставить готовым списком или подобрать из алгоритмов, регламентов и кодов СЭДО. Ученику тест уходит одним файлом.',
                actions: [
                    button('Новый тест', () => act.newPack(), { kind: 'primary' }),
                    loadTest(act),
                    archived ? button('Открыть архив', () => act.openArchive()) : null,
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
    return [
        backLink('Тесты', act.back),
        title(p.title, p.subtitle, [
            button('Распечатать', () => act.printPack(p.id), { ic: 'fa-print', disabled: !n }),
            button('Сделать модулем', () => act.publishPack(p.id), {
                ic: 'fa-book-open',
                disabled: !n,
            }),
            button('Сделать копию', () => act.copyPack(p.id), { ic: 'fa-clone' }),
            archiveButton(!!p.archivedAt, (on) => act.archivePack(p.id, on)),
            deleteButton(() => act.deletePack(p.id)),
        ]),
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
                  row({
                      title: 'Начать сбор заново',
                      text: 'Убрать из журнала присланные работы по этому тесту',
                      action: button('Сбросить результаты', () => act.resetResults(p, got), {
                          ic: 'fa-rotate-left',
                      }),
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
const SHOW = [
    ['active', 'Текущие'],
    ['archive', 'Архив'],
    ['all', 'Все'],
];

/**
 * Всё, что было создано или получено: тесты, модули и файлы, текущие и убранные в архив.
 * Отсюда материал открывают, отправляют, возвращают в работу или удаляют.
 */
export function library({ packs, tracks, files, show = 'active', mentor }, act) {
    const upload = (kind) =>
        mentor
            ? filePicker({
                  id: 'trainingLibraryFile',
                  label: 'Добавить файлы',
                  accept: '',
                  kind,
                  onFiles: (list) => act.addFiles(list),
              })
            : loadTest(act, kind);
    if (!files.length && !packs.length && !tracks.length)
        return [
            emptyState({
                ic: 'fa-folder-open',
                title: mentor ? 'Библиотека наставника' : 'Ваша библиотека',
                text: mentor
                    ? 'Здесь хранятся все тесты и модули, текущие и архивные, а ещё памятки, документы и записи. Файлы можно перетащить прямо сюда.'
                    : 'Здесь хранятся все тесты, модули и файлы от наставника — и текущие, и убранные в архив.',
                actions: [upload('primary')],
            }),
        ];
    const visible = (x) => show === 'all' || (show === 'archive') === !!x.archivedAt;
    const kept = (x) => (x.archivedAt ? `в архиве: ${when(x.archivedAt)}` : null);
    const tools = (x, name, { send, archive, remove }) =>
        h(
            'div',
            { class: 'tmv-tools' },
            send ? iconButton('fa-paper-plane', `Отправить: ${name}`, send) : null,
            iconButton(
                x.archivedAt ? 'fa-box-open' : 'fa-box-archive',
                x.archivedAt ? 'Вернуть из архива' : 'В архив',
                archive,
            ),
            iconButton('fa-trash-alt', 'Удалить', remove),
        );
    const byDate = (a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt));
    const packRow = (p) =>
        row({
            ic: 'fa-clipboard-question',
            tone: p.archivedAt ? 'plain' : undefined,
            title: p.title,
            text: [
                p.subtitle,
                questions(p.questions.length),
                kept(p) || `изменён: ${when(p.updatedAt)}`,
            ]
                .filter(Boolean)
                .join(' · '),
            onOpen: () => act.openPack(p.id),
            action: tools(p, p.title, {
                send: p.questions.length ? () => act.sendPack(p) : null,
                archive: () => act.archivePack(p.id, !p.archivedAt),
                remove: () => act.deletePack(p.id),
            }),
        });
    const trackRow = (t) =>
        row({
            ic: 'fa-book-open',
            tone: t.archivedAt ? 'plain' : undefined,
            title: t.title,
            text: [
                t.subtitle,
                count(t.steps.length, ['шаг', 'шага', 'шагов']),
                kept(t) || `изменён: ${when(t.updatedAt)}`,
            ]
                .filter(Boolean)
                .join(' · '),
            onOpen: () => act.openTrack(t.id),
            action: tools(t, t.title, {
                send: () => act.openKit({ tracks: [t.id] }),
                archive: () => act.archiveTrack(t.id, !t.archivedAt),
                remove: () => act.deleteTrack(t.id),
            }),
        });
    const used = new Map();
    for (const p of packs)
        for (const m of p.materials || []) used.set(m.id, [...(used.get(m.id) || []), p.title]);
    const fileLine = (f) =>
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
                mentor
                    ? iconButton('fa-paper-plane', 'Отправить ученику', () =>
                          act.openKit({ files: [f.id] }),
                      )
                    : null,
                mentor
                    ? iconButton('fa-pen', 'Название, папка, заметка', () => act.editFile(f))
                    : null,
                iconButton('fa-download', 'Скачать', () => act.downloadFile(f.id)),
                iconButton('fa-trash-alt', 'Удалить', () =>
                    act.deleteFile(f, used.get(f.id) || []),
                ),
            ),
        });
    const shownPacks = packs.filter(visible).sort(byDate);
    const shownTracks = tracks.filter(visible).sort(byDate);
    // У файлов архива нет: они лежат в папках и видны вместе с текущими материалами.
    const shownFiles = show === 'archive' ? [] : files;
    const folders = [...new Set(shownFiles.map((f) => f.folder || ''))].sort(
        (a, b) => !a - !b || a.localeCompare(b, 'ru'),
    );
    const sections = [
        group('Тесты', shownPacks.map(packRow)),
        group('Модули', shownTracks.map(trackRow)),
        ...folders.map((name) =>
            group(
                name ? `Файлы: ${name}` : folders.length > 1 ? 'Файлы без папки' : 'Файлы',
                shownFiles.filter((f) => (f.folder || '') === name).map(fileLine),
            ),
        ),
    ]
        .filter(Boolean)
        .map(asCards);
    const archived = [...packs, ...tracks].filter((x) => x.archivedAt).length;
    const total = files.reduce((n, f) => n + (f.size || 0), 0);
    const rows = shownPacks.length + shownTracks.length + shownFiles.length;
    return [
        h(
            'div',
            { class: 'training-libbar' },
            segmented(
                SHOW.map(([id, label]) => [
                    id,
                    id === 'archive' && archived ? `${label}: ${num(archived)}` : label,
                ]),
                show,
                act.showLibrary,
                'Что показать',
            ),
            h(
                'div',
                { class: 'nvl-buttons' },
                packs.length || tracks.length
                    ? button('Сохранить копию', () => act.saveCopy(), { ic: 'fa-download' })
                    : null,
                upload(),
            ),
        ),
        ...(sections.length
            ? rows >= SEARCH_FROM
                ? searchable('Найти тест, модуль или файл', sections)
                : sections
            : [
                  emptyState({
                      ic: 'fa-box-archive',
                      title: show === 'archive' ? 'Архив пуст' : 'Текущих материалов нет',
                      text:
                          show === 'archive'
                              ? 'Тест или модуль, который пока не нужен, уберите в архив: он исчезнет из списков, но сохранится целиком вместе с результатами.'
                              : 'Все тесты и модули лежат в архиве — их можно вернуть в любой момент.',
                  }),
              ]),
        files.length && show !== 'archive'
            ? h(
                  'p',
                  { class: 'nvl-note' },
                  `${count(files.length, ['файл', 'файла', 'файлов'])}, ${formatBytes(total)}.${mentor ? ' Новые можно просто перетащить сюда.' : ''}`,
              )
            : null,
        resetGroup(act),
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
        title(s.name, s.average === null ? null : `Средний результат ${pct(s.average)}`),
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
