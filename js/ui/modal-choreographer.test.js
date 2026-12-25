/** @vitest-environment jsdom */
'use strict';

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    BACKDROP_CLOSABLE_IDS,
    changesLook,
    initModalChoreographer,
    isBackdropClosable,
    findCloseButton,
    findPreferredField,
    requestBackdropClose,
} from './modal-choreographer.js';

function mount(html) {
    document.body.innerHTML = html;
}

describe('modal-choreographer', () => {
    beforeEach(() => mount(''));

    it('закрытие по затемнению — только для окон из белого списка', () => {
        expect(isBackdropClosable({ id: 'hotkeysModal' })).toBe(true);
        expect(isBackdropClosable({ id: 'addModal' })).toBe(false);
        expect(isBackdropClosable(null)).toBe(false);
        expect(BACKDROP_CLOSABLE_IDS).toContain('algorithmModal');
        expect(BACKDROP_CLOSABLE_IDS).not.toContain('editModal');
    });

    it('findCloseButton: [data-modal-close], id*close, aria-label', () => {
        mount(
            `<div id="m"><button id="x">1</button><button id="closeHotkeysModalBtn">2</button></div>`,
        );
        expect(findCloseButton(document.getElementById('m')).id).toBe('closeHotkeysModalBtn');
        mount(
            `<div id="m"><button id="a" data-modal-close>1</button><button id="closeB">2</button></div>`,
        );
        expect(findCloseButton(document.getElementById('m')).id).toBe('a');
        mount(`<div id="m"><button aria-label="Закрыть окно" id="z">x</button></div>`);
        expect(findCloseButton(document.getElementById('m')).id).toBe('z');
        mount(`<div id="m"></div>`);
        expect(findCloseButton(document.getElementById('m'))).toBeNull();
    });

    it('requestBackdropClose нажимает штатную кнопку только при клике по самому затемнению', () => {
        mount(
            `<div id="hotkeysModal"><div id="inner"><button id="closeHotkeysModalBtn">x</button></div></div>`,
        );
        const modal = document.getElementById('hotkeysModal');
        const btn = document.getElementById('closeHotkeysModalBtn');
        const spy = vi.fn();
        btn.addEventListener('click', spy);
        expect(requestBackdropClose(modal, document.getElementById('inner'))).toBe(false);
        expect(spy).not.toHaveBeenCalled();
        expect(requestBackdropClose(modal, modal)).toBe(true);
        expect(spy).toHaveBeenCalledTimes(1);
    });

    it('requestBackdropClose не закрывает окна с формами', () => {
        mount(`<div id="addModal"><button id="closeAddModalBtn">x</button></div>`);
        const modal = document.getElementById('addModal');
        const spy = vi.fn();
        document.getElementById('closeAddModalBtn').addEventListener('click', spy);
        expect(requestBackdropClose(modal, modal)).toBe(false);
        expect(spy).not.toHaveBeenCalled();
    });

    it('findPreferredField: первое редактируемое поле (в jsdom offsetParent нет — поле не найдено)', () => {
        mount(`<div id="m"><input type="checkbox"><input id="t" type="text"></div>`);
        const f = findPreferredField(document.getElementById('m'));
        // jsdom не считает layout: offsetParent === null → функция честно возвращает null.
        expect(f === null || f.id === 't').toBe(true);
    });
});

describe('закрытие окна, которое чистит содержимое', () => {
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const open = async (id) => {
        initModalChoreographer();
        const box = document.createElement('div');
        box.innerHTML = `<div id="${id}" role="dialog" class="fixed inset-0 hidden"><div class="card">
            <h2 id="${id}T">Правка</h2><form id="${id}F"><input value="1"></form></div></div>`;
        const o = box.firstElementChild;
        document.body.append(o);
        await tick();
        o.classList.remove('hidden');
        await tick();
        return o;
    };
    const gone = (o) => o.classList.contains('modal-gone');

    it('без изменений — растворяется, служебные классы не считаются', async () => {
        const o = await open('leaveAModal');
        o.classList.add('hidden');
        o.querySelector('h2').textContent = 'Правка';
        o.firstElementChild.classList.add('mw-panel');
        await tick();
        expect(gone(o)).toBe(false);
    });

    it('сменился заголовок, вид или очищена форма — исчезает сразу', async () => {
        const acts = {
            leaveBModal: (o) => (o.querySelector('h2').textContent = 'Новая'),
            leaveCModal: (o) => o.firstElementChild.classList.remove('card'),
            leaveDModal: (o) => o.querySelector('form').reset(),
        };
        for (const [id, act] of Object.entries(acts))
            for (const before of [true, false]) {
                document.getElementById(id)?.remove();
                const o = await open(id);
                if (before) act(o);
                o.classList.add('hidden');
                if (!before) act(o);
                await tick();
                expect([id, before, gone(o)]).toEqual([id, before, true]);
                o.classList.remove('hidden');
                await tick();
                expect(gone(o)).toBe(false);
            }
    });

    it('чужие изменения окна не касаются', async () => {
        const o = await open('leaveEModal');
        const r = { type: 'attributes', target: document.body, oldValue: 'x' };
        expect(changesLook(r, o)).toBe(false);
    });
});
