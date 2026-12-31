/**
 * Просмотр и правка записи — два состояния одного окна.
 *
 * Правка, начатая из просмотра, возвращает в него: по «Отмена», по Backspace и после сохранения,
 * на то же место текста. Крестик и Esc закрывают запись совсем.
 */

import { isClosingAll } from './close-windows.js';

/** @type {{view: string, edit: string, button: string, record: (view: HTMLElement) => any, open: (record: any) => any}[]} */
let pairs = [];
/** Правка началась кнопкой просмотра, окно правки ещё готовится. */
let pending = null;
/** Окно правки → куда вернуться. */
const back = new Map();
/** Сколько ждать окно правки: форма с вложениями читается из базы. */
const PREPARE_MS = 8000;

const scrollerOf = (modal) =>
    [...modal.querySelectorAll('.overflow-y-auto, .modal-content-area')].find(
        (el) => el.scrollHeight > el.clientHeight + 1,
    );

function onClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    for (const pair of pairs) {
        const view = target.closest(pair.button)?.closest(`#${pair.view}`);
        if (!view) continue;
        const record = pair.record(view);
        pending = record && {
            pair,
            record,
            top: scrollerOf(view)?.scrollTop || 0,
            until: Date.now() + PREPARE_MS,
        };
        return;
    }
    const edit = target.closest('.fixed.inset-0');
    const state = edit && back.get(edit.id);
    if (!state || !event.isTrusted) return;
    // Нажатие на что-либо ещё снимает отметку: на вопрос после крестика могли ответить «Остаться».
    state.leave = !!target.closest('button[id^="close"], button[class*="close-modal"]');
}

async function onVisibility(modal, shown) {
    if (shown) {
        if (pending?.pair.edit === modal.id && pending.until > Date.now()) {
            back.set(modal.id, { ...pending, leave: false });
            pending = null;
        }
        return;
    }
    const state = back.get(modal.id);
    if (!state) return;
    back.delete(modal.id);
    if (state.leave || isClosingAll()) return;
    try {
        await state.pair.open(state.record);
        const view = document.getElementById(state.pair.view);
        if (view && state.top) {
            requestAnimationFrame(() => {
                const scroller = scrollerOf(view);
                if (scroller) scroller.scrollTop = state.top;
            });
        }
    } catch (e) {
        console.error('[record-modes] просмотр не открылся:', e);
    }
}

/** @param {typeof pairs} list окна просмотра и правки */
export function initRecordModes(list) {
    if (!pairs.length) {
        document.addEventListener('click', onClick, true);
        document.addEventListener('app:modal-visibility', (e) =>
            onVisibility(e.detail.modal, e.detail.shown),
        );
    }
    pairs = list;
}
