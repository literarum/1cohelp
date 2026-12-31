'use strict';

/** Окно «База знаний в PDF»: какие разделы включить, сколько в них записей, ход выгрузки. */

import { countInIndexedDB, getAllFromIndexedDB } from '../db/indexeddb.js';
import { readJsonSetting, writeJsonSetting } from '../services/settings-store.js';
import { Dialog } from '../ui/kit/dialog.js';
import { h } from '../ui/kit/dom.js';
import { bar, button, group, row, toggle } from '../ui/kit/rows.js';
import { pluralRu } from '../utils/plural.js';
import { exportBookPdf } from './pdf-export.js';
import { BOOK_SECTIONS } from './pdf-sources.js';

const KEY = 'copilot1co:pdfBook_v1';
const ID = 'pdfBookModal';

const count = (store) => countInIndexedDB(store).catch(() => 0);

async function countRecords() {
    const algorithms = window.algorithms || {};
    const lists = Object.keys(algorithms).filter((k) => k !== 'main');
    const [reglaments, bookmarks, links, extLinks, training, reminders] = await Promise.all([
        count('reglaments'),
        count('bookmarks'),
        count('links'),
        count('extLinks'),
        getAllFromIndexedDB('trainingUserCurriculum')
            .then((l) => l.filter((t) => !t.archivedAt).length)
            .catch(() => 0),
        count('reminders'),
    ]);
    return {
        main: algorithms.main?.steps?.length || 0,
        algorithms: lists.reduce((n, k) => n + (algorithms[k]?.length || 0), 0),
        reglaments,
        bookmarks,
        links,
        extLinks,
        sedo: null,
        training,
        reminders,
    };
}

function readChoice() {
    const saved = readJsonSetting(KEY, null) || {};
    return {
        off: Array.isArray(saved.off)
            ? saved.off
            : BOOK_SECTIONS.filter((s) => !s.on).map((s) => s.id),
        files: saved.files === true,
    };
}

export async function openPdfBookDialog() {
    document.getElementById(ID)?.remove();
    const counts = await countRecords();
    const choice = readChoice();
    const off = new Set(choice.off);
    let cancelled = false;

    const body = h('div', { class: 'nv-root pdf-book' });
    const foot = h('div', { class: 'pdf-book__foot' });
    const el = Dialog.create({
        id: ID,
        title: 'База знаний в PDF',
        size: 'md',
        layout: 'window',
        body,
        footer: foot,
        contentClass: 'pdf-book__body',
        footerClass: 'pdf-book__footer',
    });
    const close = () => {
        cancelled = true;
        Dialog.close(el);
    };
    el.querySelector('.close-modal').addEventListener('click', close);
    const save = () => writeJsonSetting(KEY, { off: [...off], files: choice.files });
    const chosen = () => BOOK_SECTIONS.filter((s) => counts[s.id] !== 0 && !off.has(s.id));

    const start = button('Создать книгу', () => void make(), { kind: 'primary', ic: 'fa-book' });
    const syncStart = () => (start.disabled = !chosen().length);

    function drawChoice() {
        body.replaceChildren(
            h(
                'p',
                { class: 'pdf-book__lead' },
                'Один файл с обложкой, содержанием, разделами и алфавитным указателем. Ссылки между записями ведут на нужные страницы.',
            ),
            group(
                'Что включить',
                BOOK_SECTIONS.map((s) => {
                    const n = counts[s.id];
                    const empty = n === 0;
                    return row({
                        ic: s.icon,
                        title: s.title,
                        text: empty
                            ? 'Пусто — раздела в книге не будет'
                            : n === null
                              ? 'Таблицы кодов'
                              : s.id === 'main'
                                ? `${n} ${pluralRu(n, 'шаг', 'шага', 'шагов')}`
                                : `${n} ${pluralRu(n, 'запись', 'записи', 'записей')}`,
                        action: empty
                            ? null
                            : toggle(s.title, !off.has(s.id), (on) => {
                                  if (on) off.delete(s.id);
                                  else off.add(s.id);
                                  save();
                                  syncStart();
                              }),
                    });
                }),
                'База клиентов, анализ обращений и чёрный список в книгу не входят: в них данные людей и организаций.',
            ),
            group('Дополнительно', [
                row({
                    ic: 'fa-paperclip',
                    title: 'Страницы прикреплённых PDF',
                    text: 'Документы из вложений добавятся в конец книги; файл станет больше',
                    action: toggle('Страницы прикреплённых PDF', choice.files, (on) => {
                        choice.files = on;
                        save();
                    }),
                }),
            ]),
        );
        foot.replaceChildren(button('Закрыть', close), start);
        syncStart();
    }

    async function make() {
        cancelled = false;
        const line = h('p', { class: 'pdf-book__status', role: 'status' }, 'Готовим…');
        const track = h('div', { class: 'pdf-book__track' }, bar(0, 'Готовность книги'));
        body.replaceChildren(
            h(
                'div',
                { class: 'pdf-book__work' },
                h('i', { class: 'fas fa-book-open', 'aria-hidden': 'true' }),
                h('b', null, 'Собираем книгу'),
                line,
                track,
            ),
        );
        foot.replaceChildren(
            button('Отменить', () => {
                cancelled = true;
            }),
        );
        const ok = await exportBookPdf(
            chosen().map((s) => s.id),
            {
                withFiles: choice.files,
                isCancelled: () => cancelled,
                progress(part, text) {
                    if (text) line.textContent = text;
                    track.replaceChildren(bar(part, 'Готовность книги'));
                },
            },
        );
        if (!el.isConnected) return;
        if (ok) close();
        else drawChoice();
    }

    drawChoice();
    document.body.append(el);
    Dialog.open(el);
    return el;
}
