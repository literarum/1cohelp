/** @vitest-environment jsdom */
import { describe, it, expect } from 'vitest';
import { getModalCandidates, getVisibleModals } from './modals-manager.js';

const ids = () => getModalCandidates().map((el) => el.id);

describe('кэш списка окен «…Modal»', () => {
    it('вставка, удаление и смена id видны сразу, в той же задаче', () => {
        document.body.innerHTML = '<div id="aModal"></div><section><p>карточка</p></section>';
        expect(ids()).toEqual(['aModal']);

        // окно в глубине вставленного блока
        const wrap = document.createElement('div');
        wrap.innerHTML = '<div><div id="bModal"></div></div>';
        document.body.append(wrap);
        expect(ids()).toEqual(['aModal', 'bModal']);

        // вставка без окон кэш не сбрасывает, но и не ломает
        document.querySelector('section').append(document.createElement('article'));
        expect(ids()).toEqual(['aModal', 'bModal']);

        document.getElementById('aModal').remove();
        expect(ids()).toEqual(['bModal']);

        document.querySelector('p').id = 'cModal';
        expect(ids()).toEqual(['cModal', 'bModal']);
    });

    it('getVisibleModals учитывает только показанные окна из кэша', () => {
        document.body.innerHTML = '<div id="xModal" class="hidden"></div><div id="yModal"></div>';
        Element.prototype.checkVisibility ??= function () {
            return true;
        };
        expect(getVisibleModals().map((m) => m.id)).toEqual(['yModal']);
        document.getElementById('xModal').classList.remove('hidden');
        expect(getVisibleModals().map((m) => m.id)).toEqual(['xModal', 'yModal']);
    });
});
