/**
 * Режим наставника: действия экранов training-mentor-view.js — конструктор, выдача, библиотека,
 * журнал. Общая навигация и перерисовка раздела остаются в training.js и приходят в `ctx`.
 */

import { h } from '../ui/kit/dom.js';
import { bar, button, group, row, segmented } from '../ui/kit/rows.js';
import { getAllFromIndexedDB, getFromIndexedDB } from '../db/indexeddb.js';
import { downloadFile, MIME, readAsText } from '../services/files.js';
import { copyText } from '../utils/clipboard.js';
import { formatDate, localFileTimestamp } from '../utils/datetime.js';
import { formatBytes } from '../utils/format.js';
import { pluralRu } from '../utils/plural.js';
import {
    closeTrainingModal,
    mountTrainingModal,
    requestCloseTrainingModal,
} from './training-ui-modals.js';
import {
    buildMentorPackExportJson,
    loadMentorQuizPacks,
    newMentorPackId,
    saveMentorQuizPack,
    setPackArchived,
} from './training-mentor-packs.js';
import { loadUserCurriculumTracks, saveUserCurriculumTrack } from './training-user-curriculum.js';
import {
    buildKit,
    buildPrintPage,
    buildStandalonePage,
    fileTitle,
    parseTrainingFile,
} from './training-quiz-export.js';
import { eraseTraining, trainingContents } from './training-reset.js';
import { answerText, decodeResults, QUESTION_TYPES, typeOf } from './training-quiz-core.js';
import { parseQuestions } from './training-quiz-parse.js';
import { fromAlgorithm, fromCodes, fromText } from './training-quiz-generate.js';
import { questionProblem } from './training-quiz-editor.js';
import { createStudio } from './training-studio.js';
import * as Library from './training-library.js';
import * as Journal from './training-journal.js';
import { loadSedoData } from './sedo.js';

const many = (n, forms) => `${n} ${pluralRu(n, forms)}`;
const countQuestions = (n) => many(n, ['вопрос', 'вопроса', 'вопросов']);

/** Строки «вопрос — ответ» → карточки; строка без ответа пропускается. */
export function parseCardLines(source) {
    return String(source || '')
        .split(/\r?\n/)
        .map((line) => line.replace(/^\s*(?:\d{1,3}[.)]|[-•*])\s+/, ''))
        .map((line) => line.match(/^(.+?)(?:\t+|\s+[—–-]\s+|\s*;\s*)(.+)$/))
        .filter(Boolean)
        .map(([, front, back]) => ({ front: front.trim(), back: back.trim() }))
        .filter((c) => c.front && c.back);
}

/** Окно «заголовок — содержимое — кнопки». run возвращает false, если закрывать рано. */
function dialog({ id, title, body, run, label, wide = false, dirty, danger = false }) {
    const ok = run
        ? button(
              label,
              async () => {
                  ok.disabled = true;
                  try {
                      if ((await run()) !== false) closeTrainingModal();
                  } finally {
                      ok.disabled = false;
                  }
              },
              { kind: danger ? 'danger' : 'primary' },
          )
        : null;
    const wrap = h(
        'div',
        { class: 'nvl-page tmd' },
        body,
        ok
            ? h(
                  'div',
                  { class: 'nvl-buttons' },
                  button('Отмена', () => void requestCloseTrainingModal()),
                  ok,
              )
            : null,
    );
    mountTrainingModal({ title, bodyEl: wrap, modalId: id, wide, dirty });
    return ok;
}

const field = (label, el, note) =>
    h(
        'label',
        { class: 'tmd-field' },
        h('span', { class: 'training-label' }, label),
        el,
        note ? h('span', { class: 'tqe-hint' }, note) : null,
    );
const input = (value = '', attrs = {}) =>
    h('input', { type: 'text', class: 'tqe-field', maxlength: '300', value, ...attrs });
const textarea = (value = '', attrs = {}) => {
    const el = h('textarea', { class: 'tqe-field', rows: '4', ...attrs });
    el.value = value;
    return el;
};

/** Список с флажками и счётчиком. */
function checklist(items, chosen, onChange = () => {}) {
    return h(
        'div',
        { class: 'nvl-list tmd-checks' },
        items.map(({ id, title, text }) => {
            const box = h('input', { type: 'checkbox' });
            box.checked = chosen.has(id);
            box.addEventListener('change', () => {
                if (box.checked) chosen.add(id);
                else chosen.delete(id);
                onChange();
            });
            return h(
                'label',
                { class: 'tmd-check' },
                box,
                h(
                    'span',
                    { class: 'nvl-row-text' },
                    h('b', null, title),
                    text ? h('span', { class: 'tmv-lines' }, text) : null,
                ),
            );
        }),
    );
}

/**
 * @param {{
 *   State: object, notify: (text: string, tone?: string) => void,
 *   confirm: (o: { title: string, message: string, confirmText: string }) => Promise<boolean>,
 *   go: (place: object) => Promise<void>, back: (packId: string) => void,
 *   replacePlace: (place: object) => void, render: () => Promise<void>, role: () => string,
 *   preview: (pack: object) => void,
 * }} ctx
 */
