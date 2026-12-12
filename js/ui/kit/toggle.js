'use strict';

import { UIComponent } from './component.js';

/**
 * Переключатель «вкл/выкл» в стиле iOS (стили — css/components/app-toggle.css).
 *
 *   const t = Toggle.create({ id: 'x', label: 'Тёмная тема', checked: true, onChange: (on) => … });
 *   container.append(t.root);
 *   Toggle.of(t.input).checked = false;
 */
export class Toggle extends UIComponent {
    /**
     * @param {{ id?: string, name?: string, checked?: boolean, label?: string, compact?: boolean,
     *           onChange?: (checked: boolean, e: Event) => void }} [options]
     */
    static create(options = {}) {
        const { id, name, checked = false, label = '', compact = false, onChange } = options;
        const root = document.createElement('label');
        root.className =
            'app-toggle ui-toggle flex items-center cursor-pointer' +
            (compact ? ' app-toggle--compact' : '');
        if (id) root.setAttribute('for', id);

        const input = document.createElement('input');
        input.type = 'checkbox';
        if (id) input.id = id;
        if (name) input.name = name;
        input.checked = !!checked;
        input.classList.add('app-toggle-input');
        input.setAttribute('role', 'switch');

        const track = document.createElement('span');
        track.className = 'app-toggle__track';
        root.append(input, track);
        if (label) {
            const span = document.createElement('span');
            span.className = 'ml-3 text-sm text-gray-700 dark:text-gray-300';
            span.textContent = label;
            root.append(span);
        }
        const toggle = Toggle.of(input);
        if (onChange) toggle.listen(input, 'change', (e) => onChange(input.checked, e));
        return toggle;
    }

    /** @returns {HTMLInputElement} */
    get input() {
        return /** @type {HTMLInputElement} */ (this.el);
    }

    /** @returns {HTMLLabelElement | null} */
    get root() {
        return this.el.closest('label');
    }

    get checked() {
        return this.input.checked;
    }
    set checked(value) {
        this.input.checked = !!value;
    }

    get disabled() {
        return this.input.disabled;
    }
    set disabled(value) {
        this.input.disabled = !!value;
        this.root?.classList.toggle('is-disabled', !!value);
    }
}
