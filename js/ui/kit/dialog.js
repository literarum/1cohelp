'use strict';

import { UIComponent } from './component.js';
import { openAnimatedModal, closeAnimatedModal } from '../../utils/modal.js';
import { getVisibleModals, getTopmostModal, hasBlockingModalsOpen } from '../modals-manager.js';
import { showAppConfirm, showAppAlert } from '../app-confirm-modal.js';
import { confirmCriticalDeletion } from '../critical-confirm.js';

/** @param {string | Element | null | undefined} target */
const resolve = (target) =>
    typeof target === 'string'
        ? document.getElementById(target)
        : target instanceof Element
          ? target
          : null;

/**
 * Окна (модальные диалоги) — одна точка входа поверх существующих механизмов:
 * анимированное открытие/закрытие (utils/modal.js), хореограф фокуса и подложки
 * (modal-choreographer.js), оконный менеджер (modal-windows.js), подтверждения.
 *
 *   Dialog.open('bookmarkModal');            Dialog.close(el);
 *   await Dialog.confirm({ title, message, tone: 'danger', confirmText: 'Удалить' });
 *   await Dialog.alert({ title, message });
 *   await Dialog.critical({ title, consequences: [...] });   // с флажком «я понимаю»
 *   Dialog.top();  Dialog.visible();  Dialog.hasBlocking();
 *
 * Экземпляр для конкретного окна: `Dialog.of(el).open()`, `.close()`, `.isOpen`, `.title`.
 */
export class Dialog extends UIComponent {
    /** @param {string | Element} target */
    static open(target) {
        const el = resolve(target);
        if (el) Dialog.of(el).open();
        return el;
    }

    /** @param {string | Element} target */
    static close(target) {
        const el = resolve(target);
        if (el) Dialog.of(el).close();
        return el;
    }

    /**
     * Подтверждение. tone: 'primary' (по умолчанию) | 'danger' | 'warning'.
     * @param {Parameters<typeof showAppConfirm>[0] & { tone?: 'primary'|'danger'|'warning' }} options
     */
    static confirm(options) {
        return showAppConfirm(options);
    }

    /** @param {Parameters<typeof showAppAlert>[0]} options */
    static alert(options) {
        return showAppAlert(options);
    }

    /** Подтверждение необратимого удаления (с перечнем последствий и флажком). */
    static critical(options) {
        return confirmCriticalDeletion(options);
    }

    /** @returns {HTMLElement[]} открытые окна */
    static visible() {
        return getVisibleModals();
    }

    /** @returns {HTMLElement | null} верхнее открытое окно */
    static top() {
        return getTopmostModal(getVisibleModals());
    }

    /** Есть ли открытые окна с несохранёнными формами (включая свёрнутые в док). */
    static hasBlocking() {
        return hasBlockingModalsOpen();
    }

    get isOpen() {
        return !this.el.classList.contains('hidden') && this.el.dataset.mwDocked !== '1';
    }

    /** Заголовок окна (по aria-labelledby или первому заголовку). */
    get title() {
        const labelled = this.el.getAttribute('aria-labelledby');
        const heading =
            (labelled && document.getElementById(labelled)) || this.el.querySelector('h1, h2, h3');
        return heading?.textContent?.trim() ?? '';
    }

    open() {
        openAnimatedModal(this.el);
        this.emit('open');
        return this;
    }

    close() {
        if (!this.isOpen) return this;
        closeAnimatedModal(this.el);
        this.emit('close');
        return this;
    }

    toggle(force = !this.isOpen) {
        return force ? this.open() : this.close();
    }
}
