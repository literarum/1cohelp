'use strict';

import { UIComponent } from './component.js';
import { tile } from './recipes.js';
import { animateFreshItems } from '../motion.js';
import { exit } from '../motion-engine.js';

/**
 * Коллекция элементов раздела: плитки (сетка карточек) или список строк.
 *
 *   const c = Collection.of(container);
 *   c.render(items, {
 *       key: (item) => item.id,
 *       create: (item) => buildCard(item),          // новый элемент
 *       update: (el, item) => fillCard(el, item),   // существующий элемент (необязательно)
 *       empty: () => emptyStateNode,                // когда элементов нет (необязательно)
 *   });
 *   c.view = 'list';      // переключение вида (через view-manager: кнопки, сетка, классы плиток)
 *
 * render() сопоставляет элементы по ключу (data-key): существующие узлы переиспользуются
 * и переставляются, новые — появляются с общей анимацией, лишние и заглушки без data-key
 * («Загрузка…») — удаляются. Без полной
 * перерисовки innerHTML: прокрутка, фокус и выделение сохраняются.
 */
export class Collection extends UIComponent {
    /** Классы плитки/строки по рецепту. */
    static tileClasses(view = 'card') {
        return tile({ view: view === 'list' || view === 'row' ? 'row' : 'card' });
    }

    /** @type {null | ((container: HTMLElement, view: string) => void)} */
    static #applyView = null;

    /** Подключить применение вида (view-manager регистрирует себя сам, без циклического импорта). */
    static useViewApplier(fn) {
        Collection.#applyView = fn;
    }

    get view() {
        return this.el.dataset.view === 'list' ? 'list' : 'cards';
    }

    set view(value) {
        const view = value === 'list' ? 'list' : 'cards';
        if (Collection.#applyView) Collection.#applyView(this.el, view);
        else this.el.dataset.view = view;
    }

    /** Элементы коллекции по ключу. */
    get items() {
        return [...this.el.children].filter(
            (n) => n instanceof HTMLElement && n.dataset.key !== undefined,
        );
    }

    /**
     * @template T
     * @param {Iterable<T>} data
     * @param {{
     *   key: (item: T) => string | number,
     *   create: (item: T) => HTMLElement,
     *   update?: (el: HTMLElement, item: T) => void,
     *   empty?: () => Node | null,
     *   animateRemoval?: boolean,
     * }} spec
     * @returns {{ added: number, removed: number, kept: number }}
     */
    render(data, spec) {
        const { key, create, update, empty, animateRemoval = false } = spec;
        const host = this.el;
        const existing = new Map(this.items.map((el) => [el.dataset.key, el]));
        const next = [];
        const seen = new Set();
        let added = 0;
        for (const item of data) {
            const k = String(key(item));
            if (seen.has(k)) throw new Error(`[ui-kit] Collection.render: повтор ключа «${k}»`);
            seen.add(k);
            let el = existing.get(k);
            if (el) {
                update?.(el, item);
                existing.delete(k);
            } else {
                el = create(item);
                el.dataset.key = k;
                added += 1;
            }
            next.push(el);
        }

        // Удаляем лишние (и служебные узлы вроде заглушки «пусто»).
        let removed = 0;
        for (const el of existing.values()) {
            removed += 1;
            if (animateRemoval) void exit(el, 'fade').then(() => el.remove());
            else el.remove();
        }
        // Коллекция владеет контейнером: убираем заглушки («пусто», «Загрузка…», ошибка).
        for (const node of [...host.children]) {
            if (node instanceof HTMLElement && node.dataset.key === undefined) node.remove();
        }

        // Ставим элементы по порядку, двигая только те, что стоят не на месте.
        let cursor = host.firstElementChild;
        for (const el of next) {
            while (cursor && existing.has(/** @type {HTMLElement} */ (cursor).dataset?.key ?? '')) {
                cursor = cursor.nextElementSibling; // уходящие при анимации удаления
            }
            if (cursor === el) cursor = cursor.nextElementSibling;
            else host.insertBefore(el, cursor);
        }

        if (!next.length && empty) {
            const node = empty();
            if (node instanceof HTMLElement) node.dataset.collectionEmpty = '';
            if (node) host.append(node);
        }
        if (added && Collection.#applyView && host.dataset.view) {
            // новые плитки получают классы текущего вида
            Collection.#applyView(host, this.view);
        }
        // Проявляем только в видимом разделе: скрытая вкладка анимирует карточки при входе.
        if (added && host.getClientRects().length > 0)
            animateFreshItems(host, { selector: ':scope > [data-key]' });
        this.emit('render', { added, removed, kept: next.length - added });
        return { added, removed, kept: next.length - added };
    }
}
