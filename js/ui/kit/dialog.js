'use strict';

import { UIComponent } from './component.js';
import { openAnimatedModal, closeAnimatedModal } from '../../utils/modal.js';
import { getVisibleModals, getTopmostModal, hasBlockingModalsOpen } from '../modals-manager.js';
import { showAppConfirm, showAppAlert } from '../app-confirm-modal.js';
import { confirmCriticalDeletion } from '../critical-confirm.js';
import { cx } from './recipe.js';
import { ui, overlay as overlayRecipe, panel as panelRecipe } from './recipes.js';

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
 *
 * Новое окно из JS — единая оболочка (подложка, карточка, шапка с заголовком и кнопкой
 * «Закрыть», тело, подвал), совместимая с оконным менеджером и закрытием по `.close-modal`:
 *
 *   const el = Dialog.create({ id: 'foldersModal', title: 'Управление папками', size: 'sm',
 *       headerActions: undoRedoHtml, body: formHtml });
 *   document.body.append(el);  Dialog.open(el);
 *
 * layout: 'window' — раскладка окон оконного менеджера (как у окон из index.html): карточка —
 * колонка «шапка | прокручиваемое тело | подвал». Шапка — первый ребёнок карточки, поэтому
 * за неё окно перетаскивается, а в ней встают кнопки «Развернуть»/«Свернуть»; тело
 * прокручивается между закреплёнными шапкой и подвалом. По умолчанию ('flow') шапка, тело и
 * подвал идут одним блоком, как раньше.
 */
export class Dialog extends UIComponent {
    /** Классы подложки: dim (normal|strong|deep), layer (base…system), place (center|flow). */
    static overlayClasses(props = {}) {
        return overlayRecipe(props);
    }

    /** Классы карточки окна: size (sm|md|lg|xl|auto). */
    static panelClasses(props = {}) {
        return panelRecipe(props);
    }

    /**
     * @param {{ id: string, title: string, size?: string, layer?: string, dim?: string,
     *           headerActions?: string | Node, body?: string | Node, footer?: string | Node,
     *           panelClass?: string, contentClass?: string, titleClass?: string, closeLabel?: string,
     *           layout?: 'flow' | 'window', headerClass?: string, footerClass?: string }} options
     * @returns {HTMLDivElement} подложка окна (скрыта; добавьте в документ и откройте через Dialog.open)
     */
    static create(options) {
        const {
            id,
            title,
            size = 'sm',
            layer = 'base',
            dim = 'normal',
            headerActions = '',
            body = '',
            footer = '',
            panelClass = '',
            contentClass = 'p-6',
            titleClass = '',
            closeLabel = 'Закрыть',
            layout = 'flow',
            headerClass = '',
            footerClass = '',
        } = options;
        const windowed = layout === 'window';
        const titleId = `${id}Title`;
        const root = document.createElement('div');
        root.id = id;
        root.className = overlayRecipe({ dim, layer, place: 'flow' });
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.setAttribute('aria-labelledby', titleId);

        const wrap = document.createElement('div');
        wrap.className = 'flex items-center justify-center min-h-full';
        // Обёртка центрирования — часть затемнения (окна «для чтения» закрываются щелчком по ней).
        wrap.setAttribute('data-modal-backdrop', '');
        const card = document.createElement('div');
        card.className = panelRecipe({
            size,
            class: cx(windowed && 'ui-panel--window flex flex-col max-h-[85vh]', panelClass),
        });
        const content = document.createElement('div');
        content.className = cx(
            windowed && 'ui-dialog-body flex-1 min-h-0 overflow-y-auto',
            contentClass,
        );

        const header = document.createElement('div');
        header.className = windowed
            ? cx(
                  'ui-dialog-header flex justify-between items-center gap-3 px-5 py-4 border-b border-gray-200 dark:border-gray-700 flex-shrink-0',
                  headerClass,
              )
            : 'flex justify-between items-center mb-4';
        const h2 = document.createElement('h2');
        h2.id = titleId;
        h2.className = cx('text-xl font-bold', titleClass);
        h2.textContent = title;
        const tools = document.createElement('div');
        tools.className = 'flex items-center gap-1';
        place(tools, headerActions);
        const close = document.createElement('button');
        close.type = 'button';
        close.className = ui('btn plain none', 'close-modal');
        close.setAttribute('aria-label', closeLabel);
        close.title = closeLabel;
        close.innerHTML = '<i class="fas fa-times text-xl" aria-hidden="true"></i>';
        tools.append(close);
        header.append(h2, tools);

        if (windowed) {
            place(content, body);
            card.append(header, content);
            if (footer) {
                const foot = document.createElement('div');
                foot.className = cx(
                    'ui-dialog-footer flex-shrink-0 border-t border-gray-200 dark:border-gray-700',
                    footerClass,
                );
                place(foot, footer);
                card.append(foot);
            }
        } else {
            content.append(header);
            place(content, body);
            place(content, footer);
            card.append(content);
        }
        wrap.append(card);
        root.append(wrap);
        return root;
    }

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

/** Вставить фрагмент: строку разметки из шаблона приложения или готовый узел. */
function place(parent, part) {
    if (!part) return;
    if (part instanceof Node) parent.append(part);
    else parent.insertAdjacentHTML('beforeend', String(part));
}
