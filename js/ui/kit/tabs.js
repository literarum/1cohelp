'use strict';

import { UIComponent } from './component.js';
import { restyle } from './recipe.js';
import { tab as tabRecipe } from './recipes.js';

const TAB = '[role="tab"], .ui-tab';

/**
 * Группа вкладок. Оформление — рецепт `tab`, клавиатура (стрелки, Home, End) — общая
 * для всех [role="tablist"] в js/ui/a11y-keyboard.js. Вкладки с role="tab" получают
 * aria-selected и «бегающий» tabindex; кнопки навигации по разделам — aria-current="page".
 *
 *   Tabs.mark(button, true);             // одна вкладка: aria-selected, классы активной
 *   Tabs.of(nav).select('#programTab');  // выбрать вкладку группы, остальные снять
 *   Tabs.create({ items: [{ id, label, icon }], value, onChange })
 */
export class Tabs extends UIComponent {
    /** Состояние одной вкладки (без группы). */
    static mark(el, active) {
        if (!el) return;
        restyle(el, tabRecipe, { state: active ? 'on' : 'off' });
        if (el.getAttribute('role') === 'tab') {
            el.setAttribute('aria-selected', active ? 'true' : 'false');
            el.tabIndex = active ? 0 : -1;
        } else if (active) {
            // Навигация по разделам (кнопки в <nav>, не tablist): текущий раздел — aria-current.
            el.setAttribute('aria-current', 'page');
        } else {
            el.removeAttribute('aria-current');
        }
    }

    /**
     * @param {{ items: Array<{ id: string, label: string, icon?: string, controls?: string }>,
     *           value?: string, label?: string, onChange?: (id: string, e: Event) => void }} options
     */
    static create({ items, value, label, onChange }) {
        const nav = document.createElement('div');
        nav.setAttribute('role', 'tablist');
        if (label) nav.setAttribute('aria-label', label);
        nav.className = 'flex flex-wrap -mb-px';
        for (const item of items) {
            const b = document.createElement('button');
            b.type = 'button';
            b.id = item.id;
            b.setAttribute('role', 'tab');
            if (item.controls) b.setAttribute('aria-controls', item.controls);
            if (item.icon) {
                const i = document.createElement('i');
                i.className = `${item.icon} mr-1`;
                i.setAttribute('aria-hidden', 'true');
                b.append(i);
            }
            b.append(item.label);
            nav.append(b);
        }
        const tabs = Tabs.of(nav);
        tabs.select(value ?? items[0]?.id);
        if (onChange) {
            tabs.listen(nav, 'click', (e) => {
                const t = e.target instanceof Element ? e.target.closest(TAB) : null;
                if (!t || !nav.contains(t)) return;
                tabs.select(t);
                onChange(t.id, e);
            });
        }
        return tabs;
    }

    /** @returns {HTMLElement[]} */
    get tabs() {
        return [...this.el.querySelectorAll(TAB)];
    }

    /** id выбранной вкладки */
    get value() {
        return (
            this.tabs.find(
                (t) =>
                    t.classList.contains('tab-active') ||
                    t.getAttribute('aria-selected') === 'true',
            )?.id ?? null
        );
    }

    /**
     * @param {string | Element | null} target  id, селектор или элемент; null — снять выбор со всех
     */
    select(target) {
        const el =
            target instanceof Element
                ? target
                : typeof target === 'string'
                  ? target.startsWith('#') || target.startsWith('[')
                      ? this.el.querySelector(target)
                      : (this.tabs.find((t) => t.id === target) ?? null)
                  : null;
        for (const t of this.tabs) Tabs.mark(t, t === el);
        if (el) this.emit('change', { id: el.id });
        return this;
    }
}