export function createMentorActions(ctx) {
    const { State, notify } = ctx;
    const packs = () => loadMentorQuizPacks(State);
    /** Действие с понятным сообщением об ошибке. */
    const guard =
        (fail, fn) =>
        async (...args) => {
            try {
                return await fn(...args);
            } catch (e) {
                console.error('[training-mentor]', e);
                notify(e?.message && /[а-яё]/i.test(e.message) ? e.message : fail, 'error');
                return undefined;
            }
        };

    // ─── Конструктор ────────────────────────────────────────────────────────
    let studio = null;

    /** Экран конструктора; при перерисовке раздела остаётся тем же, набранное не теряется. */
    function studioFor(pack) {
        if (studio?.id === pack.id) return studio;
        studio = createStudio(pack, {
            save: (p) => saveMentorQuizPack(State, p),
            back: () => {
                studio = null;
                ctx.back(pack.id);
            },
            preview: ctx.preview,
            send: (p) => void sendPack(p),
            pasteQuestions,
            pickQuestions,
            pickMaterials,
            notify,
        });
        return studio;
    }

    const newPack = async (start = {}) => {
        const pack = { id: newMentorPackId(), title: '', questions: [], ...start };
        studio = null;
        await ctx.go({ kind: 'studio', packId: pack.id, pack });
        studio?.focus();
    };

    /** Тест из готовых вопросов сразу сохраняется и открывается в конструкторе. */
    const packFrom = guard('Не удалось собрать тест', async (title, questions) => {
        const pack = {
            id: newMentorPackId(),
            title: title.slice(0, 500),
            instructionsHtml: '',
            questions,
            createdAt: new Date().toISOString(),
        };
        await saveMentorQuizPack(State, pack);
        await editPack(pack.id);
    });

    const editPack = async (packId) => {
        studio = null;
        await ctx.go({ kind: 'studio', packId });
    };

    function pasteQuestions() {
        return new Promise((resolve) => {
            let found = [];
            let result = null;
            const area = textarea('', {
                rows: '12',
                'aria-label': 'Список вопросов',
                placeholder:
                    '1. Какой код у первички?\nа) 01 *\nб) 02\nв) 03\nПояснение: повторные сведения идут под другим кодом\n\n2. Кто подписывает отчёт?\n+ Руководитель\n- Любой сотрудник',
            });
            const status = h('p', { class: 'nvl-note', role: 'status' });
            const show = () => {
                found = parseQuestions(area.value);
                const bad = found.filter((q) => questionProblem(q)).length;
                status.textContent = !area.value.trim()
                    ? 'Подойдёт список из Word, переписки, таблица Excel (вопрос, верный ответ, остальные) или GIFT из Moodle.'
                    : !found.length
                      ? 'Вопросов пока не видно.'
                      : `Нашлось: ${countQuestions(found.length)}.${bad ? ` Без верного ответа: ${bad} — их можно дописать в конструкторе.` : ''}`;
                ok.disabled = !found.length;
            };
            const body = [
                h(
                    'p',
                    { class: 'nvl-text' },
                    'Верный вариант отметьте звёздочкой или плюсом либо добавьте строку «Ответ: б».',
                ),
                area,
                status,
            ];
            const ok = dialog({
                id: 'trainingPasteModal',
                title: 'Вставить вопросы списком',
                body,
                wide: true,
                label: 'Добавить',
                dirty: () => !!area.value.trim() && !result,
                run: () => {
                    result = found;
                },
            });
            area.addEventListener('input', show);
            show();
            area.focus();
            onClosed('trainingPasteModal', () => resolve(result));
        });
    }

    /** Откуда можно собрать вопросы: другие тесты, алгоритмы, коды СЭДО, регламенты, закладки. */
    async function questionSources(exceptId) {
        const out = [];
        const add = (kind, title, make) => out.push({ kind, title, make });
        for (const p of await packs())
            if (p.id !== exceptId && p.questions.length)
                add('Другие тесты', p.title, () => p.questions);
        const data = (await getFromIndexedDB('algorithms', 'all').catch(() => null))?.data || {};
        const algorithms = Object.values(data)
            .flat()
            .filter((a) => a && Array.isArray(a.steps));
        for (const a of algorithms)
            if (fromAlgorithm(a).length) add('Алгоритмы', a.title, () => fromAlgorithm(a));
        const sedo = await loadSedoData().catch(() => null);
        for (const t of sedo?.tables || []) {
            const rows = (t.items || []).map((x) =>
                Array.isArray(x) ? [x[0], x[x.length - 1]] : [x.code ?? x.type, x.desc || x.name],
            );
            if (fromCodes(t.title, rows).length)
                add('Коды СЭДО', t.title, () => fromCodes(t.title, rows));
        }
        for (const [store, kind, text] of [
            ['reglaments', 'Регламенты', (r) => r.content],
            ['bookmarks', 'Закладки', (r) => r.description],
        ])
            for (const r of (await getAllFromIndexedDB(store).catch(() => [])) || []) {
                const found = fromText(r.title, String(text(r) || ''));
                if (found.length) add(kind, r.title, () => found);
            }
        return out;
    }

    async function pickQuestions(packId) {
        const sources = await questionSources(packId);
        if (!sources.length) {
            notify(
                'Пока не из чего подобрать: нет других тестов, алгоритмов с шагами и регламентов',
                'info',
            );
            return null;
        }
        return new Promise((resolve) => {
            const chosen = new Map();
            let result = null;
            const place = h('div', { class: 'nvl-page' });
            const count = () => {
                ok.textContent = chosen.size ? `Добавить: ${chosen.size}` : 'Добавить';
                ok.disabled = !chosen.size;
            };
            const list = () => {
                const search = input('', {
                    type: 'search',
                    placeholder: 'Найти тему',
                    'aria-label': 'Найти тему',
                });
                const kinds = [...new Set(sources.map((s) => s.kind))].map((kind) =>
                    group(
                        kind,
                        sources
                            .filter((s) => s.kind === kind)
                            .map((s) => {
                                const n = [...chosen.values()].filter((c) => c.from === s).length;
                                return row({
                                    title: s.title,
                                    value: n ? `выбрано ${n}` : null,
                                    onOpen: () => openSource(s),
                                });
                            }),
                    ),
                );
                search.addEventListener('input', () => {
                    const q = search.value.trim().toLowerCase();
                    for (const g of kinds) {
                        const rows = [...g.querySelectorAll('.nvl-row')];
                        for (const r of rows) r.hidden = !r.textContent.toLowerCase().includes(q);
                        g.hidden = rows.every((r) => r.hidden);
                    }
                });
                place.replaceChildren(...(sources.length > 7 ? [search] : []), ...kinds);
            };
            const openSource = (s) => {
                s.items ||= s.make();
                const ids = new Set(s.items.filter((q) => chosen.has(q)));
                const back = button('К списку тем', list);
                const all = button('Отметить все', () => {
                    for (const q of s.items) chosen.set(q, { from: s });
                    count();
                    openSource(s);
                });
                place.replaceChildren(
                    h('div', { class: 'nvl-h-row' }, back, all),
                    h('h4', { class: 'tmd-h' }, s.title),
                    checklist(
                        s.items.map((q) => ({
                            id: q,
                            title: q.question,
                            text: `${QUESTION_TYPES[typeOf(q)]}. Верно: ${typeOf(q) === 'single' || typeOf(q) === 'text' ? '' : '\n'}${answerText(q)}`,
                        })),
                        ids,
                        () => {
                            for (const q of s.items)
                                if (ids.has(q)) chosen.set(q, { from: s });
                                else chosen.delete(q);
                            count();
                        },
                    ),
                );
            };
            const ok = dialog({
                id: 'trainingPickModal',
                title: 'Подобрать готовые вопросы',
                body: place,
                wide: true,
                label: 'Добавить',
                dirty: () => chosen.size > 0 && !result,
                run: () => {
                    result = [...chosen.keys()];
                },
            });
            count();
            list();
            onClosed('trainingPickModal', () => resolve(result));
        });
    }

    async function pickMaterials(ids) {
        const files = await Library.listFiles();
        if (!files.length) {
            notify('В библиотеке пока нет файлов — добавьте их в разделе «Библиотека»', 'info');
            return null;
        }
        return new Promise((resolve) => {
            const chosen = new Set(ids);
            let result = null;
            dialog({
                id: 'trainingMaterialsModal',
                title: 'Материалы к тесту',
                body: checklist(
                    files.map((f) => ({ id: f.id, title: f.name, text: formatBytes(f.size) })),
                    chosen,
                ),
                label: 'Готово',
                run: () => {
                    result = files
                        .filter((f) => chosen.has(f.id))
                        .map(({ id, name }) => ({ id, name }));
                },
            });
            onClosed('trainingMaterialsModal', () => resolve(result));
        });
    }

    /** Окно закрыто любым способом: кнопкой, Esc или сменой раздела. */
    function onClosed(id, done) {
        const el = document.getElementById(id);
        const watch = new MutationObserver(() => {
            if (el.isConnected) return;
            watch.disconnect();
            done();
        });
        watch.observe(el.parentNode, { childList: true });
    }

    // ─── Выдача ─────────────────────────────────────────────────────────────
    async function sendPack(pack) {
        const files = await Library.packFiles((pack.materials || []).map((m) => m.id));
        const size = files.reduce((n, f) => n + f.size, 0);
        const name = fileTitle(pack.title);
        const send = (make) =>
            guard('Не удалось подготовить файл', async () => {
                await make();
                notify('Файл сохранён — отправьте его ученику', 'success');
            });
        const letter = (how) =>
            `Тест «${pack.title}». ${how} В конце напишите своё имя, нажмите «Скопировать код» и пришлите код мне.`;
        const copy = (text) => async () =>
            notify(
                (await copyText(text)) ? 'Сообщение скопировано' : 'Не удалось скопировать',
                'info',
            );
        const option = (ic, title, text, main, how) =>
            row({
                ic,
                title,
                text,
                action: h(
                    'div',
                    { class: 'nvl-buttons' },
                    how ? button('Текст письма', copy(letter(how))) : null,
                    main,
                ),
            });
        dialog({
            id: 'trainingSendModal',
            title: 'Отправить ученикам',
            wide: true,
            body: [
                group(
                    pack.title,
                    [
                        option(
                            'fa-globe',
                            'Страница для браузера',
                            'Откроется на любом компьютере и телефоне, приложение не нужно.',
                            button(
                                'Сохранить',
                                send(async () =>
                                    downloadFile(
                                        await buildStandalonePage(pack, files),
                                        `${name}.html`,
                                        'text/html;charset=utf-8',
                                    ),
                                ),
                                { kind: 'primary' },
                            ),
                            'Скачайте файл и откройте его в браузере.',
                        ),
                        option(
                            'fa-file-export',
                            'Файл для Copilot 1СО',
                            'Если у ученика есть приложение: ошибки попадут в карточки, виден прогресс.',
                            button(
                                'Сохранить',
                                send(async () =>
                                    downloadFile(
                                        buildMentorPackExportJson(pack, files),
                                        `copilot1co-mentor-quiz_${name}.json`,
                                        MIME.json,
                                    ),
                                ),
                            ),
                            'Откройте в Copilot 1СО раздел «Обучение» → «Тесты» и загрузите файл.',
                        ),
                        option(
                            'fa-print',
                            'На бумаге',
                            'Бланк с вопросами, ответы — на отдельной странице.',
                            button('Распечатать', () => printPack(pack)),
                        ),
                    ],
                    [
                        files.length
                            ? `Материалы внутри файла: ${files.length}, ${formatBytes(size)}.`
                            : null,
                        'Ответы в файле не подписаны, но опытный человек их найдёт: для строгого экзамена будьте рядом.',
                    ]
                        .filter(Boolean)
                        .join(' '),
                ),
            ],
        });
    }

    /** Печать через скрытый кадр: текущая страница не меняется. */
    function printPack(pack) {
        const frame = h('iframe', {
            class: 'tmd-print',
            title: 'Печать теста',
            sandbox: 'allow-same-origin allow-modals',
        });
        frame.addEventListener('load', () => {
            if (!frame.contentWindow || !frame.srcdoc) return;
            frame.contentWindow.addEventListener('afterprint', () => frame.remove());
            frame.contentWindow.focus();
            frame.contentWindow.print();
        });
        document.querySelector('.tmd-print')?.remove();
        frame.srcdoc = buildPrintPage(pack);
        document.body.append(frame);
    }

    const openKit = guard('Не удалось собрать комплект', async (chosen = {}) => {
        const [allPacks, tracks, files] = await Promise.all([
            packs().then((l) => l.filter((p) => p.questions.length)),
            loadUserCurriculumTracks(State).then((l) => l.filter((t) => t.steps.length)),
            Library.listFiles(),
        ]);
        const pick = {
            packs: new Set(chosen.packs || []),
            tracks: new Set(chosen.tracks || []),
            files: new Set(chosen.files || []),
        };
        const only =
            files.find((f) => pick.files.has(f.id))?.name ||
            tracks.find((t) => pick.tracks.has(t.id))?.title ||
            '';
        const title = input(only, { placeholder: 'Например: первая неделя' });
        const message = textarea('', {
            rows: '2',
            maxlength: '3000',
            placeholder: 'Что сделать и к какому сроку',
        });
        const status = h('p', { class: 'nvl-note', role: 'status' });
        const materialIds = () => [
            ...pick.files,
            ...allPacks
                .filter((p) => pick.packs.has(p.id))
                .flatMap((p) => (p.materials || []).map((m) => m.id)),
        ];
        const update = () => {
            const ids = new Set(materialIds());
            const size = files.filter((f) => ids.has(f.id)).reduce((n, f) => n + f.size, 0);
            const n = pick.packs.size + pick.tracks.size + ids.size;
            ok.disabled = !n;
            status.textContent = n
                ? `В комплекте: тестов ${pick.packs.size}, модулей ${pick.tracks.size}, файлов ${ids.size}${size ? ` (${formatBytes(size)})` : ''}.`
                : 'Отметьте, что отправить.';
        };
        const part = (label, items, set) =>
            items.length
                ? h(
                      'section',
                      { class: 'nvl-group' },
                      h('h3', { class: 'nvl-h' }, label),
                      checklist(items, set, update),
                  )
                : null;
        const ok = dialog({
            id: 'trainingKitModal',
            title: 'Комплект для ученика',
            wide: true,
            label: 'Сохранить файл',
            body: [
                h(
                    'p',
                    { class: 'nvl-text' },
                    'Один файл со всем нужным. Ученик загружает его в разделе «Обучение» → «Тесты».',
                ),
                field('Название', title),
                field('Сообщение ученику', message),
                part(
                    'Тесты',
                    allPacks.map((p) => ({
                        id: p.id,
                        title: p.title,
                        text: countQuestions(p.questions.length),
                    })),
                    pick.packs,
                ),
                part(
                    'Модули',
                    tracks.map((t) => ({
                        id: t.id,
                        title: t.title,
                        text: many(t.steps.length, ['шаг', 'шага', 'шагов']),
                    })),
                    pick.tracks,
                ),
                part(
                    'Файлы',
                    files.map((f) => ({ id: f.id, title: f.name, text: formatBytes(f.size) })),
                    pick.files,
                ),
                status,
            ],
            run: guard('Не удалось сохранить файл', async () => {
                const name = title.value.trim() || 'Комплект';
                downloadFile(
                    buildKit({
                        title: name,
                        message: message.value.trim(),
                        packs: allPacks.filter((p) => pick.packs.has(p.id)),
                        tracks: tracks.filter((t) => pick.tracks.has(t.id)),
                        files: await Library.packFiles(materialIds()),
                    }),
                    `copilot1co-kit_${fileTitle(name)}.json`,
                    MIME.json,
                );
                notify('Комплект сохранён — отправьте файл ученику', 'success');
            }),
        });
        update();
    });

    const saveCopy = guard('Не удалось сохранить копию', async () => {
        const [allPacks, tracks, files] = await Promise.all([
            packs().then((l) => l.filter((p) => p.questions.length)),
            loadUserCurriculumTracks(State),
            Library.listFiles(),
        ]);
        downloadFile(
            buildKit({
                title: 'Копия раздела «Обучение»',
                packs: allPacks,
                tracks,
                files: await Library.packFiles(files.map((f) => f.id)),
            }),
            `Обучение_копия_${localFileTimestamp()}.json`,
            MIME.json,
        );
        notify('Копия сохранена. Загрузить её обратно можно кнопкой «Загрузить файл»', 'success');
    });

    /** Полная очистка: что именно удаляется, видно до нажатия, и спрашивается дважды. */
    async function eraseAll() {
        const has = await trainingContents();
        const parts = [
            ['packs', 'Тесты', many(has.packs, ['тест', 'теста', 'тестов']), has.packs],
            [
                'tracks',
                'Модули учебника',
                many(has.tracks, ['модуль', 'модуля', 'модулей']),
                has.tracks,
            ],
            ['files', 'Файлы библиотеки', many(has.files, ['файл', 'файла', 'файлов']), has.files],
            ['cards', 'Карточки', many(has.cards, ['карточка', 'карточки', 'карточек']), has.cards],
            [
                'journal',
                'Журнал учеников',
                `${many(has.journal, ['запись', 'записи', 'записей'])}: работы, оценки, заметки`,
                has.journal,
            ],
            ['progress', 'Прогресс', 'пройденное, результаты, отметки', has.progress],
        ].filter(([, , , n]) => n);
        if (!parts.length) {
            notify('В разделе пока нечего удалять', 'info');
            return;
        }
        const chosen = new Set(parts.map(([id]) => id));
        const sum = () =>
            parts
                .filter(([id]) => chosen.has(id))
                .map(([, name, text]) => `${name} — ${text}`)
                .join('\n');
        const ok = dialog({
            id: 'trainingEraseModal',
            title: 'Очистить раздел «Обучение»',
            label: 'Удалить выбранное',
            danger: true,
            body: [
                h(
                    'div',
                    { class: 'tmd-warning', role: 'note' },
                    h('b', null, 'Это нельзя отменить'),
                    h(
                        'span',
                        null,
                        'Отмеченное исчезнет из приложения навсегда, включая архив. Если тесты, модули и файлы ещё пригодятся, сначала сохраните их копию.',
                    ),
                    button('Сохранить копию', saveCopy, { ic: 'fa-download' }),
                ),
                checklist(
                    parts.map(([id, title, text]) => ({ id, title, text })),
                    chosen,
                    () => {
                        ok.disabled = !chosen.size;
                    },
                ),
            ],
            run: guard('Не удалось очистить раздел', async () => {
                const sure = await ctx.confirm({
                    title: 'Удалить навсегда?',
                    message: `${sum()}\n\nВосстановить это будет нельзя.`,
                    confirmText: 'Удалить навсегда',
                });
                if (!sure) return false;
                await eraseTraining(chosen);
                notify('Раздел очищен', 'success');
                await ctx.restart();
                return true;
            }),
        });
    }

    /** Карточки строками «вопрос — ответ»: из переписки, документа или двух столбцов Excel. */
    function cardsFromList() {
        const area = textarea('', {
            rows: '10',
            'aria-label': 'Строки «вопрос — ответ»',
            placeholder: 'Код первичного отчёта — 01\nКто подписывает отчёт — руководитель',
        });
        const status = h('p', { class: 'nvl-note', role: 'status' });
        const show = () => {
            const found = parseCardLines(area.value);
            const lines = area.value.split('\n').filter((x) => x.trim()).length;
            status.textContent = !lines
                ? 'Одна строка — одна карточка. Вопрос и ответ разделяет тире, табуляция или точка с запятой.'
                : `Карточек: ${found.length}.${lines > found.length ? ` Строк без ответа: ${lines - found.length} — они не попадут.` : ''}`;
            ok.disabled = !found.length;
        };
        const ok = dialog({
            id: 'trainingCardsListModal',
            title: 'Карточки списком',
            wide: true,
            label: 'Добавить',
            dirty: () => !!area.value.trim(),
            body: [area, status],
            run: guard('Не удалось добавить карточки', async () => {
                await ctx.addCards(parseCardLines(area.value));
            }),
        });
        area.addEventListener('input', show);
        show();
        area.focus();
    }

    // ─── Загрузка файлов ────────────────────────────────────────────────────
    async function savePack(incoming, received) {
        const existing = (await packs()).find((p) => p.id === incoming.id);
        // Присланный снова тест нужен сейчас: из архива он возвращается сам.
        if (existing?.archivedAt) await setPackArchived(State, existing.id, false);
        const fresh = { ...incoming, ...(received ? { received: true } : { received: undefined }) };
        if (!existing) {
            await saveMentorQuizPack(State, fresh, { keepDate: true });
            return 'new';
        }
        const newer = Date.parse(incoming.updatedAt) > Date.parse(existing.updatedAt);
        if (!newer) return 'known';
        if (existing.received) {
            await saveMentorQuizPack(State, fresh, { keepDate: true });
            return 'updated';
        }
        // Свой тест с тем же id не перезаписывается: рядом появляется присланный вариант.
        await saveMentorQuizPack(
            State,
            { ...fresh, id: newMentorPackId(), sourceId: incoming.sourceId || incoming.id },
            { keepDate: true },
        );
        return 'new';
    }

    async function saveTrack(incoming) {
        const existing = (await loadUserCurriculumTracks(State)).find((t) => t.id === incoming.id);
        if (existing && Date.parse(incoming.updatedAt) <= Date.parse(existing.updatedAt))
            return 'known';
        await saveUserCurriculumTrack(State, incoming, { keepDate: true });
        return existing ? 'updated' : 'new';
    }

    async function takeResults(text) {
        const { results, damaged } = decodeResults(text);
        const added = await Journal.addResults(results);
        return { found: results.length, added, damaged };
    }
    function reportResults({ found, added, damaged }) {
        const parts = [
            added ? `Добавлено работ: ${added}` : null,
            found > added ? `уже были в журнале: ${found - added}` : null,
            damaged ? `не прочитано: ${damaged} — попросите прислать код целиком` : null,
        ].filter(Boolean);
        notify(
            parts.length
                ? `${parts.join(', ')}.`
                : 'Кодов результата здесь нет. Код начинается с «COP1.»',
            added ? 'success' : damaged || !found ? 'error' : 'info',
        );
    }

    /** Любые файлы раздела: тесты, комплекты, страницы тестов, результаты. */
    const importFiles = guard('Не удалось загрузить файл', async (list) => {
        const received = ctx.role() !== 'mentor';
        const total = { new: 0, updated: 0, known: 0 };
        const results = { found: 0, added: 0, damaged: 0 };
        const notes = [];
        let files = 0;
        for (const file of list) {
            const text = await readAsText(file);
            if (!/^\s*[{<]/.test(text) && text.includes('COP1.')) {
                if (received) {
                    notes.push(
                        'Это результат теста: его загружают в режиме наставника, раздел «Ученики».',
                    );
                    continue;
                }
                const r = await takeResults(text);
                for (const k of Object.keys(results)) results[k] += r[k];
                continue;
            }
            const kit = parseTrainingFile(text);
            if (!kit.ok) {
                notes.push(`${file.name}: ${kit.message}`);
                continue;
            }
            files += await Library.receiveFiles(kit.files);
            for (const p of kit.packs) total[await savePack(p, received)] += 1;
            for (const t of kit.tracks) total[await saveTrack(t)] += 1;
            if (kit.message || (kit.files.length && !kit.packs.length)) showKit(kit);
        }
        if (results.found || results.damaged) reportResults(results);
        const parts = [
            total.new ? `загружено: ${total.new}` : null,
            total.updated ? `обновлено: ${total.updated}` : null,
            total.known ? `уже было: ${total.known}` : null,
            files ? `материалов: ${files}` : null,
        ].filter(Boolean);
        if (parts.length) {
            const s = parts.join(', ');
            notify(
                s[0].toUpperCase() + s.slice(1),
                total.new || total.updated || files ? 'success' : 'info',
            );
        }
        for (const n of notes) notify(n, 'error');
        await ctx.render();
    });

    /** Сообщение наставника и файлы комплекта, которые не привязаны к тесту. */
    function showKit(kit) {
        const inPacks = new Set(kit.packs.flatMap((p) => (p.materials || []).map((m) => m.id)));
        const loose = kit.files.filter((f) => !inPacks.has(f.id));
        dialog({
            id: 'trainingKitInfoModal',
            title: kit.title || 'Комплект от наставника',
            body: [
                kit.message ? h('p', { class: 'nvl-text tmv-lines' }, kit.message) : null,
                group(
                    'Файлы',
                    loose.map((f) => fileRow(f)),
                ),
                loose.length
                    ? h(
                          'p',
                          { class: 'nvl-note' },
                          'Файлы останутся в разделе «Тесты», ниже списка.',
                      )
                    : null,
            ],
        });
    }

    // ─── Библиотека ─────────────────────────────────────────────────────────
    const fileRow = (f) =>
        row({
            ic: Library.fileIcon(f),
            tone: 'plain',
            title: f.name,
            text: f.size ? formatBytes(f.size) : null,
            onOpen: () => void openFile(f.id),
        });
    const need = async (id) => {
        const f = await Library.getFile(id);
        if (!f?.blob) throw new Error('Этого файла нет в приложении');
        return f;
    };
    const save = (f) => downloadFile(f.blob, f.name);
    const openFile = guard('Не удалось открыть файл', async (id) => {
        const f = await need(id);
        if (!Library.canPreview(f)) {
            save(f);
            return;
        }
        const url = URL.createObjectURL(f.blob);
        if (!window.open(url, '_blank')) save(f);
        setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000);
    });
    const addFiles = guard('Не удалось добавить файлы', async (list) => {
        let added = 0;
        const errors = [];
        for (const f of list) {
            try {
                await Library.addFile(f);
                added += 1;
            } catch (e) {
                errors.push(
                    e?.name === 'QuotaExceededError' ? 'В браузере не хватает места' : e.message,
                );
            }
        }
        if (added) notify(`Добавлено файлов: ${added}`, 'success');
        for (const e of new Set(errors)) notify(e, 'error');
        await ctx.render();
    });
    const editFile = guard('Не удалось изменить файл', async (f) => {
        const folders = [
            ...new Set((await Library.listFiles()).map((x) => x.folder).filter(Boolean)),
        ];
        const name = input(f.name);
        const folder = input(f.folder, {
            list: 'trainingFolders',
            placeholder: 'Без папки',
            maxlength: '80',
        });
        folder.setAttribute('list', 'trainingFolders');
        const note = textarea(f.note, { rows: '2', maxlength: '1000' });
        dialog({
            id: 'trainingFileModal',
            title: 'Файл библиотеки',
            label: 'Сохранить',
            body: [
                field('Название', name),
                field('Папка', folder, 'Выберите из списка или напишите новую'),
                h(
                    'datalist',
                    { id: 'trainingFolders' },
                    folders.map((x) => h('option', { value: x })),
                ),
                field('Заметка для себя', note),
            ],
            run: guard('Не удалось сохранить', async () => {
                await Library.updateFile(f.id, {
                    name: name.value,
                    folder: folder.value,
                    note: note.value,
                });
                await ctx.render();
            }),
        });
    });
    const deleteFile = guard('Не удалось удалить файл', async (f, usedIn) => {
        const ok = await ctx.confirm({
            title: 'Удалить файл?',
            message: usedIn.length
                ? `«${f.name}» приложен к тестам: ${usedIn.join(', ')}. Ученики больше не получат его с этими тестами.`
                : `«${f.name}» будет удалён из библиотеки.`,
            confirmText: 'Удалить',
        });
        if (!ok) return;
        await Library.deleteFile(f.id);
        await ctx.render();
    });

    // ─── Журнал ─────────────────────────────────────────────────────────────
    function pasteResults() {
        const area = textarea('', {
            rows: '8',
            'aria-label': 'Сообщения с кодами',
            placeholder: 'Вставьте сообщение ученика целиком или сразу несколько',
        });
        dialog({
            id: 'trainingResultsModal',
            title: 'Вставить результаты',
            label: 'Добавить в журнал',
            wide: true,
            dirty: () => !!area.value.trim(),
            body: area,
            run: guard('Не удалось добавить результаты', async () => {
                const r = await takeResults(area.value);
                reportResults(r);
                if (!r.found) return false;
                await ctx.render();
                return true;
            }),
        });
        area.focus();
    }

    const names = async () => {
        const journal = await Journal.loadJournal();
        return h(
            'datalist',
            { id: 'trainingStudents' },
            Journal.groupStudents(journal).map((s) => h('option', { value: s.name })),
        );
    };

    const review = guard('Не удалось открыть оценку', async (r = {}) => {
        const { criteria } = await Journal.loadJournal();
        const student = input(r.student || '', { maxlength: '80' });
        student.setAttribute('list', 'trainingStudents');
        const topic = input(r.topic || '', { placeholder: 'О чём был разговор' });
        const comment = textarea(r.comment || '', {
            rows: '3',
            maxlength: '3000',
            placeholder: 'Что получилось и что попробовать в следующий раз',
        });
        let scores = r.scores
            ? r.scores.map((s) => ({ ...s }))
            : criteria.map((name) => ({ name, value: null }));
        const list = h('div', { class: 'nvl-list' });
        const total = h('div', { class: 'tmd-total' });
        const drawTotal = () => {
            const n = Journal.reviewScore({ scores });
            total.replaceChildren(
                n === null ? 'Оценка появится после первой отметки' : `Итог: ${n}\u00a0%`,
                n === null ? '' : bar(n / 100, 'Итог'),
            );
        };
        const draw = () => {
            list.replaceChildren(
                ...scores.map((s) => {
                    const place = h('div');
                    const pick = () =>
                        place.replaceChildren(
                            segmented(
                                [
                                    ['0', 'Нет'],
                                    ['1', 'Частично'],
                                    ['2', 'Да'],
                                    ['', '—'],
                                ],
                                s.value === null ? '' : String(s.value),
                                (v) => {
                                    s.value = v === '' ? null : Number(v);
                                    pick();
                                    drawTotal();
                                },
                                s.name,
                            ),
                        );
                    pick();
                    return row({ title: s.name, action: place });
                }),
            );
            drawTotal();
        };
        draw();
        const own = textarea(criteria.join('\n'), {
            rows: '6',
            'aria-label': 'Критерии, по одному в строке',
        });
        const setup = h(
            'details',
            { class: 'tmd-setup' },
            h('summary', null, 'Изменить критерии'),
            own,
            h(
                'div',
                { class: 'nvl-buttons' },
                button(
                    'Применить',
                    guard('Не удалось сохранить критерии', async () => {
                        const next = own.value
                            .split('\n')
                            .map((x) => x.trim())
                            .filter(Boolean);
                        if (!next.length) throw new Error('Нужен хотя бы один критерий');
                        await Journal.saveCriteria(next);
                        const old = new Map(scores.map((s) => [s.name, s.value]));
                        scores = next.map((name) => ({ name, value: old.get(name) ?? null }));
                        setup.open = false;
                        draw();
                    }),
                ),
            ),
        );
        dialog({
            id: 'trainingReviewModal',
            title: 'Оценка разговора',
            label: 'Сохранить',
            wide: true,
            body: [
                h('div', { class: 'tmd-two' }, field('Ученик', student), field('Тема', topic)),
                await names(),
                list,
                total,
                field('Комментарий', comment),
                setup,
            ],
            dirty: () =>
                scores.some((s, i) => s.value !== (r.scores?.[i]?.value ?? null)) ||
                comment.value !== (r.comment || ''),
            run: guard('Не удалось сохранить оценку', async () => {
                if (!student.value.trim()) {
                    student.focus();
                    throw new Error('Укажите ученика');
                }
                if (Journal.reviewScore({ scores }) === null && !comment.value.trim())
                    throw new Error('Отметьте хотя бы один критерий или напишите комментарий');
                await Journal.saveReview({
                    id: r.id,
                    at: r.at,
                    student: student.value,
                    topic: topic.value,
                    comment: comment.value,
                    scores,
                });
                notify('Оценка сохранена', 'success');
                await ctx.render();
                return true;
            }),
        });
        (r.student ? topic : student).focus();
    });
    const MARKS = ['нет', 'частично', 'да'];
    const copyReview = async (r) => {
        const score = Journal.reviewScore(r);
        const text = [
            `Разбор разговора ${formatDate(r.at)}${r.topic ? `: ${r.topic}` : ''}`,
            score === null ? null : `Итог: ${score} %`,
            ...r.scores
                .filter((s) => s.value !== null)
                .map((s) => `• ${s.name} — ${MARKS[s.value]}`),
            r.comment ? `\n${r.comment}` : null,
        ]
            .filter(Boolean)
            .join('\n');
        notify((await copyText(text)) ? 'Разбор скопирован' : 'Не удалось скопировать', 'info');
    };

    const editStudent = (s) => {
        const name = input(s?.name || '', { maxlength: '80' });
        const note = textarea(s?.note || '', { rows: '5', maxlength: '5000' });
        dialog({
            id: 'trainingStudentModal',
            title: s ? 'Имя и заметка' : 'Новый ученик',
            label: 'Сохранить',
            body: [
                field(
                    'Имя',
                    name,
                    s
                        ? 'Если ученик подписывался по-разному, укажите одно имя — работы объединятся'
                        : null,
                ),
                field('Заметка для себя', note),
            ],
            run: guard('Не удалось сохранить', async () => {
                if (!name.value.trim()) throw new Error('Напишите имя');
                if (s && Journal.studentKey(name.value) !== s.key) {
                    await Journal.saveStudent({ student: s.name, note: note.value });
                    await Journal.renameStudent(s.name, name.value);
                } else await Journal.saveStudent({ student: name.value, note: note.value });
                if (s) ctx.replacePlace({ kind: 'student', key: Journal.studentKey(name.value) });
                await ctx.render();
            }),
        });
        name.focus();
    };
    const removal = (title, message, run) =>
        guard('Не удалось удалить', async () => {
            if (!(await ctx.confirm({ title, message, confirmText: 'Удалить' }))) return;
            await run();
            await ctx.render();
        })();

    return {
        studioFor,
        /** Сохранить набранное перед уходом с экрана. */
        flush: () => studio?.flush(),
        closeStudio: () => {
            void studio?.flush();
            studio = null;
        },
        newPack: () => void newPack(),
        editPack: (id) => void editPack(id),
        packFrom: (title, questions) => void packFrom(title, questions),
        sendPack: (pack) => void sendPack(pack),
        printPack: guard('Не удалось напечатать', async (id) => {
            const p = (await packs()).find((x) => x.id === id);
            if (p) printPack(p);
        }),
        previewPack: ctx.preview,
        /** Копия всех тестов, модулей и файлов одним файлом: его можно загрузить обратно. */
        saveCopy,
        eraseAll: guard('Не удалось очистить раздел', eraseAll),
        cardsFromList,
        resetResults: (pack, works) =>
            void guard('Не удалось сбросить результаты', async () => {
                const ok = await ctx.confirm({
                    title: 'Сбросить результаты теста?',
                    message: `Из журнала исчезнут присланные работы по тесту «${pack.title}»: ${works.length}. Сам тест и ученики останутся. Вернуть работы можно, только вставив коды учеников снова.`,
                    confirmText: 'Сбросить',
                });
                if (!ok) return;
                for (const r of works) await Journal.deleteEntry(r.id);
                notify('Результаты сброшены', 'success');
                await ctx.render();
            })(),
        openKit: (chosen) => void openKit(chosen),
        importFiles: (list) => void importFiles(list),
        addFiles: (list) => void addFiles(list),
        openFile: (id) => void openFile(id),
        downloadFile: guard('Не удалось скачать файл', async (id) => save(await need(id))),
        editFile: (f) => void editFile(f),
        deleteFile: (f, usedIn) => void deleteFile(f, usedIn),
        fileRow,
        pasteResults,
        review: (r) => void review(r),
        copyReview: (r) => void copyReview(r),
        editStudent,
        openStudent: (key) => void ctx.go({ kind: 'student', key }),
        deleteEntry: (id, what) =>
            void removal(`Удалить ${what}?`, 'Запись исчезнет из журнала.', () =>
                Journal.deleteEntry(id),
            ),
        deleteStudent: (name) =>
            void removal(
                'Удалить ученика?',
                `«${name}»: работы, оценки и заметка будут удалены.`,
                () => Journal.deleteStudent(name),
            ),
        exportCsv: guard('Не удалось сохранить таблицу', async () => {
            const { results } = await Journal.loadJournal();
            downloadFile(
                Journal.resultsCsv(results),
                `Результаты_${localFileTimestamp()}.csv`,
                'text/csv;charset=utf-8',
            );
        }),
    };
}
