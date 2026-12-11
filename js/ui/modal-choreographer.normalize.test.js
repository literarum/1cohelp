/** @vitest-environment jsdom */
import { describe, it, expect } from 'vitest';
import { normalizeDialogOverlay } from './modal-choreographer.js';

describe('окна без role="dialog" получают роль диалога', () => {
    it('затемнение …Modal становится диалогом с подписью по заголовку', () => {
        const o = document.createElement('div');
        o.id = 'bookmarkDetailModal';
        o.className = 'fixed inset-0 hidden';
        o.innerHTML = '<div><h2 id="bdTitle">Закладка</h2></div>';
        normalizeDialogOverlay(o);
        expect(o.getAttribute('role')).toBe('dialog');
        expect(o.getAttribute('aria-modal')).toBe('true');
        expect(o.getAttribute('aria-labelledby')).toBe('bdTitle');
    });

    it('имя окна — его заголовок, а не заголовок вложенного подтверждения', () => {
        const o = document.createElement('div');
        o.id = 'trashModal';
        o.className = 'fixed inset-0 hidden';
        o.innerHTML =
            '<div><h2>Недавно удаленные</h2>' +
            '<div role="dialog"><h3 id="trashConfirmTitle">Безвозвратное удаление</h3></div></div>';
        document.body.append(o);
        normalizeDialogOverlay(o);
        expect(o.getAttribute('aria-labelledby')).toBe('trashModalTitle');
        expect(document.getElementById('trashModalTitle').textContent).toBe('Недавно удаленные');
        o.remove();
    });

    it('чужие элементы и уже размеченные окна не трогаем', () => {
        const a = document.createElement('div');
        a.id = 'toastBox';
        a.className = 'fixed inset-0';
        normalizeDialogOverlay(a);
        expect(a.hasAttribute('role')).toBe(false);
        const b = document.createElement('div');
        b.id = 'xModal';
        b.className = 'fixed inset-0';
        b.setAttribute('role', 'alertdialog');
        normalizeDialogOverlay(b);
        expect(b.getAttribute('role')).toBe('alertdialog');
    });
});
